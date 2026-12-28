import test from 'node:test';
import assert from 'node:assert/strict';
import { merge, same, stamp , keepUnknown } from '../src/merge.js';
const v = (vid, x = {}) => ({ id: 'i' + vid, vid, title: vid, ...x });
const doc = (x = {}) => ({ queue: [], essentials: [], favs: [], watched: [], fresh: [], channels: [], playlists: [], freshHidden: [], apiKey: '', theme: 'plaza', freshOn: '', freshStats: null, limits: null, limitsNext: null, packs: [], packItems: [], packHidden: [], packTimes: [], packAuto: true, packPick: null, folderIcons: {}, history: {},
  usage: { date: 'd', usedSec: 0, videosWatched: 0, extraSec: 0, extensionUsed: false, breaksTaken: 0, intents: [], breakUntil: 0, freeShort: 0, freeVip: 0, freeRest: 0 }, ...x });
const use = u => ({ ...doc().usage, ...u });
const vids = a => a.map(x => x.vid);

test('additions from both sides are kept', () => {
  const m = merge(doc({ queue: [v('a')] }), doc({ queue: [v('p'), v('a')] }), doc({ queue: [v('l'), v('a')] }));
  assert.deepEqual(vids(m.queue).sort(), ['a', 'l', 'p']); assert.equal(m.queue.at(-1).vid, 'a');
});
test('deletions from both sides are kept, for every list', () => {
  for (const n of ['queue', 'favs', 'watched', 'fresh', 'essentials']) {
    const m = merge(doc({ [n]: [v('a'), v('b'), v('c')] }), doc({ [n]: [v('b'), v('c')] }), doc({ [n]: [v('a'), v('b')] }));
    assert.deepEqual(vids(m[n]), ['b'], n);
  }
  const ch = u => ({ url: u, name: u }), m = merge(doc({ channels: [ch('a'), ch('b')] }), doc({ channels: [ch('b'), ch('c')] }), doc({ channels: [ch('a')] }));
  assert.deepEqual(m.channels.map(c => c.url), ['c']);
});
test('no common copy: nothing counts as deleted', () => assert.deepEqual(vids(merge(null, doc({ favs: [v('a')] }), doc({ favs: [v('b')] })).favs).sort(), ['a', 'b']));
test('edits: different fields both survive, same field goes to the later edit', () => {
  const b = doc({ channels: [{ url: 'u', name: 'N' }] }), mine = doc({ channels: [{ url: 'u', name: 'N', folder: 'Mine' }] });
  assert.deepEqual(merge(b, mine, doc({ channels: [{ url: 'u', name: 'N', cid: 'X' }] })).channels, [{ url: 'u', name: 'N', cid: 'X', folder: 'Mine' }]);
  const t = doc({ channels: [{ url: 'u', name: 'N', folder: 'Theirs' }] }), at = (a, z) => merge(b, mine, t, { myMods: { 'channels:u': a }, theirMods: { 'channels:u': z } }).channels[0].folder;
  assert.equal(at(2, 1), 'Mine'); assert.equal(at(1, 2), 'Theirs');
});
test('minutes and passes watched on two devices add up; one extension only', () => {
  const m = merge(doc({ usage: use({ usedSec: 100, videosWatched: 1 }) }), doc({ usage: use({ usedSec: 160, videosWatched: 2, extraSec: 300, extensionUsed: true }) }), doc({ usage: use({ usedSec: 130, videosWatched: 1, extraSec: 300, extensionUsed: true }) }));
  assert.equal(m.usage.usedSec, 190); assert.equal(m.usage.videosWatched, 2); assert.equal(m.usage.extraSec, 300);
});
test('a break ended here is not restarted by the older cloud copy', () => assert.equal(merge(doc({ usage: use({ breakUntil: 9 }) }), doc(), doc({ usage: use({ breakUntil: 9 }) })).usage.breakUntil, 0));
test('settings and folder icons: only the changed side counts', () => {
  const m = merge(doc({ folderIcons: { A: '1' } }), doc({ theme: 'warm', folderIcons: { A: '1', B: '2' } }), doc({ folderIcons: { A: '9' } }));
  assert.equal(m.theme, 'warm'); assert.deepEqual(m.folderIcons, { A: '9', B: '2' });
});
test('auto-added video is dropped when the other device just marked it watched, but not an older one', () => {
  const m = merge(doc(), doc({ queue: [v('n', { auto: true })] }), doc({ watched: [v('n')] })); assert.deepEqual(m.queue, []);
  const old = doc({ queue: [v('o', { auto: true })], freshHidden: ['o'] }); assert.equal(merge(old, old, old).queue.length, 1);
});
test('moved to VIP on one device is not left in the queue; a playing video is not taken away', () => {
  const b = doc({ queue: [v('a')] }), m = merge(b, doc({ queue: [v('a', { downloaded: true })] }), doc({ essentials: [v('a')] })); assert.deepEqual([vids(m.queue), vids(m.essentials)], [[], ['a']]);
  assert.deepEqual(vids(merge(b, b, doc(), { hold: 'a' }).queue), ['a']);
});
test('past days add up and are not lost', () => {
  const h = min => ({ x: { min, vids: 0, breaks: 0, intents: [] } });
  assert.equal(merge(doc({ history: h(10) }), doc({ history: h(15) }), doc({ history: h(12) })).history.x.min, 17);
});
test('merging again changes nothing; key order is ignored', () => {
  const a = doc({ queue: [v('a'), v('b')], usage: use({ usedSec: 5 }) }); assert.ok(same(merge(a, a, a), a)); assert.ok(same({ a: 1, b: 2 }, { b: 2, a: 1 }));
});
test('edit times are noted for edits only', () => {
  const m = stamp({ 'queue:z': 1 }, doc({ queue: [v('a'), v('z')] }), doc({ queue: [v('n'), v('a', { downloaded: true })], theme: 'warm' }), 7);
  assert.deepEqual(m, { 'queue:a': 7, theme: 7 });
});
test('the design bundle does not carry its own config (it would replace public/assets/config.js)', async () => {
  const { readFile } = await import('node:fs/promises');
  assert.doesNotMatch(await readFile(new URL('../src/ds-bundle.js', import.meta.url), 'utf8'), /window\.SCREENTOLL_CONFIG/);
});
test('free video time adds up across devices, today and on past days', () => {
  const b = doc({ usage: use({ freeShort: 10, freeVip: 5 }), history: { p: { min: 1, vids: 1, breaks: 0, intents: [], freeShort: 60 } } });
  const m = merge(b, doc({ usage: use({ freeShort: 30, freeVip: 5 }), history: { p: { ...b.history.p, freeShort: 90 } } }), doc({ usage: use({ freeShort: 25, freeVip: 5, freeRest: 7 }), history: { p: { ...b.history.p, freeShort: 70 } } }), { today: 'd' });
  assert.equal(m.usage.freeShort, 45); assert.equal(m.usage.freeVip, 5); assert.equal(m.usage.freeRest, 7); assert.equal(m.history.p.freeShort, 100); assert.ok(!('freeVip' in m.history.p));
});
test('a pack deleted here while the other device saved into it comes back with only the new video', () => {
  const P = { id: 'fit', name: 'Fit' }, it = vid => ({ pack: 'fit', vid }), b = doc({ packs: [P], packItems: [it('old')] });
  const gone = doc(), added = doc({ packs: [P], packItems: [it('new'), it('old')] });
  for (const m of [merge(b, gone, added), merge(b, added, gone)]) { assert.deepEqual(m.packs, [P]); assert.deepEqual(m.packItems, [it('new')]); }
  assert.equal(merge(b, gone, b).packs.length, 0);
});
test('data from a newer version is kept when saving', () => {
  const next = doc({ usage: use({ usedSec: 5 }) }), raw = { ...doc(), later: [1], usage: { ...use(), extra: 3 } }, k = keepUnknown(raw, next);
  assert.deepEqual(k.later, [1]); assert.equal(k.usage.extra, 3); assert.equal(k.usage.usedSec, 5);
  assert.equal(keepUnknown({ ...raw, usage: { ...raw.usage, date: 'x' } }, next).usage.extra, undefined); assert.equal(keepUnknown(null, next), next);
});
