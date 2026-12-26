import test from 'node:test';
import assert from 'node:assert/strict';
import { activePack, pickPack, packState, packVideos, searchText, jstTime, tollFor, isShortVideo } from '../src/packs.js';
import { merge, stamp } from '../src/merge.js';
const jst = s => Date.parse(s + ':00+09:00');   // 2026-12-21 is a Monday
const S = (x = {}) => ({ ...packState({}), ...x });
const on = (s, t) => activePack(s, jst(t)).pack;

test('starting schedule, in Japan time', () => {
  const s = S();
  assert.equal(on(s, '2026-12-21T05:59'), null); assert.equal(on(s, '2026-12-21T06:00'), 'morning'); assert.equal(on(s, '2026-12-21T09:00'), null);
  assert.equal(on(s, '2026-12-21T19:30'), 'fitness'); assert.equal(on(s, '2026-12-21T20:00'), 'cooking'); assert.equal(on(s, '2026-12-21T21:00'), null);
  assert.equal(on(s, '2026-12-26T19:30'), null); assert.equal(on(s, '2026-12-26T07:00'), 'morning');   // Saturday
  assert.equal(jstTime(activePack(s, jst('2026-12-21T19:30')).until), '20:00');
});
test('past midnight belongs to the day it started; the later start wins an overlap', () => {
  const s = S({ packTimes: [{ id: 'a', pack: 'focus', days: [1], from: '22:00', to: '01:00' }, { id: 'b', pack: 'lift', days: [1], from: '23:00', to: '23:30' }] });
  assert.equal(on(s, '2026-12-22T00:30'), 'focus'); assert.equal(on(s, '2026-12-21T00:30'), null); assert.equal(on(s, '2026-12-21T23:10'), 'lift'); assert.equal(on(s, '2026-12-21T23:40'), 'focus');
});
test('times that make no sense, or belong to a deleted pack, do nothing', () => {
  const t = x => [{ id: 'a', pack: 'focus', days: [1], from: '10:00', to: '11:00', ...x }];
  for (const x of [{ to: '10:00' }, { from: '' }, { days: [] }, { pack: 'gone' }]) assert.equal(on(S({ packTimes: t(x) }), '2026-12-21T10:30'), null);
});
test('a choice by hand holds until the next change, at least an hour', () => {
  const pick = (t, id) => { const s = S(); return { ...s, packPick: pickPack(s, id, jst(t)) }; };
  let s = pick('2026-12-21T19:05', 'lift'); assert.equal(on(s, '2026-12-21T20:04'), 'lift'); assert.equal(on(s, '2026-12-21T20:06'), 'cooking');
  s = pick('2026-12-21T22:00', 'lift'); assert.equal(on(s, '2026-12-22T05:59'), 'lift'); assert.equal(on(s, '2026-12-22T06:01'), 'morning');
  s = pick('2026-12-21T06:10', null); assert.equal(on(s, '2026-12-21T08:00'), null); assert.equal(activePack(s, jst('2026-12-21T08:00')).by, 'hand');
});
test('automatic off: no schedule, and a choice stays', () => {
  const s = S({ packAuto: false }); assert.equal(on(s, '2026-12-21T19:30'), null);
  s.packPick = pickPack(s, 'focus', jst('2026-12-21T19:30')); assert.equal(on(s, '2027-01-21T03:00'), 'focus');
  assert.equal(on({ ...s, packs: s.packs.filter(p => p.id !== 'focus') }, '2026-12-21T19:30'), null);
});
test('only new videos: playlists, creators newest first, then found; saved, watched and removed ones out', () => {
  const v = (x, published) => ({ vid: x, title: x, published }), s = S({ packItems: [{ pack: 'focus', pid: 'UUa', creator: true }, { pack: 'focus', pid: 'UUb', creator: true }, { pack: 'focus', pid: 'P' }, { pack: 'focus', ...v('a') }, { pack: 'lift', ...v('z') }], packHidden: ['focus:c', 'lift:d'], favs: [v('f')], watched: [v('w')] });
  const words = searchText(s.packs.find(p => p.id === 'focus').words), found = { pl: { P: { items: [v('b'), v('a')] }, UUa: { items: [v('n1', '2026-12-20'), v('w', '2026-12-19')] }, UUb: { items: [v('n2', '2026-12-22'), v('n0', '2026-12-01')] } }, kw: { focus: { words, items: ['b', 'c', 'd', 'z', 'f', 'n1'].map(x => v(x)) } } };
  assert.deepEqual(packVideos(s, 'focus', found).map(x => x.vid + ' ' + x.from), ['b playlist', 'n2 creator', 'n1 creator', 'n0 creator', 'd found']);
  found.kw.focus.words = 'old words'; assert.equal(packVideos(s, 'focus', found).length, 4);
  assert.equal(searchText(' a b , c,,'), 'a b|c');
});
test('two devices: links added to the same pack on both are kept; a rename and a delete too', () => {
  const doc = x => ({ queue: [], essentials: [], folderIcons: {}, history: {}, usage: {}, ...S(x) }), it = vid => ({ pack: 'focus', vid });
  const b = doc({ packItems: [it('o')] }), ren = b.packs.map(p => p.id === 'focus' ? { ...p, name: 'Deep focus' } : p);
  const m = merge(b, doc({ packItems: [it('p'), it('o')], packs: ren }), doc({ packItems: [it('l'), it('o')], packs: b.packs.filter(p => p.id !== 'cooking') }));
  assert.deepEqual(m.packItems.map(x => x.vid).sort(), ['l', 'o', 'p']); assert.equal(m.packs.length, 5); assert.equal(m.packs.find(p => p.id === 'focus').name, 'Deep focus');
  assert.deepEqual(stamp({}, b, { ...b, packs: ren, packAuto: false }, 5), { 'packs:focus': 5, packAuto: 5 });
});
test('older saved copy gets the starting packs; an emptied list stays empty', () => {
  assert.equal(packState({}).packs.length, 6); assert.equal(packState({ packs: [] }).packs.length, 0); assert.equal(packState({ packs: [] }).packTimes.length, 0);
});
test('tolls: Shorts free and the rest full unless changed; a Short goes by the Shorts toll in any pack', () => {
  assert.equal(tollFor(null, true, 'fitness'), 0); assert.equal(tollFor(null, false, 'fitness'), 1); assert.equal(tollFor({ wdMin: 60 }, false, null), 1);
  const l = { tolls: { shorts: 0.5, 'pack:fitness': 0, other: 'x' } };
  assert.equal(tollFor(l, true, 'fitness'), 0.5); assert.equal(tollFor(l, false, 'fitness'), 0); assert.equal(tollFor(l, false, 'lift'), 1); assert.equal(tollFor(l, false, null), 1);
});
test('what counts as a Short', () => {
  const s = (duration, w, h) => isShortVideo({ contentDetails: { duration }, player: { embedWidth: w, embedHeight: h } });
  assert.ok(s('PT16S', '405', '720')); assert.ok(s('PT3M', '720', '720')); assert.ok(!s('PT3M1S', '405', '720')); assert.ok(!s('PT30S', '1280', '720')); assert.ok(!s('PT1H2S', '405', '720')); assert.ok(!s('P0D', '405', '720')); assert.ok(!isShortVideo({}));
});
