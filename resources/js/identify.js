// Interpreta le risposte di un dispositivo interrogato su richiesta (network.js, identifyDevice) e ne ricava un
// report con un'ipotesi. Nessun accesso a rete o disco: solo dati, provati dai test. Le risposte arrivano da un
// dispositivo qualsiasi: si leggono con i controlli sui limiti e si tengono pochi testi brevi.

const MAX_TEXT = 80;
const MAX_ITEMS = 12;

/** Porte provate, con quello che di solito c'è dietro. */
export const PORTS = {
  22: 'SSH', 80: 'web', 443: 'web', 445: 'file Windows/NAS', 554: 'RTSP', 631: 'IPP', 1883: 'MQTT', 5000: 'UPnP/AirPlay',
  5555: 'ADB', 6668: 'Tuya', 7000: 'AirPlay', 8008: 'Google Cast', 8009: 'Cast', 8080: 'web', 8443: 'web', 9100: 'JetDirect',
  9999: 'Kasa', 55442: 'Echo', 55443: 'Echo', 62078: 'iOS',
};

/** Servizi mDNS chiesti per nome: molti dispositivi non rispondono all'elenco generale. */
export const SERVICES = [
  '_services._dns-sd._udp', '_googlecast._tcp', '_androidtvremote2._tcp', '_airplay._tcp', '_raop._tcp', '_companion-link._tcp',
  '_device-info._tcp', '_ipp._tcp', '_printer._tcp', '_pdl-datastream._tcp', '_hap._tcp', '_matter._tcp', '_matterc._udp',
  '_matterd._udp', '_amzn-wplay._tcp', '_amzn-alexa._tcp', '_spotify-connect._tcp', '_sonos._tcp', '_hue._tcp', '_shelly._tcp',
  '_esphomelib._tcp', '_smb._tcp', '_workstation._tcp',
].map((s) => `${s}.local`);

// eslint-disable-next-line no-control-regex
const clean = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, MAX_TEXT);
const unique = (list) => [...new Set(list.map(clean).filter(Boolean))].slice(0, MAX_ITEMS);

/** Record di una risposta DNS: [{ name, type, target } | { name, type, txt: [] }]; quelli letti prima di un errore. */
export function parseDns(bytes) {
  const records = [];
  const text = new TextDecoder();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readName = (start) => {
    const labels = [];
    let at = start;
    let end = null;
    for (let jumps = 0; ;) {
      const len = view.getUint8(at);
      if (len === 0) return { name: labels.join('.'), end: end ?? at + 1 };
      if ((len & 0xc0) === 0xc0) {
        if (++jumps > 20) throw new RangeError('troppi rimandi');
        end ??= at + 2;
        at = view.getUint16(at) & 0x3fff;
        continue;
      }
      if (at + 1 + len > bytes.length || labels.length > 60) throw new RangeError('nome troncato');
      labels.push(text.decode(bytes.subarray(at + 1, at + 1 + len)));
      at += 1 + len;
    }
  };
  try {
    let at = 12;
    for (let i = view.getUint16(4); i > 0; i--) at = readName(at).end + 4;
    for (let i = view.getUint16(6) + view.getUint16(8) + view.getUint16(10); i > 0; i--) {
      const { name, end } = readName(at);
      const type = view.getUint16(end);
      const data = end + 10;
      at = data + view.getUint16(end + 8);
      if (type === 12) records.push({ name, type, target: readName(data).name });
      else if (type === 16) {
        const txt = [];
        for (let p = data; p < at; p += 1 + view.getUint8(p)) txt.push(text.decode(bytes.subarray(p + 1, Math.min(at, p + 1 + view.getUint8(p)))));
        records.push({ name, type, txt });
      }
    }
  } catch { /* risposta incompleta o malformata: vale quello che si è letto */ }
  return records;
}

const fromBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const xmlTag = (xml, tag) => xml.match(new RegExp(`<${tag}>([^<]{1,200})</${tag}>`, 'i'))?.[1]
  .replace(/&(amp|lt|gt|quot|apos);/g, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e]));

