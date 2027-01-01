// Dati inventati: mai nomi, MAC o IP reali.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyState, applyScan, setKnown, setLabel, confirmMaybe, rejectMaybe, forget, doubtOf, isRandomMac, markAnswered, setRepeater, viaOf, macKind,
  HISTORY_LIMIT,
} from '../resources/js/devices.js';

const TV = '00-11-22-00-00-01';
const REPEATER = '00-11-22-00-00-99';
const RANDOM1 = '02-AA-AA-AA-AA-01';
const RANDOM2 = '06-BB-BB-BB-BB-02';
const e = (ip, mac, name = '', kind = '') => ({ ip: `10.0.0.${ip}`, mac, name, kind });

/** Stato con una prima scansione fatta e tutti conosciuti. */
function home(...entries) {
  const s = emptyState({ id: 'r' });
  assert.equal(applyScan(s, entries, 1).first, true);
  for (const d of s.devices) setKnown(s, d.id, true);
  return s;
}
const scan = (s, now, ...entries) => applyScan(s, entries, now).unknown;

test('MAC casuale: secondo bit meno significativo del primo byte', () => {
  assert.equal(isRandomMac(RANDOM1), true);
  assert.equal(isRandomMac(RANDOM2), true);
  assert.equal(isRandomMac(TV), false);
});

test('un MAC normale resta lo stesso dispositivo anche con un altro IP', () => {
  const s = home(e(5, TV, 'tv.lan'));
  assert.equal(scan(s, 2, e(9, TV, 'tv.lan')).length, 0);
  assert.equal(scan(s, 3, e(9, TV, 'televisore.lan')).length, 0);
  assert.equal(s.devices.length, 1);
  assert.equal(s.devices[0].ip, '10.0.0.9');
});

test('uno sconosciuto viene segnalato una volta sola, finché resta', () => {
  const s = home(e(5, TV, 'tv.lan'));
  assert.equal(scan(s, 2, e(5, TV, 'tv.lan'), e(6, '00-11-22-00-00-02')).length, 1);
  assert.equal(scan(s, 3, e(5, TV, 'tv.lan'), e(6, '00-11-22-00-00-02')).length, 0);
});

test('assente solo dopo due scansioni a vuoto; storico di uscita e ritorno', () => {
  const s = home(e(5, TV, 'tv.lan'));
  scan(s, 2);
  assert.equal(s.devices[0].present, true);
  scan(s, 3);
  assert.equal(s.devices[0].present, false);
  scan(s, 4, e(5, TV, 'tv.lan'));
  assert.deepEqual(s.history.map((h) => h.type), ['new', 'leave', 'arrive']);
  assert.equal(s.history[1].seen, 1);
  assert.equal(s.devices[0].first, 1);
});

test('chi risponde a Identifica torna connesso, se è davvero lui', () => {
  const s = home(e(5, TV, 'tv.lan'));
  scan(s, 2);
  scan(s, 3);
  const [tv] = s.devices;
  markAnswered(s, tv.id, '', 4);
  markAnswered(s, tv.id, RANDOM1, 4);
  assert.equal(tv.present, false);
  markAnswered(s, tv.id, TV, 5);
  assert.deepEqual([tv.present, tv.last, tv.misses], [true, 5, 0]);
  markAnswered(s, tv.id, TV, 6);
  assert.deepEqual(s.history.map((h) => h.type), ['new', 'leave', 'arrive']);
});

test('dietro un ripetitore non torna connesso se il suo IP è ormai di un altro', () => {
  const s = home(e(5, REPEATER, 'a.lan'), e(6, REPEATER, 'b.lan'));
  scan(s, 2, e(5, REPEATER, 'b.lan'));
  scan(s, 3, e(5, REPEATER, 'b.lan'));
  const a = s.devices.find((d) => d.name === 'a.lan');
  markAnswered(s, a.id, REPEATER, 4);
  assert.equal(a.present, false);
});

