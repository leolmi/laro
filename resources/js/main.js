import { scanNetwork, setAutostart, autostartEnabled, showToast, identifyDevice } from './network.js';
import {
  emptyState, applyScan, displayName, doubtOf, isRandomMac, setKnown, setLabel, confirmMaybe, rejectMaybe, forget, setReport,
  markAnswered, setRepeater, viaOf, repeatersOf, macKind,
} from './devices.js';
import { loadState, saveState, claimInstance, iconFile } from './store.js';
import { buildReport, PORTS } from './identify.js';
import { t, setLanguage } from './i18n.js';
import {
  compareVersions, latestRelease, updateBlocker, installUpdate, finishUpdate, loadSettings, saveSetting, appDir, exeName,
} from './updater.js';

const UPDATE_STARTUP_DELAY = 3000;
/** Per quanto resta in basso la scritta "aggiornato alla versione…". */
const UPDATED_NOTE = 60000;
const INTERVALS = [5, 10, 15, 30, 60];
const DEFAULT_INTERVAL = 10;
/** Ogni quanto si aggiorna il cerchio e si guarda se è ora di scansionare: con l'orologio, così vale anche dopo la
 * sospensione del PC. A finestra nascosta il WebView rallenta i timer, al più a uno al minuto. */
const TICK = 1000;
/** Argomento dell'avvio con Windows: solo icona nell'area di notifica. */
const TRAY_ARGS = '--window-hidden=true';

const $ = (id) => document.getElementById(id);
/** Stato della rete sorvegliata (devices.js), null finché non c'è una prima scansione. */
let state = null;
/** MAC del router della rete sorvegliata. */
let watched = '';
/** Altra rete a cui il PC è collegato adesso, non sorvegliata. */
let otherNetwork = null;
let working = false;
/** Dati salvati illeggibili: niente scansioni, per non sovrascriverli. */
let blocked = false;
let lastAttempt = 0;

const messageOf = (err) => err?.message || String(err);

/** Stato in fondo alla finestra: funzione, così si ritraduce quando cambia la lingua. */
let status = () => t('starting');
let statusError = false;
function setStatus(text, error = false) {
  status = text;
  statusError = error;
  $('status').textContent = text();
  $('status').classList.toggle('error', error);
}

function setWorking(on) {
  working = on;
  document.body.classList.toggle('working', on);
  $('countdown').setAttribute('aria-disabled', on);
  renderCountdown();
}

/**
 * Messaggio nella pagina, mai Neutralino.os.showMessageBox: finché quello è aperto, anche nascosto dietro la finestra,
 * Neutralino non esegue altre chiamate e la scansione resta ferma. Con `confirm` (testo del pulsante) chiede conferma
 * e risponde 'YES'.
 */
function showMessage(title, text, confirm = '') {
  const actions = el('div', { className: 'actions' }, el('button', { className: 'btn', textContent: t(confirm ? 'cancel' : 'close') }));
  if (confirm) actions.append(el('button', { className: 'btn primary', value: 'YES', textContent: confirm }));
  const dlg = el('dialog', {}, el('form', { method: 'dialog' },
    el('h2', { textContent: title }), el('p', { className: 'message', textContent: text }), actions));
  document.body.append(dlg);
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => { dlg.remove(); resolve(dlg.returnValue); }, { once: true }));
}

// ---------- date ----------

function when(time) {
  const d = new Date(time);
  const lang = document.documentElement.lang;
  const clock = d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return clock;
  return `${d.toLocaleDateString(lang, { day: '2-digit', month: '2-digit', year: '2-digit' })} ${clock}`;
}

// ---------- pagina ----------
// I nomi arrivano dalla rete, quindi da chiunque vi si colleghi: solo textContent, mai HTML.

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function iconButton(icon, title, onclick) {
  const span = el('span', { className: 'icon' });
  span.style.setProperty('--icon', `url(icons/${icon}.svg)`);
  const button = el('button', { className: 'btn icon-btn', title, onclick }, span);
  button.setAttribute('aria-label', title);
  return button;
}

const namesOf = (devices) => devices.map(displayName).join(' / ');

