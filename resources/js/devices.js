// Riconoscimento dei dispositivi, presenze e storico. Nessun accesso a rete o disco: solo dati, provati dai test.
//
// Il MAC da solo non basta: dietro un ripetitore più dispositivi mostrano lo stesso, e i telefoni ne usano di
// casuali. Un MAC visto su più IP è "condiviso" (e lo resta): lì conta il nome, e senza nome l'IP. Nel dubbio si
// crea un dispositivo nuovo e lo si segnala: un avviso di troppo è meglio di un ospite scambiato per uno di casa.

/** Scansioni di fila senza risposta prima di dire "non risponde": chi è in standby può saltarne una. */
export const MISSES_TO_ABSENT = 2;
export const HISTORY_LIMIT = 2000;

export const emptyState = (network) => ({ version: 1, network, sharedMacs: [], devices: [], history: [], lastScan: null });

/** MAC non di fabbrica (amministrato localmente): secondo bit meno significativo del primo byte a 1. Non dice se cambia. */
export const isRandomMac = (mac) => (parseInt(mac.slice(0, 2), 16) & 2) === 2;

const sameName = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export const displayName = (device) => device.label || device.name || device.ip;

/**
 * Ripetitori, indicati dall'utente, a cui appartiene il MAC: chi si presenta con quello ci passa attraverso. Più di
 * uno se sono in cascata.
 */
export const repeatersOf = (state, mac) => state.devices.filter((d) => d.repeater && d.macs.includes(mac));

/** Ripetitori da cui passa adesso il dispositivo; nessuno per un ripetitore, che mostra i MAC suoi. */
export const viaOf = (state, device) => (device.repeater || device.kind ? [] : repeatersOf(state, device.mac));

/**
 * Che cosa si sa di un MAC del dispositivo: 'own' (è un ripetitore), 'repeater' (di un altro), 'shared', 'factory',
 * 'local' (non di fabbrica), 'changing' (non di fabbrica, e se ne sono visti altri così: lo cambia davvero).
 */
export function macKind(state, device, mac) {
  if (device.repeater) return 'own';
  const indirect = (m) => repeatersOf(state, m).length > 0 || state.sharedMacs.includes(m);
  if (repeatersOf(state, mac).length) return 'repeater';
  if (state.sharedMacs.includes(mac)) return 'shared';
  if (!isRandomMac(mac)) return 'factory';
  return device.macs.filter((m) => isRandomMac(m) && !indirect(m)).length > 1 ? 'changing' : 'local';
}

/** Perché l'identificazione non è certa: 'maybe', 'ip', 'shared', 'random'; null se lo è. */
export function doubtOf(state, device) {
  if (device.kind) return null;
  if (device.maybe) return 'maybe';
  // il MAC del ripetitore è spiegato: resta il dubbio solo senza un nome
  if (repeatersOf(state, device.mac).length) return device.name || device.repeater ? null : 'ip';
  if (state.sharedMacs.includes(device.mac)) return device.name ? 'shared' : 'ip';
  return !device.known && isRandomMac(device.mac) ? 'random' : null;
}

function record(state, device, type, at) {
  state.history.push({ at, type, id: device.id, name: displayName(device), ...(type === 'leave' && { seen: device.last }) });
  if (state.history.length > HISTORY_LIMIT) state.history.splice(0, state.history.length - HISTORY_LIMIT);
}

/** Abbina ogni voce della scansione a un dispositivo già visto: Map voce → dispositivo. */
function match(state, entries) {
  const found = new Map();
  const taken = new Set();
  const pass = (test) => {
    for (const entry of entries) {
      if (found.has(entry)) continue;
      const device = state.devices.find((d) => !taken.has(d) && test(entry, d));
      if (device) { found.set(entry, device); taken.add(device); }
    }
  };
  const ofRepeater = new Set(state.devices.filter((d) => d.repeater).flatMap((d) => d.macs));
  const shared = (e) => state.sharedMacs.includes(e.mac) || ofRepeater.has(e.mac);
  const hasMac = (e, d) => d.macs.includes(e.mac);
  pass((e, d) => !!e.kind && e.kind === d.kind);
  pass((e, d) => hasMac(e, d) && sameName(e.name, d.name) && e.ip === d.ip);
  pass((e, d) => hasMac(e, d) && sameName(e.name, d.name));
  // un ripetitore può mostrare un altro dei suoi MAC
  pass((e, d) => d.repeater && sameName(e.name, d.name) && e.ip === d.ip);
  // un nome che manca può essere una mancata risposta del DNS; uno che compare su un dispositivo conosciuto
  // solo per IP può invece essere di un altro
  pass((e, d) => shared(e) && hasMac(e, d) && e.ip === d.ip && (!e.name || (!d.name && !d.known)));
  // stesso MAC ma nome e IP entrambi diversi: probabile ripetitore visto finora con un solo dispositivo
  pass((e, d) => !shared(e) && hasMac(e, d) && !(e.name && d.name && !sameName(e.name, d.name) && e.ip !== d.ip));
  // il MAC di fabbrica di un ripetitore, finché nessun altro lo ha mostrato, è ancora il suo
  pass((e, d) => d.repeater && hasMac(e, d) && !state.sharedMacs.includes(e.mac) && !isRandomMac(e.mac)
    && !(e.name && d.name && !sameName(e.name, d.name)));
  return { found, taken };
}