/** Fatti raccolti dalle risposte grezze: { open, refused, services, names, model, matterType }. */
export function collect(raw) {
  const services = [];
  const names = [];
  const models = [];
  let matterType = null;
  for (const reply of raw.replies ?? []) {
    const bytes = fromBase64(reply.data);
    if (reply.port !== 5353) {
      const text = new TextDecoder().decode(bytes);
      for (const [, type] of text.matchAll(/^ST:\s*urn:[\w.-]+:device:(\w+)/gim)) services.push(type);
      continue;
    }
    for (const record of parseDns(bytes)) {
      for (const [service] of `${record.name} ${record.target ?? ''}`.matchAll(/_[\w-]+\._(?:tcp|udp)(?=\.local)/g)) {
        if (service !== '_dns-sd._udp') services.push(service);
      }
      for (const entry of record.txt ?? []) {
        const [, key, value] = entry.match(/^([^=]+)=(.*)$/s) ?? [];
        if (!value) continue;
        // nomi e modelli hanno chiavi diverse a seconda del servizio
        if (/^(fn|DN)$/.test(key)) names.push(value);
        else if (/^(md|model|ty|am|manufacturer|usb_MFG|usb_MDL)$/.test(key)) models.push(value);
        else if (key === 'DT' && /_matter/.test(record.name)) matterType = Number(value);
      }
    }
  }
  for (const page of raw.pages ?? []) {
    if (page.kind === 'cast') {
      try { names.push(JSON.parse(page.text).name); } catch { /* non è la pagina attesa */ }
      continue;
    }
    names.push(xmlTag(page.text, 'friendlyName'));
    models.push([xmlTag(page.text, 'manufacturer'), xmlTag(page.text, 'modelName')].filter(Boolean).join(' '));
    for (const [, type] of page.text.matchAll(/<deviceType>urn:[\w.-]+:device:(\w+)/gi)) services.push(type);
  }
  return {
    open: (raw.open ?? []).filter((p) => PORTS[p]).sort((a, b) => a - b), refused: raw.refused ?? 0,
    services: unique(services), names: unique(names), model: unique(models).join(', '), matterType,
  };
}

// Indizi: [ipotesi, peso, prova]. Un servizio annunciato pesa 2, una porta aperta 1: con 2 l'ipotesi è buona.
const CLUES = [
  // il router lo si conosce già dalla rete: vince su tutto
  ['router', 9, (f) => f.router],
  ['router', 2, (f) => f.services.includes('InternetGatewayDevice')],
  ['fireTv', 4, (f) => f.names.some((n) => /fire\s?tv/i.test(n))],
  ['amazon', 1, (f) => f.open.includes(55442) || f.open.includes(55443)],
  ['amazon', 2, (f) => f.has(/^_amzn-/) || /\bamazon\b/i.test(f.model)],
  ['androidTv', 3, (f) => f.has(/^_androidtvremote/)],
  ['cast', 2, (f) => f.has(/^_googlecast/)],
  ['cast', 1, (f) => f.open.includes(8008)],
  ['appleTv', 3, (f) => /AppleTV|AudioAccessory/i.test(f.model)],
  ['apple', 2, (f) => f.open.includes(62078)],
  ['apple', 1, (f) => f.has(/^_companion-link/)],
  ['printer', 2, (f) => f.has(/^_(ipp|printer|pdl-datastream)\b/)],
  ['printer', 1, (f) => f.open.includes(631) || f.open.includes(9100)],
  ['speaker', 3, (f) => f.has(/^_sonos/)],
  ['tv', 2, (f) => /\b(tv|bravia|webos|tizen)\b/i.test(f.model)],
  ['tv', 1, (f) => f.services.includes('MediaRenderer') || f.matterType === 35],
  ['tv', 1, (f) => f.has(/^_airplay/) || f.open.includes(7000)],
  ['camera', 1, (f) => f.open.includes(554)],
  ['camera', 1, (f) => /\b(camera|ipcam|onvif)\b/i.test(f.model)],
  ['smartHome', 2, (f) => f.has(/^_(hap|hue|shelly|esphomelib)\b/)],
  ['smartHome', 1, (f) => f.has(/^_matter/) || [1883, 6668, 9999].some((p) => f.open.includes(p))],
  ['computer', 2, (f) => f.has(/^_(smb|workstation)\b/)],
  ['computer', 1, (f) => f.open.includes(445)],
  ['web', 1, (f) => [80, 443, 8080, 8443].some((p) => f.open.includes(p))],
];
export const GUESSES = [...new Set(CLUES.map(([guess]) => guess)), 'amazonScreen', 'silent', 'unknown'];

/** Report da salvare con il dispositivo; `sure`: almeno due indizi, o uno forte. */
export function buildReport(raw, device, now) {
  const facts = collect(raw);
  const probe = { ...facts, router: device.kind === 'router', has: (re) => facts.services.some((s) => re.test(s)) };
  const score = new Map();
  for (const [guess, weight, test] of CLUES) if (test(probe)) score.set(guess, (score.get(guess) || 0) + weight);
  // a parità vince la prima; Matter "lettore video" su un Echo dice che ha uno schermo, o che è una Fire TV
  let [guess, points] = [...score].reduce((best, item) => (item[1] > best[1] ? item : best), ['', 0]);
  if (score.has('amazon') && facts.matterType === 35 && points <= score.get('amazon') + 1) {
    guess = 'amazonScreen';
    points = score.get('amazon') + 1;
  }
  if (!guess) guess = facts.open.length || facts.services.length || facts.names.length || facts.model ? 'unknown' : 'silent';
  return { at: now, guess, sure: points >= 2, ...facts };
}