function doubtText(device) {
  const doubt = doubtOf(state, device);
  if (doubt === 'maybe') {
    const twin = state.devices.find((d) => d.id === device.maybe);
    const via = viaOf(state, device);
    if (via.length) return t('doubtMaybeVia', { name: twin ? displayName(twin) : '?', repeater: namesOf(via) });
    return t(isRandomMac(device.mac) ? 'doubtMaybe' : 'doubtMaybeFixed', { name: twin ? displayName(twin) : '?' });
  }
  return { shared: t('doubtShared'), ip: t('doubtIp'), random: t('doubtRandom') }[doubt] || '';
}

function deviceRow(device) {
  const doubt = doubtOf(state, device);
  const dot = el('span', { className: `dot${device.present ? ' on' : ''}`, title: t(device.present ? 'present' : 'absent') });
  dot.setAttribute('role', 'img');
  dot.setAttribute('aria-label', dot.title);

  const name = el('td', {}, el('strong', { textContent: device.label || device.name || t('noName') }));
  if (device.label && device.name) name.append(el('small', { textContent: device.name }));
  if (device.kind) name.append(el('span', { className: 'badge', textContent: t(device.kind) }));
  if (device.repeater) name.append(el('span', { className: 'badge', textContent: t('repeater') }));
  const via = viaOf(state, device);
  if (via.length) name.append(el('span', { className: 'badge', textContent: t('via', { name: namesOf(via) }), title: t('viaHint') }));
  if (!device.known) name.append(el('span', { className: 'badge alert', textContent: t('unknown') }));
  if (doubt && doubt !== 'random') name.append(el('span', { className: 'badge warn', textContent: t('uncertain'), title: doubtText(device) }));
  // di un conosciuto basta il suggerimento sul bollino; di uno sconosciuto la spiegazione si legge
  if (doubt && !device.known) name.append(el('p', { className: 'why', textContent: doubtText(device) }));
  if (device.maybe) {
    name.append(el('div', { className: 'choice' },
      el('button', { className: 'btn', textContent: t('itsHim'), onclick: () => change(() => confirmMaybe(state, device.id)) }),
      el('button', { className: 'btn', textContent: t('itsAnother'), onclick: () => change(() => rejectMaybe(state, device.id)) })));
  }

  const known = el('input', { type: 'checkbox', checked: device.known, disabled: !!device.kind });
  known.setAttribute('aria-label', `${t('colKnown')}: ${displayName(device)}`);
  known.onchange = () => change(() => setKnown(state, device.id, known.checked));

  const actions = el('td', { className: 'row-actions' },
    iconButton('info', t('info'), () => openInfo(device.id)), iconButton('edit', t('rename'), () => rename(device)));
  if (!device.kind) actions.append(iconButton('delete', t('forget'), () => askForget(device)));

  return el('tr', { className: `${device.known ? '' : 'unknown'}${device.present ? '' : ' absent'}` },
    el('td', {}, dot), name, el('td', { textContent: device.ip }), el('td', { className: 'mac', textContent: device.mac }),
    el('td', { textContent: when(device.first) }), el('td', { textContent: when(device.last) }),
    el('td', { className: 'center' }, known), actions);
}

const ipOrder = (ip) => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);

function render() {
  const devices = state?.devices ?? [];
  $('network').textContent = state ? `${state.network.name} · ${state.network.prefix}` : '';
  $('rows').replaceChildren(...[...devices]
    .sort((a, b) => a.known - b.known || b.present - a.present || ipOrder(a.ip) - ipOrder(b.ip))
    .map(deviceRow));

  const events = state?.history ?? [];
  $('no-history').hidden = events.length > 0;
  $('events').replaceChildren(...events.slice(-500).reverse().map((event) => {
    const device = devices.find((d) => d.id === event.id);
    const text = { new: t('eventNew'), arrive: t('eventArrive'), leave: t('eventLeave', { time: when(event.seen) }) }[event.type];
    return el('li', { className: event.type }, el('time', { textContent: when(event.at) }),
      el('span', {}, el('strong', { textContent: device ? displayName(device) : event.name }), ` ${text}`));
  }));

  const unknown = devices.filter((d) => !d.known);
  const banner = (text, label, action) => {
    $('banner').hidden = !text;
    $('banner-text').textContent = text;
    $('banner-btn').textContent = label;
    $('banner-btn').onclick = action;
  };
  if (otherNetwork) banner(t('otherNetwork', { name: otherNetwork.name }), t('watchThis'), () => watchNetwork(otherNetwork));
  else if (unknown.length) {
    const baseline = devices.every((d) => d.first === state.lastScan);
    banner(baseline ? t('firstScan') : t('unknownCount', { n: unknown.length }), t('allKnown'),
      () => change(() => unknown.filter((d) => !d.maybe).forEach((d) => setKnown(state, d.id, true))));
  } else banner('', '', null);
  if ($('info').open) renderInfo();
}

