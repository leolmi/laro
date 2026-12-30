// Risposte inventate: mai dati di dispositivi reali.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDns, buildReport, collect, GUESSES, PORTS } from '../resources/js/identify.js';
import { LANGUAGES } from '../resources/js/i18n.js';

const label = (s) => s.split('.').flatMap((l) => [Buffer.from([Buffer.byteLength(l)]), Buffer.from(l)]);
const name = (s) => Buffer.concat([...label(s), Buffer.from([0])]);
const u16 = (...n) => Buffer.concat(n.map((v) => Buffer.from([v >> 8, v & 255])));
const rr = (n, type, data) => Buffer.concat([name(n), u16(type, 1, 0, 120, data.length), data]);
const txt = (...list) => Buffer.concat(list.flatMap((s) => [Buffer.from([Buffer.byteLength(s)]), Buffer.from(s)]));
const dns = (...records) => Buffer.concat([u16(0, 0x8400, 0, records.length, 0, 0), ...records]);
const mdns = (...records) => ({ port: 5353, data: dns(...records).toString('base64') });
const report = (raw, device = {}) => buildReport(raw, device, 1);

test('DNS: nomi compressi, TXT con accenti, risposte rotte', () => {
  const packet = Buffer.concat([u16(0, 0x8400, 0, 1, 0, 0), name('_hap._tcp.local'), u16(12, 1, 0, 120, 7), Buffer.from([4]), Buffer.from('luce'), u16(0xc00c)]);
  assert.deepEqual(parseDns(packet), [{ name: '_hap._tcp.local', type: 12, target: 'luce._hap._tcp.local' }]);
  assert.deepEqual(parseDns(dns(rr('a.local', 16, txt('fn=Caffè'))))[0].txt, ['fn=Caffè']);
  // rimando a se stesso, pacchetto tagliato, vuoto: nessun blocco e nessuna eccezione
  assert.deepEqual(parseDns(Buffer.concat([u16(0, 0, 0, 1, 0, 0), u16(0xc00c)])), []);
  for (let i = 0; i < packet.length; i++) parseDns(packet.subarray(0, i));
});

test('Echo con schermo: porte Echo e Matter lettore video', () => {
  const r = report({ open: [55443, 8009, 55442], replies: [mdns(rr('x._matterd._udp.local', 16, txt('DT=35', 'DN=Cucina')))] });
  assert.equal(r.guess, 'amazonScreen');
  assert.equal(r.sure, true);
  assert.deepEqual(r.open, [8009, 55442, 55443]);
  assert.deepEqual(r.names, ['Cucina']);
});

test('Fire TV riconosciuta dal nome; ripetitore con pagina web', () => {
  assert.equal(report({ open: [55442], replies: [mdns(rr('x._matterd._udp.local', 16, txt('DT=35', 'DN=FireTVStick di prova')))] }).guess, 'fireTv');
  assert.deepEqual(report({ open: [22, 80, 443] }).guess, 'web');
});

test('una sola porta non basta per dirsi sicuri', () => {
  const r = report({ open: [55443] });
  assert.deepEqual([r.guess, r.sure], ['amazon', false]);
});

test('Google Cast, stampante, router', () => {
  assert.equal(report({ replies: [mdns(rr('_googlecast._tcp.local', 12, name('x._googlecast._tcp.local')), rr('x._googlecast._tcp.local', 16, txt('md=Modello', 'fn=Salotto')))] }).guess, 'cast');
  assert.equal(report({ open: [80, 631, 9100] }).guess, 'printer');
  const router = report({ open: [22, 80, 445], replies: [mdns(rr('_smb._tcp.local', 12, name('x._smb._tcp.local')))] }, { kind: 'router' });
  assert.deepEqual([router.guess, router.sure], ['router', true]);
});

test('descrizione UPnP: nome, produttore e modello', () => {
  const text = '<root><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>Sala &amp; Co</friendlyName><manufacturer>ACME</manufacturer><modelName>TV 1</modelName></root>';
  const r = report({ pages: [{ kind: 'upnp', text }] });
  assert.deepEqual([r.guess, r.names, r.model], ['tv', ['Sala & Co'], 'ACME TV 1']);
});

test('chi non risponde, e chi risponde senza dire che cos\'è', () => {
  assert.deepEqual([report({}).guess, report({}).sure], ['silent', false]);
  assert.equal(report({ pages: [{ kind: 'cast', text: '{"name":"Boh"}' }] }).guess, 'unknown');
});

test('testi dal dispositivo: brevi, pochi e senza caratteri di controllo', () => {
  const r = collect({ replies: [mdns(...Array.from({ length: 40 }, (_, i) => rr('x._hap._tcp.local', 16, txt(`fn=${i}\u202e\n${'z'.repeat(200)}`))))] });
  assert.equal(r.names.length, 12);
  assert.ok(r.names.every((n) => n.length <= 80 && !/[\n\u202e]/.test(n)));
});

test('ogni ipotesi ha un testo e ogni porta una descrizione', () => {
  for (const guess of GUESSES) assert.ok(LANGUAGES.it[`guess_${guess}`], guess);
  assert.ok(Object.values(PORTS).every(Boolean));
});
