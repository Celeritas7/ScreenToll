// Three-way merge of the saved state: `base` is the last copy both sides agreed on, `mine` is this device, `theirs` is the cloud.
//   in one side only, not in base  -> added there, keep it
//   in base, gone from one side    -> deleted there, stays deleted (also when the other side edited it)
//   changed on one side            -> that side wins
//   same field changed on both     -> the later edit wins, by the times in `mods`
// Counters (minutes, passes, breaks) add up, so two devices watching at once both count.
import { packItemKey } from './packs.js';
const LISTS = { queue: v => v.vid || v.id, essentials: v => v.vid || v.id, favs: v => v.vid || v.id, watched: v => v.vid, fresh: v => v.vid, channels: c => c.url, playlists: p => p.id, freshHidden: x => x,
  packs: p => p.id, packItems: packItemKey, packHidden: x => x, packTimes: t => t.id };
const SCALARS = ['apiKey', 'theme', 'freshOn', 'freshStats', 'limits', 'limitsNext', 'packAuto', 'packPick', 'packSeed'];
const CAPS = { watched: a => a.slice(0, 1000), freshHidden: a => a.slice(-500), packHidden: a => a.slice(-500) };
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
// Same content, whatever the key order (the database reorders keys). Missing and undefined count as the same.
export const same = (a, b) => {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (isObj(a) && isObj(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(k => same(a[k], b[k]));
  return false;
};
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);

function value(b, m, t, mineNewer) {
  if (same(m, t) || same(m, b)) return t;
  if (same(t, b)) return m;
  return mineNewer ? m : t;
}
function item(b, m, t, mineNewer) {
  if (!isObj(m) || !isObj(t)) return t;
  const out = {};
  for (const k of new Set([...Object.keys(t), ...Object.keys(m)])) {
    const v = value(b ? b[k] : undefined, m[k], t[k], mineNewer);
    if (v !== undefined) out[k] = v;
  }
  return out;
}
function list(name, base, mine, theirs, newer, hold) {
  const key = LISTS[name], index = a => new Map((a || []).map(x => [key(x), x]));
  const B = index(base), M = index(mine), T = index(theirs), out = [];
  for (const [k, t] of T) {
    if (M.has(k)) out.push(item(B.get(k), M.get(k), t, newer(name + ':' + k)));
    else if (!B.has(k)) out.push(t);
  }
  // Items only here: put each one after the neighbour it follows on this device (or at the front).
  let prev;
  for (const [k, m] of M) {
    if (!T.has(k) && (!B.has(k) || k === hold)) {
      const at = prev === undefined ? -1 : out.findIndex(x => key(x) === prev);
      out.splice(at + 1, 0, m);
    }
    if (out.some(x => key(x) === k)) prev = k;
  }
  return CAPS[name] ? CAPS[name](out) : out;
}
const count = (b, m, t, k, based) => based ? Math.max(0, (t[k] || 0) + (m[k] || 0) - (b[k] || 0)) : Math.max(t[k] || 0, m[k] || 0);
function log(b, m, t, based) {   // reasons typed before each video: an append-only list
  b = b || []; m = m || []; t = t || [];
  if (!based) return m.length > t.length ? m : t;
  if (same(m, b)) return t;
  if (same(t, b)) return m;
  return m.length > b.length ? [...t, ...m.slice(b.length)] : t;
}
const EMPTY = {};
// Seconds of free video watched today: Shorts, VIP videos, and others whose toll is set to Free. Kept in usage and in each day's history.
export const FREE = ['freeShort', 'freeVip', 'freeRest'];
export const freeOf = (x, all) => Object.fromEntries(FREE.filter(k => all || (x && x[k])).map(k => [k, (x && x[k]) || 0]));
const freeSum = (b, m, t, based) => Object.fromEntries(FREE.map(k => [k, count(b, m, t, k, based)]));
function usage(b, m, t, based) {
  return { ...t, usedSec: count(b, m, t, 'usedSec', based), videosWatched: count(b, m, t, 'videosWatched', based), breaksTaken: count(b, m, t, 'breaksTaken', based), ...freeSum(b, m, t, based),
    extraSec: Math.max(m.extraSec || 0, t.extraSec || 0), extensionUsed: !!(m.extensionUsed || t.extensionUsed),   // one emergency extension a day, not one per device
    intents: log(b.intents, m.intents, t.intents, based),
    breakUntil: based && (m.breakUntil || 0) === (b.breakUntil || 0) ? t.breakUntil || 0 : based && (t.breakUntil || 0) === (b.breakUntil || 0) ? m.breakUntil || 0 : Math.max(m.breakUntil || 0, t.breakUntil || 0) };
}
function history(base, mine, theirs, today) {
  const out = {};
  for (const d of new Set([...Object.keys(theirs || {}), ...Object.keys(mine || {})])) {
    const m = mine && mine[d], t = theirs && theirs[d], b = (base && base[d]) || EMPTY;
    if (d === today || !m || !t) { out[d] = t || m; continue; }   // today's entry is rebuilt from usage
    out[d] = { ...t, min: count(b, m, t, 'min', !!base), vids: count(b, m, t, 'vids', !!base), breaks: count(b, m, t, 'breaks', !!base), intents: log(b.intents, m.intents, t.intents, !!base), ...freeOf(freeSum(b, m, t, !!base)) };
  }
  return out;
}

// All three copies must already be normalised to the same day (snapshot(hydrate(x))). base may be null: then nothing counts as deleted.
// hold: video id playing here, which is not taken away mid-play.
export function merge(base, mine, theirs, { myMods = {}, theirMods = {}, today = '', hold } = {}) {
  const newer = k => (myMods[k] || 0) > (theirMods[k] || 0), b = base || EMPTY, out = { ...theirs };
  for (const n of Object.keys(LISTS)) out[n] = list(n, b[n], mine[n], theirs[n], newer, n === 'queue' || n === 'essentials' ? hold : undefined);
  for (const k of SCALARS) out[k] = value(b[k], mine[k], theirs[k], newer(k));
  const fi = (o, f) => own(o, f) ? o[f] : undefined;
  out.folderIcons = {};
  for (const f of new Set([...Object.keys(theirs.folderIcons || {}), ...Object.keys(mine.folderIcons || {})])) {
    const v = value(fi(b.folderIcons, f), fi(mine.folderIcons, f), fi(theirs.folderIcons, f), newer('folderIcons:' + f));
    if (v !== undefined) out.folderIcons[f] = v;
  }
  out.usage = usage(b.usage || EMPTY, mine.usage || EMPTY, theirs.usage || EMPTY, !!base);
  out.history = history(base && b.history, mine.history, theirs.history, today);
  // A pack deleted on one device while the other put something new in it: keep the pack, or that video could never be found again.
  const gone = new Set(out.packItems.map(i => i.pack).filter(id => !out.packs.some(p => p.id === id)));
  for (const id of gone) { const p = [...(theirs.packs || []), ...(mine.packs || [])].find(q => q.id === id); if (p) out.packs.push(p); }
  // Moved to VIP on one device: not also in the queue.
  const vip = new Set(out.essentials.map(LISTS.essentials));
  out.queue = out.queue.filter(v => !vip.has(LISTS.queue(v)));
  // A channel video one device added by itself, just as the other marked it watched or removed it: leave it out.
  if (base) {
    const ids = (s, n) => new Set((s[n] || []).map(LISTS[n]));
    const wasB = ids(b, 'queue'), inM = ids(mine, 'queue'), inT = ids(theirs, 'queue');
    const doneBy = s => { const w = ids(b, 'watched'), h = ids(b, 'freshHidden'); return new Set([...[...ids(s, 'watched')].filter(x => !w.has(x)), ...[...ids(s, 'freshHidden')].filter(x => !h.has(x))]); };
    const doneM = doneBy(mine), doneT = doneBy(theirs);
    out.queue = out.queue.filter(v => { const k = v.vid; return !v.auto || k === hold || wasB.has(k) || !((!inM.has(k) && doneM.has(k)) || (!inT.has(k) && doneT.has(k))); });
  }
  return out;
}
// What to save: the merged copy, plus anything in the cloud copy that this version doesn't know (a newer version put it there).
export function keepUnknown(raw, next) {
  if (!raw) return next;
  const u = raw.usage && next.usage && raw.usage.date === next.usage.date ? { ...raw.usage, ...next.usage } : next.usage;
  return { ...raw, ...next, usage: u };
}
export function mergeMods(a = {}, b = {}) { const out = { ...a }; for (const k in b) out[k] = Math.max(out[k] || 0, b[k]); return out; }

// Notes when each thing on this device was last edited. Additions need no time; times of things that are gone are dropped.
export function stamp(mods, prev, next, now) {
  const out = { ...mods };
  for (const k of SCALARS) if (!same(prev[k], next[k])) out[k] = now;
  for (const n of Object.keys(LISTS)) {
    if (prev[n] === next[n] || n === 'freshHidden') continue;
    const key = LISTS[n], P = new Map((prev[n] || []).map(x => [key(x), x])), N = new Set();
    for (const x of next[n] || []) { const k = key(x); N.add(k); if (P.has(k) && P.get(k) !== x && !same(P.get(k), x)) out[n + ':' + k] = now; }
    for (const k of P.keys()) if (!N.has(k)) delete out[n + ':' + k];
  }
  const pf = prev.folderIcons || {}, nf = next.folderIcons || {};
  if (pf !== nf) for (const f of Object.keys(nf)) if (pf[f] !== nf[f]) out['folderIcons:' + f] = now;
  return out;
}