const save = () => saveState(state).catch((err) => setStatus(() => t('saveFailed', { message: messageOf(err) }), true));

/** Modifica fatta dall'utente: si salva e si ridisegna. */
function change(action) {
  action();
  render();
  save();
}

async function rename(device) {
  const dlg = $('rename');
  $('rename-input').value = device.label;
  $('rename-input').placeholder = device.name || device.ip;
  dlg.returnValue = '';
  dlg.showModal();
  await new Promise((resolve) => dlg.addEventListener('close', resolve, { once: true }));
  if (dlg.returnValue === 'save') change(() => setLabel(state, device.id, $('rename-input').value));
}

// ---------- informazioni sul dispositivo e identificazione, solo su richiesta ----------

/** Dispositivo mostrato nella finestra delle informazioni. */
let shown = null;
/** Errore dell'ultima identificazione di quel dispositivo. */
let askError = '';
/** Dispositivi a cui si sta chiedendo adesso. */
const asking = new Set();

const deviceFacts = (device) => [
  [t('routerName'), device.label ? device.name : ''],
  [t('factState'), t(device.present ? 'present' : 'absent')],
  ['IP', device.ip],
  [t('colFirst'), when(device.first)],
  [t('colLast'), when(device.last)],
].filter(([, value]) => value);

const reportFacts = (r) => [
  [t('factName'), r.names.join(', ')],
  [t('factModel'), r.model],
  [t('factPorts'), r.open.map((p) => `${p} (${PORTS[p]})`).join(', ') || t('nonePorts', { n: Object.keys(PORTS).length })],
  [t('factServices'), r.services.join(', ') || t('none')],
].filter(([, value]) => value);

/** Tutti i MAC con cui il dispositivo è riconosciuto, prima quello attuale: [{ mac, note }]. */
function deviceMacs(device) {
  const macs = [device.mac, ...device.macs.filter((mac) => mac !== device.mac)];
  return macs.map((mac) => {
    const kind = {
      own: t('macOwn'), repeater: t('macRepeater', { name: namesOf(repeatersOf(state, mac)) }), shared: t('macShared'),
      factory: t('macFactory'), local: t('macLocal'), changing: t('macChanging'),
    }[macKind(state, device, mac)];
    return { mac, note: macs.length > 1 && mac === device.mac ? `${t('macCurrent')}, ${kind}` : kind };
  });
}

/** Tutto quello che si sa del dispositivo, in testo semplice, per cercare informazioni altrove. */
function deviceText(device) {
  const line = ([k, v]) => `${k}: ${v}`;
  return [
    device.label || device.name || t('noName'),
    ...(device.repeater ? [t('isRepeater')] : []),
    ...deviceFacts(device).map(line),
    ...deviceMacs(device).map(({ mac, note }) => `MAC: ${mac} (${note})`),
    ...(device.report ? [guessText(device), ...reportFacts(device.report).map(line)] : []),
  ].join('\n');
}

function guessText({ report: { guess, sure }, present }) {
  // chi è in rete ha risposto almeno alla scansione: "nessuna risposta" sembrerebbe smentire lo stato
  if (guess === 'silent' && present) return t('silentPresent');
  const text = t(`guess_${guess}`);
  return ['silent', 'unknown'].includes(guess) ? text : t(sure ? 'probably' : 'maybeIs', { guess: text });
}