/**
 * Applica una scansione allo stato. Restituisce { first, unknown }: `first` se è la prima della rete (nessun
 * avviso), `unknown` i dispositivi non conosciuti comparsi adesso.
 */
export function applyScan(state, entries, now) {
  const first = !state.lastScan;
  const count = new Map();
  for (const e of entries) count.set(e.mac, (count.get(e.mac) || 0) + 1);
  for (const [mac, n] of count) if (n > 1 && !state.sharedMacs.includes(mac)) state.sharedMacs.push(mac);

  const { found, taken } = match(state, entries);
  const unknown = [];
  for (const entry of entries) {
    let device = found.get(entry);
    const isNew = !device;
    if (isNew) {
      if (!state.sharedMacs.includes(entry.mac) && state.devices.some((d) => d.macs.includes(entry.mac))) state.sharedMacs.push(entry.mac);
      const twin = state.devices.find((d) => d.known && !taken.has(d) && sameName(d.name, entry.name));
      device = {
        id: crypto.randomUUID(), label: '', known: !!entry.kind, kind: entry.kind || '', name: '', ip: '', mac: '', macs: [],
        first: now, last: now, present: false, misses: 0, maybe: twin?.id ?? null,
      };
      state.devices.push(device);
      taken.add(device);
    }
    device.name = entry.name || device.name;
    device.ip = entry.ip;
    device.mac = entry.mac;
    if (!device.macs.includes(entry.mac)) device.macs.push(entry.mac);
    device.last = now;
    device.misses = 0;
    if (!device.present) {
      device.present = true;
      record(state, device, isNew ? 'new' : 'arrive', now);
      if (!device.known) unknown.push(device);
    }
  }
  for (const device of state.devices) {
    if (taken.has(device) || !device.present) continue;
    if (++device.misses < MISSES_TO_ABSENT) continue;
    device.present = false;
    record(state, device, 'leave', now);
  }
  // visti insieme: sono due dispositivi diversi
  for (const device of taken) {
    if (device.maybe && [...taken].some((d) => d.id === device.maybe)) device.maybe = null;
  }
  state.lastScan = now;
  return { first, unknown };
}

const byId = (state, id) => state.devices.find((d) => d.id === id);

export function setKnown(state, id, known) {
  const device = byId(state, id);
  device.known = known;
  if (known) device.maybe = null;
}

/** Il dispositivo è un ripetitore: tutti i MAC visti su di lui sono suoi, anche quando li mostra chi ci passa. */
export function setRepeater(state, id, repeater) {
  byId(state, id).repeater = repeater;
}

export function setLabel(state, id, label) {
  byId(state, id).label = label.trim();
}

/** Report dell'identificazione (identify.js); null se nel frattempo il dispositivo non c'è più. */
export function setReport(state, id, report) {
  const device = byId(state, id);
  if (device) device.report = report;
  return device ?? null;
}

/**
 * Il dispositivo ha risposto fuori da una scansione: è connesso. Non vale se all'IP risponde un altro MAC, o se
 * quell'IP è ormai di un altro dispositivo presente.
 */
export function markAnswered(state, id, mac, now) {
  const device = byId(state, id);
  if (!device?.macs.includes(mac) || state.devices.some((d) => d !== device && d.present && d.ip === device.ip)) return;
  device.last = now;
  device.misses = 0;
  if (device.present) return;
  device.present = true;
  record(state, device, 'arrive', now);
}

/** Il dispositivo è un altro, non quello proposto: resta sconosciuto. */
export function rejectMaybe(state, id) {
  byId(state, id).maybe = null;
}

/** Il dispositivo è quello proposto, con un nuovo MAC: i due diventano uno solo. */
export function confirmMaybe(state, id) {
  const device = byId(state, id);
  const target = byId(state, device.maybe);
  if (!target) { device.maybe = null; return; }
  for (const mac of device.macs) if (!target.macs.includes(mac)) target.macs.push(mac);
  Object.assign(target, {
    mac: device.mac, ip: device.ip, name: device.name || target.name, last: device.last, present: device.present, misses: device.misses,
    ...(device.report && { report: device.report }),
    ...(device.repeater && { repeater: true }),
  });
  for (const event of state.history) if (event.id === id) event.id = target.id;
  forget(state, id);
}

/** Dimentica il dispositivo: se ricompare è nuovo. */
export function forget(state, id) {
  state.devices = state.devices.filter((d) => d.id !== id);
  for (const d of state.devices) if (d.maybe === id) d.maybe = null;
}