test('stesso MAC su più IP: dispositivi distinti per nome, segnati incerti', () => {
  const s = home(e(5, REPEATER, 'a.lan'), e(6, REPEATER, 'b.lan'), e(7, REPEATER));
  assert.equal(s.devices.length, 3);
  assert.deepEqual(s.devices.map((d) => doubtOf(s, d)), ['shared', 'shared', 'ip']);
  // IP scambiati: conta il nome
  assert.equal(scan(s, 2, e(6, REPEATER, 'a.lan'), e(5, REPEATER, 'b.lan'), e(7, REPEATER)).length, 0);
  assert.equal(s.devices.find((d) => d.name === 'a.lan').ip, '10.0.0.6');
  // un ospite dietro il ripetitore non passa per uno di casa
  assert.equal(scan(s, 3, e(6, REPEATER, 'ospite.lan'))[0].name, 'ospite.lan');
});

test('ripetitore: anche con un solo dispositivo visibile il MAC resta condiviso', () => {
  const s = home(e(5, REPEATER, 'a.lan'), e(6, REPEATER, 'b.lan'));
  assert.equal(scan(s, 2, e(8, REPEATER, 'c.lan')).length, 1);
});

test('stesso MAC con nome e IP diversi: ripetitore scoperto, dispositivo nuovo', () => {
  const s = home(e(5, REPEATER, 'a.lan'));
  assert.equal(scan(s, 2, e(6, REPEATER, 'ospite.lan')).length, 1);
  assert.ok(s.sharedMacs.includes(REPEATER));
});

test('ripetitore: il DNS che non risponde non crea un ospite', () => {
  const s = home(e(5, REPEATER, 'a.lan'), e(6, REPEATER, 'b.lan'));
  assert.equal(scan(s, 2, e(5, REPEATER), e(6, REPEATER, 'b.lan')).length, 0);
  assert.equal(s.devices[0].name, 'a.lan');
});

test('ripetitore: un nome nuovo sull\'IP di un conosciuto senza nome viene segnalato', () => {
  const s = home(e(5, REPEATER), e(6, REPEATER, 'b.lan'));
  assert.equal(scan(s, 2, e(5, REPEATER, 'ospite.lan')).length, 1);
});

test('due con lo stesso nome dietro il ripetitore restano due', () => {
  const s = home(e(5, REPEATER, 'telefono.lan'), e(6, REPEATER, 'b.lan'));
  const [guest] = scan(s, 2, e(5, REPEATER, 'telefono.lan'), e(6, REPEATER, 'b.lan'), e(7, REPEATER, 'telefono.lan'));
  assert.equal(guest.ip, '10.0.0.7');
  assert.equal(guest.maybe, null);
});

test('telefono con un nuovo MAC casuale: proposto come quello conosciuto, e unito se confermato', () => {
  const s = home(e(5, RANDOM1, 'telefono.lan'));
  const id = s.devices[0].id;
  setLabel(s, id, ' Il mio telefono ');
  const [found] = scan(s, 2, e(6, RANDOM2, 'telefono.lan'));
  assert.equal(found.maybe, id);
  assert.equal(doubtOf(s, found), 'maybe');
  confirmMaybe(s, found.id);
  assert.equal(s.devices.length, 1);
  assert.equal(s.devices[0].label, 'Il mio telefono');
  assert.equal(s.devices[0].first, 1);
  assert.ok(s.history.every((h) => h.id === id));
  assert.equal(scan(s, 3, e(5, RANDOM1, 'telefono.lan')).length, 0);
  assert.equal(scan(s, 4, e(6, RANDOM2, 'telefono.lan')).length, 0);
});

test('nuovo MAC rifiutato, o visto insieme all\'altro: è un dispositivo diverso', () => {
  const s = home(e(5, RANDOM1, 'telefono.lan'));
  const [a] = scan(s, 2, e(6, RANDOM2, 'telefono.lan'));
  rejectMaybe(s, a.id);
  assert.equal(doubtOf(s, a), 'random');
  assert.equal(a.known, false);

  const s2 = home(e(5, RANDOM1, 'telefono.lan'));
  const [b] = scan(s2, 2, e(6, RANDOM2, 'telefono.lan'));
  scan(s2, 3, e(5, RANDOM1, 'telefono.lan'), e(6, RANDOM2, 'telefono.lan'));
  assert.equal(b.maybe, null);
});