function renderInfo() {
  const device = state?.devices.find((d) => d.id === shown);
  if (!device) { $('info').close(); return; }
  const rows = (facts) => facts.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', {}, v)]);
  $('info-title').textContent = displayName(device);
  $('info-facts').replaceChildren(...rows([
    ...deviceFacts(device),
    ['MAC', el('ul', {}, ...deviceMacs(device).map(({ mac, note }) => el('li', {}, el('span', { className: 'mac', textContent: mac }), el('small', { textContent: note }))))],
  ]));

  // router e questo PC non sono ripetitori
  $('info-repeater-row').hidden = !!device.kind;
  $('info-repeater').checked = !!device.repeater;
  $('info-repeater-hint').hidden = !device.repeater;

  const busy = asking.has(device.id);
  const report = busy || askError ? null : device.report;
  // questo PC non si interroga
  $('report').hidden = $('info-ask').hidden = device.kind === 'self';
  $('report').classList.toggle('busy', busy);
  $('report-guess').textContent = busy ? t('identifying', { name: displayName(device) }) : askError || (report ? guessText(device) : '');
  $('report-facts').replaceChildren(...rows(report ? reportFacts(report) : []));
  $('report-note').textContent = report ? t('reportAt', { time: when(report.at) }) : t('identifyHint');
  $('info-ask').disabled = busy;
  $('info-ask').textContent = t(device.report ? 'askAgain' : 'identify');
  $('info-copy').textContent = t('copy');
}

function openInfo(id) {
  shown = id;
  askError = '';
  renderInfo();
  $('info').showModal();
}

async function identify(id) {
  if (asking.has(id)) return;
  // la rete sorvegliata può cambiare durante l'attesa: il report va allo stato da cui è partito
  const from = state;
  const device = from.devices.find((d) => d.id === id);
  let error = '';
  askError = '';
  asking.add(id);
  renderInfo();
  try {
    const raw = await identifyDevice(device.ip, from.network.id);
    if (!raw) throw new Error(t('errNotHere'));
    if (setReport(from, id, buildReport(raw, device, Date.now()))) {
      markAnswered(from, id, raw.mac, Date.now());
      render();
      // la scritta in basso conta i presenti
      setStatus(status, statusError);
      await saveState(from).catch((err) => setStatus(() => t('saveFailed', { message: messageOf(err) }), true));
    }
  } catch (err) {
    error = t('identifyFailed', { message: messageOf(err) });
  } finally {
    asking.delete(id);
  }
  if (!$('info').open || shown !== id) return;
  askError = error;
  renderInfo();
}

$('info-repeater').onchange = (e) => change(() => setRepeater(state, shown, e.target.checked));
$('info-ask').onclick = () => identify(shown);
$('info-copy').onclick = async () => {
  await Neutralino.clipboard.writeText(deviceText(state.devices.find((d) => d.id === shown)));
  $('info-copy').textContent = t('copied');
};

async function askForget(device) {
  const answer = await showMessage('Laro', t('forgetConfirm', { name: displayName(device) }), t('forgetYes'));
  if (answer === 'YES') change(() => forget(state, device.id));
}

function showTab(name) {
  for (const tab of ['devices', 'history']) {
    $(tab).hidden = tab !== name;
    $(`tab-${tab}`).setAttribute('aria-selected', tab === name);
  }
}
$('tab-devices').onclick = () => showTab('devices');
$('tab-history').onclick = () => showTab('history');
$('rename-cancel').onclick = () => $('rename').close('');

// ---------- scansione ----------

const interval = () => (Number($('setting-interval').value) || DEFAULT_INTERVAL) * 60000;

/** Il cerchio si riempie fino alla prossima scansione, che parte quando è pieno o con un click. */
function renderCountdown() {
  const circle = $('countdown');
  circle.hidden = blocked;
  const left = working ? interval() : Math.max(0, lastAttempt + interval() - Date.now());
  circle.style.setProperty('--elapsed', (1 - left / interval()).toFixed(4));
  const title = working ? t('scanning') : left < 60000 ? t('nextScanSoon') : t('nextScan', { n: Math.ceil(left / 60000) });
  if (circle.title === title) return;
  circle.title = title;
  circle.setAttribute('aria-label', title);
}

function tick() {
  if (Date.now() - lastAttempt >= interval()) scan();
  renderCountdown();
}

