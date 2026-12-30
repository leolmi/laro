// Dati locali in %APPDATA%\laro: un file per rete (network-<MAC del router>.json) con dispositivi e storico, più
// instance.json per tenere aperta una sola copia di Laro.

const backslashes = (path) => path.replace(/\//g, '\\');
const fs = () => Neutralino.filesystem;

export async function dataDir() {
  const dir = `${backslashes(await Neutralino.os.getPath('data'))}\\laro`;
  await fs().createDirectory(dir).catch(() => {});
  return dir;
}

/** Icona delle notifiche: Windows la vuole in un file, le risorse sono dentro l'exe. */
export async function iconFile() {
  const file = `${await dataDir()}\\app.png`;
  await fs().getStats(file).catch(async () => {
    await fs().writeBinaryFile(file, await (await fetch('/icons/app.png')).arrayBuffer());
  });
  return file;
}

const stateFile = async (networkId) => `${await dataDir()}\\network-${networkId.replace(/[^0-9A-F]/gi, '')}.json`;

/** Stato salvato della rete, null se non c'è. Se il file c'è ma non si legge (nemmeno la copia) è un errore. */
export async function loadState(networkId) {
  const file = await stateFile(networkId);
  let exists = false;
  for (const path of [file, `${file}.bak`]) {
    try {
      await fs().getStats(path);
      exists = true;
      return JSON.parse(await fs().readFile(path));
    } catch { /* prova la copia */ }
  }
  if (exists) throw new Error(file);
  return null;
}

let writing = Promise.resolve();

/** Scritture in fila; prima la copia .bak: se una si interrompe l'altra è intera. */
export function saveState(state) {
  const text = JSON.stringify(state);
  writing = writing.catch(() => {}).then(async () => {
    const file = await stateFile(state.network.id);
    await fs().writeFile(`${file}.bak`, text);
    await fs().writeFile(file, text);
  });
  return writing;
}

const SHOW_FILE = 'show.request';

/** Il processo indicato da instance.json è ancora una copia di Laro? */
async function isRunning({ pid, exe }) {
  if (!Number.isInteger(pid) || pid === NL_PID) return false;
  const { stdOut } = await Neutralino.os.execCommand(`tasklist.exe /FI "PID eq ${pid}" /FO CSV /NH`);
  return stdOut.toLowerCase().includes(`"${String(exe).toLowerCase()}"`);
}

/**
 * Se Laro è già aperto gli chiede di mostrarsi e restituisce false; altrimenti questa è l'unica copia e `onShow`
 * viene chiamata quando un'altra si avvia.
 */
export async function claimInstance(exe, onShow) {
  const dir = await dataDir();
  const lock = `${dir}\\instance.json`;
  const other = await fs().readFile(lock).then(JSON.parse).catch(() => null);
  if (other && await isRunning(other)) {
    await fs().writeFile(`${dir}\\${SHOW_FILE}`, String(Date.now()));
    return false;
  }
  await fs().writeFile(lock, JSON.stringify({ pid: NL_PID, exe }));
  // un evento, non un timer: a finestra nascosta i timer della pagina rallentano fino a uno al minuto
  await Neutralino.events.on('watchFile', ({ detail }) => { if (detail.filename === SHOW_FILE) onShow(); });
  await fs().createWatcher(dir);
  return true;
}
