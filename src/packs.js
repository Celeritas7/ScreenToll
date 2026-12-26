// Mood packs: which pack is on now, by hand or by the schedule. Schedule times are always Japan time, whatever the phone's clock is set to.
export const PACK_KEYS = ['packs', 'packItems', 'packHidden', 'packTimes', 'packAuto', 'packPick', 'packSeed'];
export const LIFT = 'lift';                      // the pack behind the "I'm feeling dull" button; keeps this id when renamed
export const LEARN = { id: 'learn', icon: '📚', name: 'Learn and grow', words: '' };   // starts with the creators in his Channels tab, no search words
const HOUR = 36e5, DAY = 24 * HOUR, JST = 9 * HOUR;   // Japan has no summer time
export const DEFAULT_PACKS = [
  { id: 'fitness', icon: '💪', name: 'Fitness', words: 'workout motivation, Reacher workout, Reacher fight scene' },
  { id: 'cooking', icon: '🍳', name: 'Cooking', words: 'easy dinner recipe, home cooking' },
  { id: 'focus', icon: '🎯', name: 'Focus', words: 'Tom Cruise edit song, Mission Impossible music video' },
  { id: 'morning', icon: '🌅', name: 'Morning', words: 'motivational songs, morning motivation music' },
  { id: LIFT, icon: '🎵', name: 'Mood lift', words: 'feel good songs, happy upbeat songs' },
  LEARN
];
export const DEFAULT_TIMES = [
  { id: 't_morning', pack: 'morning', days: [0, 1, 2, 3, 4, 5, 6], from: '06:00', to: '09:00' },
  { id: 't_fitness', pack: 'fitness', days: [1, 2, 3, 4, 5], from: '19:00', to: '20:00' },
  { id: 't_cooking', pack: 'cooking', days: [1, 2, 3, 4, 5], from: '20:00', to: '21:00' }
];
// Pack data out of a saved copy. A copy from before packs existed gets the starting packs; packs he deleted stay deleted.
export const packState = d => ({
  packs: d.packs || DEFAULT_PACKS, packItems: d.packItems || [], packHidden: d.packHidden || [], packTimes: d.packTimes || (d.packs ? [] : DEFAULT_TIMES),
  packAuto: d.packAuto !== false, packPick: d.packPick || null,
  packSeed: d.packSeed || 0   // 1 = the Learn and grow pack has been added once, so deleting it sticks
});
export const packItemKey = x => x.pack + ':' + (x.vid || 'pl_' + x.pid);

const mins = t => { const m = /^(\d\d):(\d\d)$/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : NaN; };
// Every run of the schedule around `now`: { pack, start, end } in real time. An end before the start means the next day.
function runs(packs, times, now, ahead) {
  const has = new Set(packs.map(p => p.id)), day0 = Math.floor((now + JST) / DAY) * DAY, out = [];
  for (const t of times) {
    const a = mins(t.from), b = mins(t.to); if (!has.has(t.pack) || !(a !== b) || isNaN(a) || isNaN(b)) continue;
    for (let i = -1; i <= ahead; i++) {
      const d = day0 + i * DAY; if (!(t.days || []).includes(new Date(d).getUTCDay())) continue;
      out.push({ pack: t.pack, start: d + a * 6e4 - JST, end: d + (b > a ? b : b + 1440) * 6e4 - JST });
    }
  }
  return out;
}
// Where two runs overlap, the one that started last counts.
const at = (rs, now) => { let on = null; for (const r of rs) if (r.start <= now && now < r.end && (!on || r.start >= on.start)) on = r; return on ? on.pack : null; };
function nextChange(rs, now) {
  const cur = at(rs, now);
  for (const e of [...new Set(rs.flatMap(r => [r.start, r.end]))].filter(x => x > now).sort((a, b) => a - b)) if (at(rs, e) !== cur) return e;
  return 0;
}
// { pack: id or null for all videos, until: time or 0, by: 'hand' | 'schedule' | '' }
export function activePack(s, now) {
  const p = s.packPick;
  if (p && (p.pack === null || s.packs.some(x => x.id === p.pack)) && (!s.packAuto || !p.until || now < p.until)) return { pack: p.pack, until: s.packAuto ? p.until || 0 : 0, by: 'hand' };
  if (!s.packAuto) return { pack: null, until: 0, by: '' };
  const rs = runs(s.packs, s.packTimes, now, 8), pack = at(rs, now);
  return { pack, until: pack ? nextChange(rs, now) : 0, by: pack ? 'schedule' : '' };
}
// A choice by hand holds until the schedule next changes, but at least an hour, so it isn't undone minutes later.
export function pickPack(s, id, now) {
  const next = s.packAuto ? nextChange(runs(s.packs, s.packTimes, now, 8), now) : 0;
  return { pack: id, until: next ? Math.max(next, now + HOUR) : 0 };
}
export const jstTime = ms => new Date(ms + JST).toISOString().slice(11, 16);
export const jstDay = ms => new Date(ms + JST).toISOString().slice(0, 10);

// What's new in a pack: its playlists, then its creators' latest uploads (newest first), then what the search words found.
// Each video once. Saved ones live in the Saved tab, and ones he watched or removed stay out.
export function packVideos(s, id, found) {
  const seen = new Set([...s.packItems, ...(s.favs || []), ...(s.watched || [])].map(x => x.vid)), hid = new Set(s.packHidden), out = [];
  const add = (v, from) => { if (seen.has(v.vid) || hid.has(id + ':' + v.vid)) return; seen.add(v.vid); out.push({ id: 'pk_' + v.vid, vid: v.vid, url: v.url, title: v.title, channel: v.channel, thumb: v.thumb, from }); };
  const lists = s.packItems.filter(x => x.pack === id && x.pid), items = p => (found.pl[p.pid] || {}).items || [];
  lists.filter(p => !p.creator).forEach(p => items(p).forEach(v => add(v, 'playlist')));
  lists.filter(p => p.creator).flatMap(items).sort((a, b) => (Date.parse(b.published) || 0) - (Date.parse(a.published) || 0)).forEach(v => add(v, 'creator'));
  const pack = s.packs.find(p => p.id === id), kw = found.kw[id];
  if (pack && kw && kw.words === searchText(pack.words)) kw.items.forEach(v => add(v, 'found'));
  return out;
}
// "a, b" → "a|b": YouTube reads | as "or", so one search covers all the words.
export const searchText = words => String(words || '').split(/[,\n]/).map(w => w.trim()).filter(Boolean).join('|');

// Tolls by category: 1 = minute for minute, 0.5 = half, 0 = free. Kept in the limits, so changes start the next day like the daily minutes.
export const tollOf = (lim, k) => { const v = ((lim && lim.tolls) || {})[k]; return v === 0 || v === 0.5 || v === 1 ? v : k === 'shorts' ? 0 : 1; };
// A Short goes by the Shorts toll wherever it is; other videos by their pack's, or the one for everything else.
export const tollFor = (lim, isShort, packId) => tollOf(lim, isShort ? 'shorts' : packId ? 'pack:' + packId : 'other');
// YouTube has no "this is a Short" mark. A Short is upright or square and at most 3 minutes long.
export function isShortVideo(it) {
  const m = /^PT(?:(\d+)M)?(?:(\d+)S)?$/.exec((it.contentDetails && it.contentDetails.duration) || ''), p = it.player || {};
  const sec = m ? (+m[1] || 0) * 60 + (+m[2] || 0) : 0;
  return sec > 0 && sec <= 180 && +p.embedWidth > 0 && +p.embedHeight >= +p.embedWidth;
}