async function notify(devices) {
  const line = (d) => `${displayName(d)}${displayName(d) === d.ip ? '' : ` · ${d.ip}`}`;
  let title;
  let text;
  if (devices.length > 1) {
    title = t('notifyTitleMany', { n: devices.length });
    text = devices.map(line).join('\n');
  } else {
    const [device] = devices;
    title = t(device.maybe ? 'notifyMaybeTitle' : 'notifyTitle');
    text = [line(device), doubtText(device)].filter(Boolean).join('\n');
  }
  await showToast(title, text, await iconFile().catch(() => ''));
}

async function scan() {
  if (working || blocked) return;
  lastAttempt = Date.now();
  setWorking(true);
  setStatus(() => t('scanning'));
  try {
    const { network, entries } = await scanNetwork(watched, [...new Set(state?.devices.map((d) => d.ip))]);
    otherNetwork = entries ? null : network;
    if (entries) {
      if (!watched) await saveSetting('network', watched = network.id);
      state ??= emptyState(network);
      state.network = network;
      const { first, unknown } = applyScan(state, entries, Date.now());
      await saveState(state);
      let notifyError = null;
      if (!first && unknown.length) await notify(unknown).catch((err) => { notifyError = err; });
      if (notifyError) setStatus(() => t('notifyFailed', { message: messageOf(notifyError) }), true);
      else setStatus(() => t('lastScan', {
        time: when(state.lastScan), next: when(lastAttempt + interval()),
        present: state.devices.filter((d) => d.present).length, total: state.devices.length,
      }));
    } else setStatus(() => '');
  } catch (err) {
    setStatus(() => t('scanFailed', { message: messageOf(err) }), true);
  } finally {
    setWorking(false);
    render();
  }
}

/** Passa a sorvegliare la rete a cui il PC è collegato; i dati dell'altra restano nel loro file. */
async function watchNetwork(network) {
  if (working) return;
  otherNetwork = null;
  await saveSetting('network', network.id);
  await openNetwork(network.id);
  await scan();
}

async function openNetwork(id) {
  watched = id;
  state = null;
  blocked = false;
  try {
    if (id) state = await loadState(id);
  } catch (err) {
    blocked = true;
    setStatus(() => t('dataUnreadable', { message: messageOf(err) }), true);
  }
  render();
}

$('countdown').onclick = scan;

// ---------- finestra, area di notifica, avvio con Windows ----------

async function showWindow() {
  await Neutralino.window.unminimize().catch(() => {});
  await Neutralino.window.show();
  await Neutralino.window.focus().catch(() => {});
}

async function quit() {
  await saveState(state).catch(() => {});
  await Neutralino.app.exit();
}

const setTray = () => Neutralino.os.setTray({
  icon: '/resources/icons/tray.png',
  menuItems: [{ id: 'open', text: t('trayOpen') }, { id: 'quit', text: t('trayQuit') }],
});

async function initAutostart() {
  const box = $('setting-autostart');
  box.checked = await autostartEnabled();
  // dai sorgenti l'exe è il binario di Neutralino: avviarlo con Windows non avrebbe senso
  box.disabled = NL_RESMODE !== 'embedded';
  $('autostart-sources').hidden = !box.disabled;
  box.onchange = async () => {
    try {
      const dir = await appDir();
      await setAutostart(box.checked, `${dir}\\${exeName()}`, dir, TRAY_ARGS);
    } catch (err) {
      showMessage('Laro', t('autostartFailed', { message: messageOf(err) }));
    }
    box.checked = await autostartEnabled();
  };
}

// ---------- impostazioni ----------

const systemDark = matchMedia('(prefers-color-scheme: dark)');

function applyTheme() {
  const theme = $('setting-theme').value;
  document.documentElement.dataset.theme = theme === 'system' ? (systemDark.matches ? 'dark' : 'light') : theme;
}

function applyLanguage() {
  setLanguage($('setting-language').value);
  $('app-version').textContent = t('version', { version: NL_APPVERSION });
  for (const option of $('setting-interval').options) option.textContent = t('minutes', { n: option.value });
  setStatus(status, statusError);
  render();
  setTray().catch(() => {});
}