test('ripetitore: chi mostra il suo MAC passa da lui, e con un nome non è incerto', () => {
  const s = home(e(4, REPEATER, 'rip.lan'), e(5, REPEATER, 'a.lan'), e(7, REPEATER));
  const [rip, a, noName] = s.devices;
  setRepeater(s, rip.id, true);
  assert.deepEqual([rip, a, noName].map((d) => doubtOf(s, d)), [null, null, 'ip']);
  assert.deepEqual([rip, a].map((d) => viaOf(s, d).length), [0, 1]);
  assert.deepEqual([rip, a].map((d) => macKind(s, d, REPEATER)), ['own', 'repeater']);
  setRepeater(s, rip.id, false);
  assert.equal(doubtOf(s, a), 'shared');
  assert.equal(macKind(s, a, REPEATER), 'shared');
});

test('il MAC del ripetitore non riconosce chi ci passa, nemmeno se è uno solo', () => {
  const s = home(e(4, REPEATER, 'rip.lan'));
  setRepeater(s, s.devices[0].id, true);
  const [guest] = scan(s, 2, e(5, REPEATER, 'ospite.lan'));
  assert.equal(viaOf(s, guest).length, 1);
  assert.equal(doubtOf(s, guest), null);
  // un altro IP senza nome, da solo: può essere chiunque
  assert.equal(scan(s, 3, e(8, REPEATER)).length, 1);
  assert.equal(s.devices.length, 3);
});

test('il ripetitore resta lui con un altro dei suoi MAC, e con un altro IP', () => {
  const s = home(e(4, TV, 'rip.lan'));
  const [rip] = s.devices;
  setRepeater(s, rip.id, true);
  assert.equal(scan(s, 2, e(4, RANDOM1, 'rip.lan')).length, 0);
  assert.deepEqual(rip.macs, [TV, RANDOM1]);
  assert.equal(scan(s, 3, e(9, TV)).length, 0);
  assert.equal(rip.ip, '10.0.0.9');
});

test('un MAC diretto "cambia" solo se se ne sono visti almeno due non di fabbrica', () => {
  const s = home(e(4, REPEATER, 'rip.lan'), e(5, RANDOM1, 'telefono.lan'));
  const [rip, phone] = s.devices;
  setRepeater(s, rip.id, true);
  rip.macs.push('0A-CC-CC-CC-CC-03');
  phone.macs.push('0A-CC-CC-CC-CC-03', TV);
  assert.deepEqual(phone.macs.map((m) => macKind(s, phone, m)), ['local', 'repeater', 'factory']);
  phone.macs.push(RANDOM2);
  assert.equal(macKind(s, phone, RANDOM1), 'changing');
});

test('questo PC e il router sono conosciuti da soli', () => {
  const s = emptyState({ id: 'r' });
  assert.equal(scan(s, 1, e(1, TV, 'router.lan', 'router'), e(2, RANDOM1, 'PC', 'self')).length, 0);
  assert.equal(scan(s, 2, e(1, TV, 'router.lan', 'router'), e(3, RANDOM2, 'PC', 'self')).length, 0);
  assert.equal(s.devices.length, 2);
});

test('dimenticato, se ricompare è nuovo', () => {
  const s = home(e(5, TV, 'tv.lan'));
  forget(s, s.devices[0].id);
  assert.equal(scan(s, 2, e(5, TV, 'tv.lan')).length, 1);
});

test('lo stato sopravvive al salvataggio e lo storico ha un limite', () => {
  let s = home(e(5, TV, 'tv.lan'));
  s = JSON.parse(JSON.stringify(s));
  assert.equal(scan(s, 2, e(5, TV, 'tv.lan')).length, 0);
  assert.equal(s.devices[0].known, true);
  for (let i = 3; i < HISTORY_LIMIT * 2; i++) scan(s, i, ...(i % 3 ? [] : [e(5, TV, 'tv.lan')]));
  assert.equal(s.history.length, HISTORY_LIMIT);
});