async function initSettings() {
  const settings = await loadSettings();
  $('setting-interval').replaceChildren(...INTERVALS.map((n) => new Option(n, n)));
  const bind = (id, key, def, apply) => {
    const select = $(id);
    select.value = settings[key] ?? def;
    if (!select.value) select.value = def;
    select.onchange = async () => { apply?.(); await saveSetting(key, select.value); };
    apply?.();
  };
  bind('setting-interval', 'interval', DEFAULT_INTERVAL, () => setStatus(status, statusError));
  bind('setting-language', 'language', 'system', applyLanguage);
  bind('setting-theme', 'theme', 'system', applyTheme);
  systemDark.onchange = applyTheme;
  $('setting-check-updates').checked = settings.checkUpdates !== false;
  $('setting-check-updates').onchange = (e) => saveSetting('checkUpdates', e.target.checked);
  $('settings-btn').onclick = () => $('settings').showModal();
  return settings;
}

// ---------- aggiornamenti (updater.js, come in muko e sila) ----------

let checkingUpdates = false;

/** manual: chiesto dall'utente, che vede l'esito anche se non c'è nulla di nuovo e a cui si ripropone una versione saltata. */
async function checkForUpdates(manual) {
  if (checkingUpdates) return;
  checkingUpdates = true;
  const btn = $('btn-check-updates');
  btn.disabled = true;
  btn.textContent = t('checking');
  let release = null;
  try {
    release = await latestRelease();
  } catch (err) {
    if (manual) showMessage(t('updates'), t('checkFailed', { message: messageOf(err) }));
    else console.warn('Verifica degli aggiornamenti non riuscita', err);
    return;
  } finally {
    checkingUpdates = false;
    btn.disabled = false;
    btn.textContent = t('checkNow');
  }
  if (!release || compareVersions(release.version, NL_APPVERSION) <= 0) {
    if (manual) showMessage(t('updates'), t('upToDate', { version: NL_APPVERSION }));
    return;
  }
  if (!manual && (await loadSettings()).skippedVersion === release.version) return;
  await offerUpdate(release);
}

async function offerUpdate(release) {
  const blocker = await updateBlocker();
  $('update-text').textContent = t('updateText', {
    version: release.version, current: NL_APPVERSION, size: (release.download.size / 1048576).toFixed(1),
  });
  $('update-notes').textContent = release.notes.trim();
  $('update-blocker').textContent = blocker || '';
  $('btn-install-update').disabled = !!blocker;
  if ($('settings').open) $('settings').close();
  const dlg = $('update');
  dlg.returnValue = '';
  dlg.showModal();
  const choice = await new Promise((resolve) => dlg.addEventListener('close', () => resolve(dlg.returnValue), { once: true }));
  if (choice === 'skip') saveSetting('skippedVersion', release.version);
  if (choice === 'page') Neutralino.os.open(release.page);
  if (choice === 'install') await startUpdate(release);
}

async function startUpdate(release) {
  if (working) {
    showMessage(t('updates'), t('waitScan'));
    return;
  }
  setWorking(true);
  setStatus(() => t('downloading', { version: release.version }));
  try {
    await installUpdate(release, []);
  } catch (err) {
    setWorking(false);
    setStatus(() => '');
    showMessage(t('updates'), t('installFailed', { message: messageOf(err) }));
  }
}

async function initUpdates(settings) {
  $('btn-check-updates').onclick = () => checkForUpdates(true);
  const updated = await finishUpdate().catch(() => null);
  if (updated) {
    $('updated').textContent = t('updated', { version: updated.to });
    setTimeout(() => { $('updated').textContent = ''; }, UPDATED_NOTE);
  }
  if (settings.checkUpdates !== false) setTimeout(() => checkForUpdates(false), UPDATE_STARTUP_DELAY);
}

// ---------- avvio ----------

Neutralino.init();
if (!await claimInstance(exeName(), showWindow)) {
  await Neutralino.app.exit();
} else {
  Neutralino.events.on('windowClose', () => Neutralino.window.hide());
  Neutralino.events.on('trayMenuItemClicked', ({ detail }) => (detail.id === 'quit' ? quit() : showWindow()));
  Neutralino.window.setTitle(`Laro - v${NL_APPVERSION}`).catch(() => {});
  const settings = await initSettings();
  initAutostart();
  initUpdates(settings);
  await openNetwork(settings.network || '');
  scan();
  setInterval(tick, TICK);
}
