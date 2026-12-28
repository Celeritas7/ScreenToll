import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { createClient } from '@supabase/supabase-js';
import './globals.js';
import './ds-bundle.js';
import { merge, mergeMods, stamp, same, keepUnknown, FREE, freeOf } from './merge.js';
import { PACK_KEYS, LIFT, LEARN, packState, packItemKey, activePack, pickPack, packVideos, searchText, jstTime, jstDay, tollOf, tollFor, isShortVideo } from './packs.js';
const { Button, Chip, TextField, TextArea, TabBar, BottomSheet, ThumbPlaceholder, VideoCard, ChannelRow, StatCard, BudgetPill, InfoBanner, CircularTimer, WeekChart } = window.ScreenTollDesignSystem_002990;
const BUDGET_MIN = 60, BREAK_MIN = 5, LS = 'screenToll_v2';
// A video open for less than this didn't really get watched (often the player failed to load), so what he came for isn't kept.
const MIN_WATCH_SEC = 60;
// Watched this much of a video = saw it in full. A little slack for credits and gaps in what the player reports.
const FULL_SHARE = 0.9;
// Daily toll: minutes only, any number of videos. Weekends get more. Edits in Settings start the next day, so the limit can't be raised to dodge today's lock.
const LIMITS = { wdMin: BUDGET_MIN, weMin: 90 };
const isWeekendKey = k => { const d = new Date(k + 'T12:00:00'); return d.getDay() === 0 || d.getDay() === 6; };
const limitsFor = (lim, k) => { const l = { ...LIMITS, ...(lim || {}) }; return isWeekendKey(k) ? { min: l.weMin } : { min: l.wdMin }; };
const T = { body: 'var(--font-body)', strong: 'var(--text-strong)', muted: 'var(--text-muted)' };
const THEMES = {
  plaza: { label: 'Highway Plaza', sign: 'plaza', gate: 'arm', lock: 'led', stripes: false, pay: 'Pay toll', payStart: 'Pay toll · Start', vipWatch: 'Watch free' },
  ticket: { label: 'Paper Ticket', sign: 'booth', gate: 'stamp', lock: 'paper', stripes: false, pay: 'Pay & enter', payStart: 'Pay & enter', vipWatch: 'Watch free' },
  booth: { label: 'Booth Accents', sign: 'plain', gate: 'arm', lock: 'stripes', stripes: true, pay: 'Pay toll', payStart: 'Pay toll · Start', vipWatch: 'Watch free' },
  warm: { label: 'Classic Warm', sign: 'plain', gate: 'none', lock: 'plain', stripes: false, pay: 'Watch', payStart: 'Start watching', vipWatch: 'Watch' }
};
const STRIPE = 'repeating-linear-gradient(-45deg,#F0B429 0 14px,#22201B 14px 28px)';
const EMOJIS = ['📁', '🍳', '📚', '🧠', '💪', '🎵', '🎬', '🎮', '✈️', '💰'];
// Days follow the phone's own clock, so the budget resets at local midnight (not 9 AM in Tokyo).
const localKey = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
let todayKey = localKey(new Date());
const vidFrom = u => { const m = String(u).match(/(?:youtu\.be\/|[?&]v=|shorts\/|embed\/|live\/)([\w-]{11})/); return m ? m[1] : null; };
const SHORT_LINK = /youtube\.com\/shorts\//;
const listFrom = u => { const m = String(u).match(/[?&]list=([\w-]+)/); return m ? m[1] : null; };
// ── YouTube Data API helpers. Quota is kept small: playlists cost 1 unit per 50 videos,
// each channel check costs 1 unit (plus 1 once to look up its channel ID, which is cached).
const YT = 'https://www.googleapis.com/youtube/v3/';
const PL_MAX_PAGES = 20;            // up to 1,000 videos per playlist
const FRESH_DAYS = 30, FRESH_PER_CH = 10, FRESH_MAX = 60, HIDDEN_MAX = 500, WATCHED_MAX = 1000;
const CREATOR_VIDS = 20;            // latest uploads read from each creator in a pack
const AUTO_MAX = 5;                 // new channel videos waiting in the queue at once
const QUOTA = ['quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded', 'userRateLimitExceeded'];
const isQuota = e => !!(e && QUOTA.includes(e.reason));
const ytMsg = (why, msg) => QUOTA.includes(why) ? "YouTube's daily limit for this key is used up. It resets at midnight Pacific time (late afternoon in Japan)."
  : why === 'keyInvalid' || /API key not valid/i.test(msg || '') ? "YouTube turned down the app's access key. Check YOUTUBE_API_KEY in config.js."
  : why === 'ipRefererBlocked' || why === 'refererNotAllowedMapError' || /referer|referrer/i.test(msg || '') ? "YouTube's access key doesn't allow this website yet. Add the site to the key's website list in Google Cloud."
  : why === 'playlistNotFound' ? "YouTube can't find this playlist. It may be private or deleted."
  : why === 'accessNotConfigured' ? "YouTube access isn't turned on for this key in Google Cloud (YouTube Data API v3)."
  : (msg || 'YouTube error');
async function ytGet(path, key) {
  let r;
  try { r = await fetch(YT + path + '&key=' + encodeURIComponent(key)); } catch (e) { throw new Error("Couldn't reach YouTube. Check your connection."); }
  let j; try { j = await r.json(); } catch (e) { throw new Error('YouTube sent an unreadable reply (' + r.status + ').'); }
  if (j.error) {
    const why = (j.error.errors && j.error.errors[0] && j.error.errors[0].reason) || '';
    throw Object.assign(new Error(ytMsg(why, j.error.message)), { reason: why });
  }
  return j;
}
const gone = t => ['Private video', 'Deleted video'].includes(t);
async function fetchPlaylist(pid, key) {
  const meta = await ytGet('playlists?part=snippet&id=' + encodeURIComponent(pid), key);
  let items = [], page = '', pages = 0;
  const seen = new Set();
  do {
    const j = await ytGet('playlistItems?part=snippet&maxResults=50&playlistId=' + encodeURIComponent(pid) + (page ? '&pageToken=' + encodeURIComponent(page) : ''), key);
    (j.items || []).forEach(it => {
      const sn = it.snippet; const v = sn && sn.resourceId && sn.resourceId.videoId;
      if (!v || gone(sn.title) || seen.has(v)) return; seen.add(v);
      items.push({ id: 'pl_' + pid + '_' + v, vid: v, url: 'https://www.youtube.com/watch?v=' + v, title: sn.title, channel: sn.videoOwnerChannelTitle || 'YouTube', thumb: 'https://i.ytimg.com/vi/' + v + '/hqdefault.jpg' });
    });
    page = j.nextPageToken || ''; pages++;
  } while (page && pages < PL_MAX_PAGES);
  if (!items.length && !(meta.items && meta.items.length)) throw Object.assign(new Error(ytMsg('playlistNotFound')), { reason: 'playlistNotFound' });
  const m = (meta.items && meta.items[0] && meta.items[0].snippet) || {};
  return { title: m.title || '', channel: m.channelTitle || '', items, more: !!page };
}
// What a saved channel link tells us about the channel. Search links (/results, /c/…) can't be looked up cheaply.
const chRef = c => {
  const u = String(c.url || ''), n = String(c.name || '');
  let m = u.match(/\/channel\/(UC[\w-]{22})/); if (m) return { id: m[1] };
  m = u.match(/youtube\.com\/@([^/?#&]+)/) || n.match(/^@([^\s/?#&]+)$/); if (m) { let h = m[1]; try { h = decodeURIComponent(h); } catch (e) {} return { handle: h }; }
  m = u.match(/youtube\.com\/user\/([^/?#&]+)/); if (m) return { user: m[1] };
  const v = vidFrom(u); if (v) return { vid: v };
  return null;
};
async function channelId(c, key) {
  if (c.cid) return c.cid;
  const r = chRef(c);
  if (!r) throw Object.assign(new Error("Can't find this channel from its link. Open the channel's own page on YouTube and paste that link (it looks like youtube.com/@name)."), { reason: 'noRef' });
  if (r.id) return r.id;
  if (r.vid) {
    const j = await ytGet('videos?part=snippet&id=' + r.vid, key);
    const id = j.items && j.items[0] && j.items[0].snippet && j.items[0].snippet.channelId;
    if (!id) throw new Error("YouTube can't find this channel."); return id;
  }
  const j = await ytGet('channels?part=id&' + (r.handle ? 'forHandle=' + encodeURIComponent('@' + r.handle) : 'forUsername=' + encodeURIComponent(r.user)), key);
  const id = j.items && j.items[0] && j.items[0].id;
  if (!id) throw new Error("YouTube can't find this channel."); return id;
}
async function channelUploads(cid, key, n) {
  const j = await ytGet('playlistItems?part=snippet,contentDetails&maxResults=' + (n || FRESH_PER_CH) + '&playlistId=UU' + cid.slice(2), key);
  return (j.items || []).filter(it => it.snippet && it.snippet.resourceId && it.snippet.resourceId.videoId && !gone(it.snippet.title)).map(it => {
    const sn = it.snippet, v = sn.resourceId.videoId;
    return { vid: v, url: 'https://www.youtube.com/watch?v=' + v, title: sn.title, channel: sn.videoOwnerChannelTitle || sn.channelTitle || 'YouTube', thumb: 'https://i.ytimg.com/vi/' + v + '/hqdefault.jpg', published: (it.contentDetails && it.contentDetails.videoPublishedAt) || sn.publishedAt || '' };
  });
}
// Search costs 100 of the key's 10,000 daily units, so each pack is searched once a day on a device and the result is kept there.
async function searchVideos(q, key) {
  const j = await ytGet('search?part=snippet&type=video&videoEmbeddable=true&maxResults=50&q=' + encodeURIComponent(q), key);
  const plain = s => new DOMParser().parseFromString(String(s || ''), 'text/html').documentElement.textContent;   // titles arrive with &amp; and the like
  return (j.items || []).filter(it => it.id && it.id.videoId && it.snippet && (it.snippet.liveBroadcastContent || 'none') === 'none').map(it => {
    const v = it.id.videoId; return { vid: v, url: 'https://www.youtube.com/watch?v=' + v, title: plain(it.snippet.title), channel: plain(it.snippet.channelTitle), thumb: 'https://i.ytimg.com/vi/' + v + '/hqdefault.jpg' };
  });
}
// Which of these videos are Shorts: { vid: 1 or 0 }. Costs 1 unit per 50 videos.
async function findShorts(vids, key) {
  const j = await ytGet('videos?part=contentDetails,player&maxHeight=720&maxResults=50&id=' + vids.join(','), key), out = Object.fromEntries(vids.map(v => [v, 0]));
  (j.items || []).forEach(it => { if (isShortVideo(it)) out[it.id] = 1; });
  return out;
}
const SHORTS = 'screenToll_shorts', SHORTS_MAX = 4000;   // device only: videos already looked up
const FOUND = 'screenToll_packs';   // device only: today's search results and playlist contents for the packs
const loadFound = () => { let f; try { f = JSON.parse(localStorage.getItem(FOUND)); } catch (e) {} return { kw: (f && f.kw) || {}, pl: (f && f.pl) || {} }; };
// Runs fn over items with at most n requests in flight.
async function pool(items, n, fn) {
  let i = 0, stop = false;
  const worker = async () => { while (!stop && i < items.length) { const k = i++; if (await fn(items[k], k) === false) stop = true; } };
  await Promise.all([...Array(Math.min(n, items.length))].map(worker));
}
// Videos he has marked as watched (or finished with "I'm done"). Newest first, so the channel check never offers them again.
const addWatched = (list, v) => v && v.vid ? [{ vid: v.vid, url: v.url, title: v.title, channel: v.channel, thumb: v.thumb, on: todayKey }, ...(list || []).filter(w => w.vid !== v.vid)].slice(0, WATCHED_MAX) : (list || []);
const ago = iso => { const t = Date.parse(iso); if (!t) return ''; const d = Math.floor((Date.now() - t) / 864e5); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d + ' days ago'; };
function loadStore(uid) {
  try {
    let d = JSON.parse(localStorage.getItem(LS)) || {};
    if (uid && d.uid && d.uid !== uid) d = {};   // another account's copy on this device
    const u = (d.usage && d.usage.date === todayKey) ? d.usage : { date: todayKey, usedSec: 0, videosWatched: 0, extraSec: 0, extensionUsed: false, breaksTaken: 0, intents: [] };
    return { queue: d.queue || [], essentials: d.essentials || [], channels: d.channels || [], playlists: d.playlists || [], folderIcons: d.folderIcons || {}, history: d.history || {}, apiKey: CFG.YOUTUBE_API_KEY || d.apiKey || '', theme: THEMES[d.theme] ? d.theme : 'plaza', fresh: d.fresh || [], freshOn: d.freshOn || '', freshHidden: d.freshHidden || [], favs: d.favs || [], watched: d.watched || [], freshStats: d.freshStats || null, limits: d.limits || null, limitsNext: d.limitsNext || null, ...packState(d), ...u, ...freeOf(u, true), intents: u.intents || [] };
  } catch (e) { return { queue: [], essentials: [], channels: [], playlists: [], folderIcons: {}, history: {}, apiKey: CFG.YOUTUBE_API_KEY || '', theme: 'plaza', fresh: [], freshOn: '', freshHidden: [], favs: [], watched: [], freshStats: null, limits: null, limitsNext: null, ...packState({}), ...freeOf(null, true), usedSec: 0, videosWatched: 0, extraSec: 0, extensionUsed: false, breaksTaken: 0, intents: [] }; }
}
const snapshot = st => ({
  queue: st.queue, essentials: st.essentials, channels: st.channels, playlists: st.playlists, folderIcons: st.folderIcons, apiKey: st.apiKey, theme: st.theme,
  fresh: st.fresh, freshOn: st.freshOn, freshHidden: st.freshHidden, favs: st.favs, watched: st.watched, freshStats: st.freshStats, limits: st.limits, limitsNext: st.limitsNext,
  ...Object.fromEntries(PACK_KEYS.map(k => [k, st[k]])),
  usage: { date: todayKey, usedSec: st.usedSec, videosWatched: st.videosWatched, extraSec: st.extraSec, extensionUsed: st.extensionUsed, breaksTaken: st.breaksTaken, intents: st.intents, breakUntil: st.breakUntil || 0, ...freeOf(st, true) },
  history: { ...st.history, [todayKey]: { min: Math.round(st.usedSec / 60), vids: st.videosWatched, breaks: st.breaksTaken, intents: st.intents, ...freeOf(st) } }
});
const hydrate = d => {
  const u = (d.usage && d.usage.date === todayKey) ? d.usage : { usedSec: 0, videosWatched: 0, extraSec: 0, extensionUsed: false, breaksTaken: 0, intents: [] };
  return { queue: d.queue || [], essentials: d.essentials || [], channels: d.channels || [], playlists: d.playlists || [], folderIcons: d.folderIcons || {}, history: d.history || {}, apiKey: CFG.YOUTUBE_API_KEY || d.apiKey || '', theme: THEMES[d.theme] ? d.theme : 'plaza', fresh: d.fresh || [], freshOn: d.freshOn || '', freshHidden: d.freshHidden || [], favs: d.favs || [], watched: d.watched || [], freshStats: d.freshStats || null, limits: d.limits || null, limitsNext: d.limitsNext || null, ...packState(d), ...freeOf(u, true), usedSec: u.usedSec || 0, videosWatched: u.videosWatched || 0, extraSec: u.extraSec || 0, extensionUsed: !!u.extensionUsed, breaksTaken: u.breaksTaken || 0, intents: u.intents || [], breakUntil: u.breakUntil || 0 };
};
const CFG = window.SCREENTOLL_CONFIG || {};
const ROLES_TABLE = CFG.ROLES_TABLE || 'authentication_mode_user_roles';
const STATE_TABLE = CFG.STATE_TABLE || 'screen_toll_state';
const cfgReady = !!(CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY);
const redirectHere = () => location.href.split('#')[0].split('?')[0];
function Shell({ children, theme }) {
  return <div data-theme={theme} className="st-frame" style={{ background: 'var(--surface-app)', display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative', fontFamily: T.body }}>{children}</div>;
}
function PlazaSign({ line1, line2 }) {
  return <div style={{ background: '#1E6B4F', border: '2px solid #F5F1E8', borderRadius: 10, padding: '9px 14px', color: '#fff', alignSelf: 'flex-start' }}>
    <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.12em', whiteSpace: 'nowrap' }}>{line1}</div>
    <div style={{ fontSize: 19, fontWeight: 800, whiteSpace: 'nowrap' }}>{line2}</div>
  </div>;
}
function LedBadge({ label, value, blink }) {
  return <div style={{ background: '#000', border: '1px solid #2E2A22', borderRadius: 10, padding: '8px 10px', textAlign: 'right', flexShrink: 0, lineHeight: 1.5 }}>
    <div style={{ fontFamily: 'monospace', fontSize: 10, fontWeight: 700, color: '#A39C8A', letterSpacing: '0.1em', whiteSpace: 'nowrap' }}>{label}</div>
    <div style={{ fontFamily: 'monospace', fontSize: 13, fontWeight: 800, color: '#F0B429', textShadow: '0 0 8px rgba(240,180,41,.6)', animation: blink ? 'blinkLed 1.6s infinite' : 'none', whiteSpace: 'nowrap' }}>{value}</div>
  </div>;
}
const GoogleMark = () => <svg width="17" height="17" viewBox="0 0 48 48" style={{ flexShrink: 0 }} aria-hidden="true">
  <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.6 30.2 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.8 6.1C12.3 13.2 17.7 9.5 24 9.5z"></path>
  <path fill="#4285F4" d="M46.1 24.6c0-1.6-.1-3.1-.4-4.6H24v9.1h12.4c-.5 2.9-2.2 5.4-4.7 7l7.6 5.9c4.4-4.1 6.8-10.1 6.8-17.4z"></path>
  <path fill="#FBBC05" d="M10.4 28.7c-.5-1.5-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6.1C.9 16.4 0 20.1 0 24s.9 7.6 2.6 10.8l7.8-6.1z"></path>
  <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.9l-7.6-5.9c-2.1 1.4-4.8 2.3-8.3 2.3-6.3 0-11.7-3.7-13.6-9.8l-7.8 6.1C6.5 42.6 14.6 48 24 48z"></path>
</svg>;
function NotConfigured({ theme }) {
  return <Shell theme={theme}><div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 14, padding: '28px 24px' }} data-screen-label="Not configured">
    <PlazaSign line1="SCREEN TOLL PLAZA" line2="Booth offline ⟶" />
    <div style={{ fontSize: 13, fontWeight: 600, color: T.muted, lineHeight: 1.6 }}>This copy has no cloud keys. Open <b style={{ color: T.strong }}>config.js</b> next to this page — in GitHub, edit the file and commit — and fill in:</div>
    <pre style={{ margin: 0, background: 'var(--surface-card)', border: '1px solid var(--border-soft)', borderRadius: 14, padding: 14, fontSize: 11, lineHeight: 1.7, color: T.strong, overflowX: 'auto' }}>{'SUPABASE_URL: "https://xxxx.supabase.co",\nSUPABASE_ANON_KEY: "eyJ…",\nYOUTUBE_API_KEY: "AIza…"'}</pre>
    <InfoBanner dot={false}>Both keys are public-safe: row-level security and the operator list decide who gets in, not secrecy.</InfoBanner>
  </div></Shell>;
}
function DeniedScreen({ email, error, onSignOut, theme }) {
  return <Shell theme={theme}><div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 16, padding: '28px 24px' }} data-screen-label="Access denied">
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
      <PlazaSign line1="SCREEN TOLL PLAZA" line2={error ? 'List unreadable ⟶' : 'Turn around ⟶'} />
      <LedBadge label="LANE STATUS" value={error ? 'ERROR' : 'DENIED'} blink={true} />
    </div>
    {error ? <React.Fragment>
      <div style={{ fontSize: 13, fontWeight: 600, color: T.muted, lineHeight: 1.6 }}>Signed in as <b style={{ color: T.strong }}>{email}</b>, but the <b style={{ color: T.strong }}>{ROLES_TABLE}</b> table could not be read — usually the missing row-level-security policy in SETUP.md step 3, not a missing operator row.</div>
      <div style={{ fontSize: 11, fontWeight: 700, color: '#E06B4F', lineHeight: 1.5, wordBreak: 'break-word', fontFamily: 'monospace' }}>{error}</div>
    </React.Fragment> : <div style={{ fontSize: 13, fontWeight: 600, color: T.muted, lineHeight: 1.6, wordBreak: 'break-all' }}><b style={{ color: T.strong }}>{email}</b> is not on the operator list. Add the address to the <b style={{ color: T.strong }}>{ROLES_TABLE}</b> table in Supabase, then sign in again.</div>}
    <Button variant="secondary" shape="rounded" size="lg" onClick={onSignOut}>Sign out</Button>
  </div></Shell>;
}
function LoginScreen({ sb, theme }) {
  const [pwMode, setPwMode] = React.useState(false);
  const [signUp, setSignUp] = React.useState(false);
  const [email, setEmail] = React.useState('');
  const [pw, setPw] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState('');
  const [err, setErr] = React.useState('');
  const google = async () => {
    setBusy(true); setErr(''); setMsg('');
    const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: redirectHere() } });
    if (error) { setErr(error.message); setBusy(false); }
  };
  const go = async () => {
    if (!email.trim() || pw.length < 6) { setErr('Email plus a password of at least 6 characters.'); return; }
    setBusy(true); setErr(''); setMsg('');
    const { data, error } = await (signUp ? sb.auth.signUp({ email: email.trim(), password: pw }) : sb.auth.signInWithPassword({ email: email.trim(), password: pw }));
    setBusy(false);
    if (error) { setErr(error.message); return; }
    if (signUp && data && !data.session) setMsg('Check your inbox and confirm the address, then sign in.');
  };
  return <Shell theme={theme}><div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 16, padding: '28px 24px' }} data-screen-label="Sign in">
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
      <PlazaSign line1="SCREEN TOLL PLAZA" line2="Checkpoint ⟶" />
      <LedBadge label="LANE STATUS" value="CLOSED" blink={true} />
    </div>
    <div style={{ fontSize: 13, fontWeight: 600, color: T.muted, lineHeight: 1.6 }}>Operators only. Sign in and your queue, VIP Lane and history follow you to any device.</div>
    <button type="button" disabled={busy} onClick={google} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 48, background: '#fff', color: '#1F1F1F', borderRadius: 'var(--r-field)', padding: '13px 18px', fontSize: 15, fontWeight: 800, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1, userSelect: 'none', boxShadow: 'var(--shadow-rest)' }}>
      <GoogleMark />Continue with Google
    </button>
    {pwMode && <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{ flex: 1, height: 1, background: 'var(--border-soft)' }}></div>
        <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.1em', color: 'var(--text-faint)' }}>OR</div>
        <div style={{ flex: 1, height: 1, background: 'var(--border-soft)' }}></div>
      </div>
      <TextField type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@email.com" />
      <TextField type="password" autoComplete={signUp ? 'new-password' : 'current-password'} value={pw} onChange={e => setPw(e.target.value)} onKeyDown={e => e.key === 'Enter' && go()} placeholder="Password" />
      <Button variant="go" shape="rounded" size="lg" disabled={busy} onClick={go}>{busy ? 'Checking…' : signUp ? 'Create my lane' : 'Lift the gate'}</Button>
      <button type="button" onClick={() => { setSignUp(!signUp); setErr(''); setMsg(''); }} style={{ alignSelf: 'flex-start', minHeight: 44, fontSize: 13, fontWeight: 800, color: 'var(--accent-text)' }}>{signUp ? 'I already have a password' : 'Set up a password account'}</button>
    </div>}
    {err && <div style={{ fontSize: 12, fontWeight: 700, color: '#E06B4F', lineHeight: 1.5 }}>{err}</div>}
    {msg && <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--calm-text)', lineHeight: 1.5 }}>{msg}</div>}
    {!pwMode && <button type="button" onClick={() => setPwMode(true)} style={{ alignSelf: 'flex-start', minHeight: 44, fontSize: 13, fontWeight: 700, color: T.muted, whiteSpace: 'nowrap' }}>Use email and password instead</button>}
  </div></Shell>;
}
function App({ sb, session, access, onSignOut }) {
  const [st, setSt] = React.useState(() => ({
    tab: 'today', ...(() => { const d = loadStore(session.user.id); return { ...d, screen: d.breakUntil > Date.now() ? 'break' : 'home', breakLeft: Math.max(0, Math.ceil(((d.breakUntil || 0) - Date.now()) / 1000)) }; })(),
    videoInput: '', adding: false, addErr: '', channelInput: '', keyInput: '',
    intentOpen: false, pendingId: null, intentChip: null, intentText: '',
    essOpen: false, essPendingId: null, essReason: '',
    folderOpen: false, folderTarget: null, folderInput: '', openFolder: null, folderEmoji: '📁', openPlaylist: null, iconOpen: false, iconTarget: null, plOpen: false, plTarget: null, plInput: '',
    curId: null, curIntent: '', sessionSec: 0, extReason: '', undo: null, notice: '',
    day: todayKey, plBusy: {}, checking: false, freshErrs: [], freshAll: false, autoAdded: 0,
    favOpen: false, favTarget: null, favCatInput: '', favFilter: 'All', favInput: '', favAdding: false, favMsg: '', favErr: '',
    pendingItem: null, curItem: null, curRate: 1, curShort: false, packOpen: null, packLink: '', packAdding: false, packErr: '', packMsg: '', packWords: '', packShown: 10
  }));
  const TH = THEMES[st.theme] || THEMES.plaza;
  const lim = limitsFor(st.limits, st.day);
  const budgetSec = lim.min * 60 + st.extraSec;
  // ── Cloud sync. Every save reads the cloud copy, merges it with this device (see merge.js) and writes only if nobody else
  // wrote in between; otherwise it reads and merges again. `base` is the last copy both sides agreed on. `sent` is a save whose
  // answer we never got (app closed, network gone): if its id is in the cloud copy it did arrive, so it isn't counted twice.
  const [sync, setSync] = React.useState('loading');
  const stRef = React.useRef(st); stRef.current = st;
  const C = React.useRef(null);
  if (!C.current) {
    let d = {}; try { d = JSON.parse(localStorage.getItem(LS)) || {}; } catch (e) {}
    if (d.uid && d.uid !== session.user.id) d = {};
    C.current = { base: d.base && typeof d.base === 'object' ? d.base : null, sent: d.sent || null, mods: d.mods || {}, dirty: !!d.dirty, ready: false, dead: false, prev: null, taking: false, timer: null, since: 0, line: Promise.resolve() };
  }
  const saveLocal = () => {
    const c = C.current, doc = { ...snapshot(stRef.current), mods: c.mods, dirty: c.dirty, uid: session.user.id };
    try { localStorage.setItem(LS, JSON.stringify({ ...doc, base: c.base, sent: c.sent })); }
    catch (e) { try { localStorage.setItem(LS, JSON.stringify(doc)); } catch (e2) {} }   // storage full: keep the data, drop the comparison copies
  };
  const tidy = d => snapshot(hydrate(d));   // same shape and same day on both sides, so copies compare cleanly
  const playingVid = s => { const v = ['watch', 'gate'].includes(s.screen) && [...s.queue, ...s.essentials].find(q => q.id === s.curId); return v ? v.vid || v.id : undefined; };
  // Puts a merged copy on screen, keeping anything changed here since `from` was read. Unchanged parts keep their identity.
  const take = (from, next, mods) => {
    const c = C.current;
    c.taking = true;
    try { flushSync(() => setSt(s => {
      const now = snapshot(s), m = same(from, now) ? next : merge(tidy(from), now, next, { myMods: c.mods, theirMods: mods, today: todayKey, hold: playingVid(s) });
      const h = hydrate(m), out = { ...s };
      Object.keys(h).forEach(k => { if (!same(s[k], h[k])) out[k] = h[k]; });
      // Both devices added the same video: it may now carry the other one's id.
      const idOf = id => { if (id == null) return id; const old = [...s.queue, ...s.essentials].find(q => q.id === id); const nw = old && [...out.queue, ...out.essentials].find(q => q.vid === old.vid); return nw ? nw.id : id; };
      out.curId = idOf(s.curId); out.pendingId = idOf(s.pendingId); out.essPendingId = idOf(s.essPendingId);
      if (out.breakUntil > Date.now() && s.screen === 'home') { out.screen = 'break'; out.breakLeft = Math.ceil((out.breakUntil - Date.now()) / 1000); }
      return out;
    })); } finally { c.taking = false; }
    c.prev = snapshot(stRef.current); c.mods = mergeMods(mods, c.mods); c.base = next;
    c.dirty = !same(tidy(c.prev), tidy(next));
  };
  const hasData = d => ['queue', 'essentials', 'channels', 'playlists', 'favs', 'packItems'].some(k => d[k].length);
  const table = () => sb.from(STATE_TABLE);
  // New day while the app is open: file yesterday in history and start a fresh budget. Also done right before each sync: a device still on
  // yesterday would read the other one's fresh day as yesterday's total and save zeros over it.
  const rollDay = (run = f => f()) => {
    const k = localKey(new Date());
    if (k === todayKey) return;
    const old = todayKey;
    todayKey = k;
    run(() => setSt(s => ({ ...s, day: k, history: { ...s.history, [old]: { min: Math.round(s.usedSec / 60), vids: s.videosWatched, breaks: s.breaksTaken, intents: s.intents, ...freeOf(s) } }, ...freeOf(null, true), usedSec: 0, videosWatched: 0, extraSec: 0, extensionUsed: false, breaksTaken: 0, intents: [], extReason: '', breakUntil: 0, screen: s.screen === 'lock' || s.screen === 'break' ? 'home' : s.screen, ...(s.limitsNext ? { limits: s.limitsNext, limitsNext: null } : {}) })));
  };
  const syncNow = () => {
    const c = C.current; clearTimeout(c.timer); c.timer = null;
    if (c.queued) return c.line;                // one is already waiting its turn and will pick this up
    c.queued = true;
    c.line = c.line.then(async () => {
      c.queued = false;
      for (let tries = 0; tries < 5 && !c.dead; tries++) {
        const { data: row, error } = await table().select('data,updated_at').eq('user_id', session.user.id).maybeSingle();
        if (c.dead) return;
        if (error) { setSync('error'); return; }   // nothing is written over a cloud copy we haven't seen
        let raw = row && row.data && Object.keys(row.data).length ? row.data : null; rollDay(flushSync); const mine = snapshot(stRef.current);
        // Saved by an older version, which drops the pack data it doesn't know. That isn't a deletion: put them back as last known.
        const lost = raw ? PACK_KEYS.filter(k => raw[k] === undefined) : [], noPacks = lost.length > 0;
        if (noPacks) { const from = c.base && c.base.packs ? c.base : mine; raw = { ...raw, ...Object.fromEntries(lost.map(k => [k, from[k]])) }; }
        const theirs = raw && tidy(raw), theirMods = (raw && raw.mods) || {};
        if (c.sent) { if (raw && (raw.saves || []).includes(c.sent.id)) c.base = c.sent.copy; c.sent = null; }
        c.ready = true;
        const next = !theirs ? tidy(mine) : !c.base && !c.dirty && hasData(theirs) ? theirs
          : tidy(merge(c.base && tidy(c.base), tidy(mine), theirs, { myMods: c.mods, theirMods, today: todayKey, hold: playingVid(stRef.current) }));
        const mods = mergeMods(theirMods, c.mods);
        if (!theirs || noPacks || !same(next, theirs)) {
          const id = Math.random().toString(36).slice(2, 12), stampAt = new Date().toISOString();
          const body = { data: { ...keepUnknown(raw, next), mods, saves: [...((raw && raw.saves) || []), id].slice(-20) }, updated_at: stampAt };
          c.sent = { id, copy: mine }; saveLocal();
          const res = row ? await table().update(body).eq('user_id', session.user.id).eq('updated_at', row.updated_at).select('updated_at')
            : await table().insert({ user_id: session.user.id, ...body }).select('updated_at');
          if (c.dead) return;
          if (res.error && res.error.code !== '23505') { setSync('error'); return; }
          if (res.error || !res.data || !res.data.length) { c.sent = null; await new Promise(r => setTimeout(r, 100 + Math.random() * 400)); continue; }   // another device saved first: read again
          c.sent = null;
        }
        take(mine, next, mods);
        c.since = 0; saveLocal();
        setSync(c.dirty ? 'saving' : 'synced');
        if (c.dirty && !c.timer) c.timer = setTimeout(syncNow, 1200);
        return;
      }
      if (!c.dead) setSync('error');
    }).catch(() => { if (!c.dead) setSync('error'); });
    return c.line;
  };
  React.useEffect(() => {
    const c = C.current; c.dead = false;
    syncNow();
    const wake = () => { if (document.visibilityState === 'visible' || c.dirty) syncNow(); };
    const leave = () => { if (c.dirty) syncNow(); };
    const retry = setInterval(() => { if (!c.ready || (c.dirty && !c.timer)) syncNow(); }, 15000);
    document.addEventListener('visibilitychange', wake); window.addEventListener('pageshow', wake); window.addEventListener('focus', wake); window.addEventListener('online', wake); window.addEventListener('pagehide', leave);
    return () => { c.dead = true; clearTimeout(c.timer); clearInterval(retry); document.removeEventListener('visibilitychange', wake); window.removeEventListener('pageshow', wake); window.removeEventListener('focus', wake); window.removeEventListener('online', wake); window.removeEventListener('pagehide', leave); };
  }, []);
  React.useEffect(() => {
    const c = C.current, next = snapshot(st), prev = c.prev;
    c.prev = next;
    if (c.taking) return;                       // came from the cloud, not from this device
    if (!prev) { saveLocal(); return; }
    if (same(prev, next)) return;
    c.mods = stamp(c.mods, prev, next, Date.now()); c.dirty = true;
    saveLocal();
    if (!c.ready) return;
    setSync('saving');
    // Wait for a pause in the changes, but never more than 10 s: the meter changes every second while a video plays.
    const now = Date.now(); if (!c.since) c.since = now;
    clearTimeout(c.timer); c.timer = setTimeout(syncNow, Math.min(1200, Math.max(0, c.since + 10000 - now)));
  }, [st.queue, st.essentials, st.channels, st.playlists, st.folderIcons, st.apiKey, st.theme, st.usedSec, st.videosWatched, st.extraSec, st.extensionUsed, st.breaksTaken, st.intents, st.fresh, st.freshOn, st.freshHidden, st.favs, st.watched, st.freshStats, st.limits, st.limitsNext, st.breakUntil, st.history, ...FREE.map(k => st[k]), ...PACK_KEYS.map(k => st[k])]);
  // Send anything unsent before the local copy is cleared.
  const leaveLane = async () => {
    if (C.current.dirty) await Promise.race([syncNow(), new Promise(r => setTimeout(r, 4000))]);
    if (C.current.dirty && !window.confirm("Some changes haven't reached the cloud yet. Sign out and lose them?")) return;
    onSignOut();
  };
  React.useEffect(() => {
    const roll = () => rollDay(), t = setInterval(roll, 30000);
    const onVis = () => document.visibilityState === 'visible' && roll();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', roll);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVis); window.removeEventListener('focus', roll); };
  }, []);
  React.useEffect(() => {
    if (!st.undo) return;
    const id = st.undo.id;
    const t = setTimeout(() => setSt(s => s.undo && s.undo.id === id ? { ...s, undo: null } : s), 6000);
    return () => clearTimeout(t);
  }, [st.undo && st.undo.id]);
  // What the YouTube player last said (enablejsapi). Time counts only while it says it is playing, so a stuck video costs nothing.
  const playing = React.useRef(false), heard = React.useRef(false), playerVid = React.useRef(''), seen = React.useRef({}), lastTick = React.useRef(Date.now());
  const [player, setPlayer] = React.useState({});   // for the screen: on = playing now, started = has played, slow = not started after 8 s, error, other = a suggested video was stopped, most = watched (nearly) all of it, ended = most and it reached the end
  const playerSay = x => setPlayer(p => Object.keys(x).every(k => p[k] === x[k]) ? p : { ...p, ...x });
  const tellPlayer = (func, args) => { const f = playerBox.current && playerBox.current.querySelector('iframe'); if (f) f.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args: args || '', id: 'st', channel: 'widget' }), 'https://www.youtube.com'); };
  React.useEffect(() => {
    const onMsg = e => {
      if (!/^https:\/\/www\.youtube(-nocookie)?\.com$/.test(e.origin)) return;
      const f = playerBox.current && playerBox.current.querySelector('iframe'); if (!f || e.source !== f.contentWindow) return;
      let d; try { d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch (x) { return; }
      if (!d) return;
      heard.current = true;
      if (d.event === 'onError') { playing.current = false; playerSay({ on: false, error: true }); return; }
      const info = d.info && typeof d.info === 'object' ? d.info : {}, vid = info.videoData && info.videoData.video_id;
      // YouTube's suggestions can start another video in the same player. Put ours back, stopped.
      if (vid && !playerVid.current) playerVid.current = vid;
      if (vid && vid !== playerVid.current) { playing.current = false; tellPlayer('cueVideoById', [playerVid.current]); playerSay({ on: false, other: true }); return; }
      const ps = d.event === 'onStateChange' ? d.info : info.playerState;
      // How much was really watched: add up the small steps of the playing position. Jumps ahead are left out.
      const w = seen.current, now = Date.now();
      if (info.duration > 0) w.len = info.duration;
      if (typeof info.currentTime === 'number') {
        const step = info.currentTime - w.at;
        if (step > 0 && step <= (now - w.when) / 1000 * 2 + 1) w.sec = (w.sec || 0) + step;   // up to 2x speed
        w.at = info.currentTime; w.when = now;
      }
      if (typeof ps === 'number') w.end = ps === 0;
      if (w.len && w.sec >= w.len * FULL_SHARE) playerSay({ most: true, ended: !!w.end });
      if (typeof ps === 'number') {
        playing.current = ps === 1;
        playerSay(ps === 1 ? { on: true, started: true, error: false, other: false } : { on: false });
        if (ps === 1) pauseIfHidden();
      }
    };
    // Page hidden (screen off, other app, other tab, picture-in-picture outside the app): pause the video, because phones freeze
    // our clock there and the minutes can't be charged. Also catches Play pressed in the small window. Free videos go on.
    const pauseIfHidden = () => {
      const s = stRef.current;
      if (document.visibilityState !== 'hidden' || s.screen !== 'watch' || !s.curRate || s.essentials.some(q => q.id === s.curId)) return;
      tellPlayer('pauseVideo');
    };
    const onHide = () => [0, 500, 1500, 3500].forEach(ms => ms ? setTimeout(pauseIfHidden, ms) : pauseIfHidden());   // again, in case the player was still loading
    window.addEventListener('message', onMsg); document.addEventListener('visibilitychange', onHide);
    return () => { window.removeEventListener('message', onMsg); document.removeEventListener('visibilitychange', onHide); };
  }, []);
  React.useEffect(() => { playing.current = false; heard.current = false; playerVid.current = ''; seen.current = {}; setPlayer({}); }, [st.curId]);
  React.useEffect(() => {
    if (st.screen !== 'watch') return;
    const t = setTimeout(() => playerSay({ slow: true }), 8000);
    return () => clearTimeout(t);
  }, [st.screen, st.curId]);
  // Limits edited on an earlier day take over once that day is past (also when the app was closed overnight).
  React.useEffect(() => { if (st.limitsNext && st.limitsNext.from && st.limitsNext.from < st.day) setSt(s => s.limitsNext ? { ...s, limits: s.limitsNext, limitsNext: null } : s); }, [st.day, st.limitsNext && st.limitsNext.from]);
  React.useEffect(() => {
    const t = setInterval(() => {
      const now = Date.now(), dt = Math.min(2, Math.max(0, (now - lastTick.current) / 1000)); lastTick.current = now;
      const counts = document.visibilityState === 'visible' && playing.current;
      setSt(s => {
        const bud = limitsFor(s.limits, s.day).min * 60 + s.extraSec;
        if (s.screen === 'watch') {
          if (!counts) return s;
          const isEss = s.essentials.some(q => q.id === s.curId);
          if (isEss || !s.curRate) { const k = isEss ? 'freeVip' : s.curShort ? 'freeShort' : 'freeRest'; return { ...s, sessionSec: s.sessionSec + dt, [k]: (s[k] || 0) + dt }; }
          const used = s.usedSec + dt * s.curRate;
          if (used >= bud) return { ...s, usedSec: bud, curId: null, curIntent: '', sessionSec: 0, screen: 'lock' };
          return { ...s, usedSec: used, sessionSec: s.sessionSec + dt };
        }
        if (s.screen === 'break') {
          const left = Math.ceil(((s.breakUntil || 0) - now) / 1000);
          if (left > 0) return left === s.breakLeft ? s : { ...s, breakLeft: left };
          return { ...s, breakLeft: 0, breakUntil: 0, screen: s.usedSec >= bud ? 'lock' : 'home' };
        }
        if (s.screen === 'lock' && s.usedSec < bud) return { ...s, screen: 'home' };   // minutes were given back, e.g. from another device
        return s;
      });
    }, 1000);
    return () => clearInterval(t);
  }, []);
  React.useEffect(() => {
    st.channels.forEach(c => {
      const vid = vidFrom(c.name); if (!vid) return;
      fetch('https://noembed.com/embed?url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + vid)).then(r => r.json()).then(j => {
        if (!j.author_name) return;
        setSt(s => ({ ...s, channels: s.channels.map(x => x.name === c.name ? { ...x, name: j.author_name, url: j.author_url || x.url } : x) }));
      }).catch(() => {});
    });
  }, []);
  const minutesLeft = Math.max(0, Math.ceil((budgetSec - st.usedSec) / 60));
  const cur = st.queue.find(q => q.id === st.curId) || st.essentials.find(q => q.id === st.curId) || st.playlists.flatMap(p => p.items).find(q => q.id === st.curId) || (st.curItem && st.curItem.id === st.curId ? st.curItem : undefined);
  const curIsEss = st.essentials.some(q => q.id === st.curId), curFree = curIsEss || !st.curRate;   // free = its toll is set to Free
  const playerNote = player.other ? 'Suggested videos don\'t play here. To watch one, add it to your queue.'
    : player.error ? 'YouTube can\'t play this video here.' + (curFree ? '' : ' No minutes are being used.')
    : player.slow && !player.started ? 'Video isn\'t playing.' + (curFree ? '' : ' No minutes used.') : '';
  const intentReady = !!(st.intentChip || st.intentText.trim());
  const fmt = sec => Math.floor(sec / 60) + ':' + String(Math.floor(sec % 60)).padStart(2, '0');
  const headerByTab = { today: TH.sign === 'plain' ? "Today's picks" : "Today's lane", essentials: '★ VIP Lane', channels: 'Your channels', stats: 'Your week', settings: 'Settings', saved: '♥ Saved', packs: 'Mood packs' };
  const last7 = [...Array(7)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() - (6 - i)); const k = localKey(d); return { d, k, h: k === todayKey ? { min: Math.round(st.usedSec / 60), vids: st.videosWatched, breaks: st.breaksTaken, intents: st.intents, ...freeOf(st) } : st.history[k] }; });
  const week = last7.map(({ d, k, h }) => ({ label: ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][d.getDay()], minutes: h ? h.min : 0, active: k === todayKey }));
  const weekDays = last7.map(x => x.h).filter(Boolean);
  const weekVids = weekDays.reduce((n, h) => n + (h.vids || 0), 0);
  const weekBreaks = weekDays.reduce((n, h) => n + (h.breaks || 0), 0);
  const daysUnder = last7.filter(x => x.h && (x.h.min || 0) <= limitsFor(st.limits, x.k).min).length;
  const weekIntents = last7.slice().reverse().flatMap(x => (x.h && x.h.intents) || []);
  const todayLabel = new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const isLocked = st.usedSec >= budgetSec;
  const autoWaiting = st.queue.filter(q => q.auto).length;
  const freshOpen = st.fresh.filter(v => !st.queue.some(q => q.vid === v.vid) && !st.freshHidden.includes(v.vid));
  const addPlaylist = async pid => {
    if (!st.apiKey) { setSt(s => ({ ...s, addErr: 'Playlist links need YouTube access set up first. See Settings.' })); return; }
    setSt(s => ({ ...s, adding: true, addErr: '' }));
    try {
      const r = await fetchPlaylist(pid, st.apiKey);
      const pl = { id: pid, title: r.title || 'YouTube playlist', channel: r.channel, count: r.items.length, items: r.items, more: r.more, refreshedOn: todayKey, newVids: [], err: '' };
      setSt(s => ({ ...s, adding: false, videoInput: '', playlists: [pl, ...s.playlists.filter(p => p.id !== pid)], openPlaylist: pid }));
    } catch (e) { setSt(s => ({ ...s, adding: false, addErr: 'Playlist import failed: ' + e.message })); }
  };
  // Re-reads saved playlists (all of them not yet refreshed today, or just one) and marks videos that weren't there before.
  const refreshPlaylists = async only => {
    const key = st.apiKey; if (!key) return;
    const list = st.playlists.filter(p => only ? p.id === only : p.refreshedOn !== todayKey);
    const busy = v => setSt(s => ({ ...s, plBusy: { ...s.plBusy, ...Object.fromEntries(list.map(p => [p.id, v])) } }));
    if (!list.length) return;
    busy(true);
    for (const p of list) {
      try {
        const r = await fetchPlaylist(p.id, key);
        setSt(s => ({ ...s, plBusy: { ...s.plBusy, [p.id]: false }, playlists: s.playlists.map(x => {
          if (x.id !== p.id) return x;
          const had = new Set((x.items || []).map(i => i.vid));
          const added = had.size ? r.items.filter(i => !had.has(i.vid)).map(i => i.vid) : [];
          const keep = x.refreshedOn === todayKey ? (x.newVids || []).filter(v => r.items.some(i => i.vid === v)) : [];
          return { ...x, title: r.title || x.title, channel: r.channel || x.channel, items: r.items, count: r.items.length, more: r.more, refreshedOn: todayKey, newVids: [...new Set([...added, ...keep])], err: '' };
        }) }));
      } catch (e) {
        setSt(s => ({ ...s, plBusy: { ...s.plBusy, [p.id]: false }, playlists: s.playlists.map(x => x.id === p.id ? { ...x, err: e.message } : x) }));
        if (isQuota(e)) break;
      }
    }
    busy(false);
  };
  // Looks at each saved channel's latest uploads and builds the pick list. Nothing goes into the queue by itself.
  const checkChannels = async () => {
    const key = st.apiKey, chans = st.channels;
    if (!key || !chans.length) return;
    setSt(s => ({ ...s, checking: true, freshErrs: [] }));
    const cutoff = Date.now() - FRESH_DAYS * 864e5, found = [], errs = [], cids = {};
    let ok = 0;
    await pool(chans, 4, async c => {
      try {
        const cid = await channelId(c, key); cids[c.url] = cid;
        const ups = await channelUploads(cid, key); ok++;
        ups.filter(v => Date.parse(v.published) >= cutoff).forEach(v => found.push({ ...v, id: 'nw_' + v.vid, chUrl: c.url, chName: c.name }));
      } catch (e) { errs.push({ name: c.name, msg: e.message }); if (isQuota(e)) return false; }
    });
    setSt(s => {
      const inQ = new Set([...s.queue.map(q => q.vid), ...s.essentials.map(q => q.vid)]), done = new Set([...s.watched, ...s.favs, ...s.packItems].map(w => w.vid)), hid = new Set(s.freshHidden);
      const skip = new Set([...inQ, ...done, ...hid]);
      const all = [...new Map(found.map(v => [v.vid, v])).values()];
      const tally = { total: all.length, queued: all.filter(v => inQ.has(v.vid)).length, watched: all.filter(v => !inQ.has(v.vid) && done.has(v.vid)).length };
      tally.removed = all.length - tally.queued - tally.watched - all.filter(v => !skip.has(v.vid)).length;
      const seen = new Set();
      const fresh = found.filter(v => !skip.has(v.vid) && !seen.has(v.vid) && seen.add(v.vid))
        .sort((a, b) => Date.parse(b.published) - Date.parse(a.published)).slice(0, FRESH_MAX);
      // Newest first: top up the queue so at most AUTO_MAX of these wait there at once; the rest stay in the pick list.
      const room = ok ? Math.max(0, AUTO_MAX - s.queue.filter(q => q.auto).length) : 0;
      const auto = fresh.slice(0, room), t0 = Date.now();
      const autoQ = auto.map((v, i) => ({ id: t0 + i, vid: v.vid, url: v.url, title: v.title, channel: v.channel, thumb: v.thumb, auto: true }));
      return { ...s, checking: false, freshErrs: errs, autoAdded: auto.length,
        queue: autoQ.length ? [...autoQ, ...s.queue] : s.queue,
        freshStats: ok ? { ...tally, queued: tally.queued + auto.length } : s.freshStats,
        fresh: ok ? fresh.slice(room) : s.fresh, freshOn: ok ? todayKey : s.freshOn,
        channels: s.channels.map(c => cids[c.url] && c.cid !== cids[c.url] ? { ...c, cid: cids[c.url] } : c) };
    });
  };
  const queueFresh = v => setSt(s => s.queue.some(q => q.vid === v.vid) ? s : ({ ...s,
    queue: [{ id: Date.now(), vid: v.vid, url: v.url, title: v.title, channel: v.channel, thumb: v.thumb }, ...s.queue],
    freshHidden: [...s.freshHidden.filter(x => x !== v.vid), v.vid].slice(-HIDDEN_MAX) }));
  const hideFresh = v => setSt(s => {
    const i = s.fresh.findIndex(x => x.vid === v.vid); if (i < 0) return s;
    return { ...s, fresh: s.fresh.filter((_, j) => j !== i), freshHidden: [...s.freshHidden.filter(x => x !== v.vid), v.vid].slice(-HIDDEN_MAX),
      undo: { id: Date.now(), label: 'Hid ' + v.title, list: 'fresh', item: v, index: i, unhide: v.vid } };
  });
  // Once a day, on open: refresh playlists first, then check channels.
  const autoDay = React.useRef('');
  React.useEffect(() => {
    if (sync === 'loading' || !st.apiKey || autoDay.current === st.day) return;
    autoDay.current = st.day;
    (async () => {
      await refreshPlaylists();
      if (st.freshOn !== st.day && st.channels.length) await checkChannels();
    })();
  }, [sync === 'loading', st.day, !!st.apiKey]);
  const savePlaylistLink = () => {
    const pid = listFrom(st.plInput.trim());
    if (!pid) { setSt(s => ({ ...s, addErr: "That doesn't look like a playlist link.", plOpen: false, plTarget: null })); return; }
    const old = st.plTarget;
    setSt(s => ({ ...s, plOpen: false, plTarget: null, plInput: '', playlists: pid === old ? s.playlists : s.playlists.filter(p => p.id !== old) }));
    addPlaylist(pid);
  };
  const toggleDl = (id, list) => setSt(s => ({ ...s, [list]: s[list].map(q => q.id === id ? { ...q, downloaded: !q.downloaded } : q) }));
  const removeItem = (list, match, label, extra) => setSt(s => {
    const i = s[list].findIndex(match); if (i < 0) return s;
    return { ...s, ...(extra ? extra(s) : {}), [list]: s[list].filter((_, j) => j !== i), undo: { id: Date.now(), label, list, item: s[list][i], index: i } };
  });
  // Watched: off the queue and onto the watched list. Removed: off the queue and hidden, so the channel check doesn't bring it back.
  const markWatched = v => setSt(s => {
    const i = s.queue.findIndex(q => q.id === v.id); if (i < 0) return s;
    return { ...s, queue: s.queue.filter((_, j) => j !== i), watched: addWatched(s.watched, v), undo: { id: Date.now(), label: 'Marked watched: ' + v.title, list: 'queue', item: v, index: i, unwatch: v.vid } };
  });
  const removeQueued = v => setSt(s => {
    const i = s.queue.findIndex(q => q.id === v.id); if (i < 0) return s;
    const hide = !s.freshHidden.includes(v.vid);
    return { ...s, queue: s.queue.filter((_, j) => j !== i), freshHidden: hide ? [...s.freshHidden, v.vid].slice(-HIDDEN_MAX) : s.freshHidden, undo: { id: Date.now(), label: 'Removed ' + v.title, list: 'queue', item: v, index: i, unhide: hide ? v.vid : null } };
  });
  const unwatch = w => setSt(s => ({ ...s, watched: s.watched.filter(x => x.vid !== w.vid), queue: s.queue.some(q => q.vid === w.vid) ? s.queue : [{ id: Date.now(), vid: w.vid, url: w.url, title: w.title, channel: w.channel, thumb: w.thumb }, ...s.queue] }));
  const undoRemove = () => setSt(s => {
    const u = s.undo; if (!u) return s;
    if (u.back) {   // back = put these in again; drop = take these out again
      const keyOf = { packItems: packItemKey, favs: x => x.vid, packHidden: x => x }, n = { ...s, undo: null };
      Object.entries(u.drop || {}).forEach(([k, ks]) => { n[k] = n[k].filter(x => !ks.includes(keyOf[k](x))); });
      Object.entries(u.back).forEach(([k, xs]) => { n[k] = [...xs, ...n[k]]; });
      return n;
    }
    const arr = s[u.list].slice(); arr.splice(Math.min(u.index, arr.length), 0, u.item);
    return { ...s, [u.list]: arr, undo: null, ...(u.unhide ? { freshHidden: s.freshHidden.filter(x => x !== u.unhide) } : {}), ...(u.unwatch ? { watched: s.watched.filter(w => w.vid !== u.unwatch) } : {}) };
  });
  // ── Mood packs. While one is on, only its videos are offered. See packs.js for the schedule.
  const [now, setNow] = React.useState(Date.now());
  React.useEffect(() => {
    const tick = () => setNow(Date.now()), t = setInterval(tick, 10000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', tick); };
  }, []);
  const on = activePack(st, now), pack = st.packs.find(p => p.id === on.pack) || null;
  const packName = p => (p.name || '').trim() || 'Unnamed pack';
  const usePack = id => { setNow(Date.now()); setSt(s => ({ ...s, packPick: pickPack(s, id, Date.now()), tab: 'today', openPlaylist: null, packShown: 10 })); };
  const setAuto = auto => { setNow(Date.now()); setSt(s => { const a = activePack(s, Date.now()); return { ...s, packAuto: auto, packPick: !auto && a.by === 'hand' ? { pack: a.pack, until: 0 } : null }; }); };
  const [found, setFound] = React.useState(loadFound);
  const [packLoad, setPackLoad] = React.useState({ busy: false, err: '' });
  const foundRef = React.useRef(found);
  const keepFound = (kind, id, val) => {
    const f = { ...foundRef.current, [kind]: { ...foundRef.current[kind], [id]: val } }; foundRef.current = f; setFound(f);
    try { localStorage.setItem(FOUND, JSON.stringify(f)); } catch (e) {}
  };
  const packDay = jstDay(now), packWords = pack ? searchText(pack.words) : '', packLists = pack ? st.packItems.filter(x => x.pack === pack.id && x.pid).map(x => x.pid).join(' ') : '';
  const loading = React.useRef('');
  const loadPack = async () => {
    const key = st.apiKey, id = pack && pack.id, f = foundRef.current; if (!id || !key) return;
    const want = [id, packWords, packLists, packDay].join('\n'), errs = []; if (loading.current === want) return;
    const kw = f.kw[id], lists = packLists.split(' ').filter(p => p && !(f.pl[p] && f.pl[p].on === packDay)), search = packWords && !(kw && kw.on === packDay && kw.words === packWords);
    if (!lists.length && !search) { loading.current = ''; setPackLoad({ busy: false, err: '' }); return; }
    loading.current = want; setPackLoad({ busy: true, err: '' });
    await pool(lists, 4, async pid => {
      const x = st.packItems.find(y => y.pid === pid && y.creator);
      try { keepFound('pl', pid, { on: packDay, items: x ? await channelUploads('UC' + pid.slice(2), key, CREATOR_VIDS) : (await fetchPlaylist(pid, key)).items.slice(0, 200) }); }
      catch (e) { errs.push((x ? x.title : 'Playlist') + ': ' + e.message); }
    });
    if (search) { try { keepFound('kw', id, { on: packDay, words: packWords, items: await searchVideos(packWords, key) }); } catch (e) { errs.push(e.message); } }
    if (loading.current === want) { loading.current = ''; setPackLoad({ busy: false, err: [...new Set(errs)].join(' ') }); }
  };
  React.useEffect(() => { if (sync !== 'loading') loadPack(); }, [sync === 'loading', pack && pack.id, packWords, packLists, packDay, !!st.apiKey]);
  React.useEffect(() => { setSt(s => s.packShown === 10 ? s : { ...s, packShown: 10 }); }, [pack && pack.id]);
  const packVids = pack ? packVideos(st, pack.id, found) : [];
  // Takes one or more pasted links: videos and Shorts (saved), playlists and creators (watched for new videos).
  const addToPack = async (id, text) => {
    const parts = text.trim().split(/\s+/).filter(Boolean).slice(0, 50), items = [], errs = [], cids = {}; let bad = 0;
    if (!parts.length) return;
    setSt(s => ({ ...s, packAdding: true, packErr: '', packMsg: '' }));
    await pool(parts, 4, async (u, i) => {
      const vid = vidFrom(u), pid = listFrom(u);
      if (vid) {
        const url = 'https://www.youtube.com/watch?v=' + vid; let title = 'YouTube video', channel = 'YouTube';
        try { const j = await (await fetch('https://noembed.com/embed?url=' + encodeURIComponent(url))).json(); if (j.title) title = j.title; if (j.author_name) channel = j.author_name; } catch (e) {}
        items[i] = { pack: id, vid, url, title, channel, thumb: 'https://i.ytimg.com/vi/' + vid + '/hqdefault.jpg', ...(SHORT_LINK.test(u) && { short: true }) };
      } else if (pid) {
        if (!st.apiKey) { errs.push('Playlist links need YouTube access set up first. See Settings.'); return; }
        try { const r = await fetchPlaylist(pid, st.apiKey); keepFound('pl', pid, { on: jstDay(Date.now()), items: r.items.slice(0, 200) }); items[i] = { pack: id, pid, url: 'https://www.youtube.com/playlist?list=' + pid, title: r.title || 'YouTube playlist', count: r.items.length }; }
        catch (e) { errs.push('Playlist not added: ' + e.message); }
      } else if (chRef({ url: u, name: u })) {
        if (!st.apiKey) { errs.push('Creators need YouTube access set up first. See Settings.'); return; }
        try {
          const cid = cids[u] = await channelId({ url: u, name: u }, st.apiKey), ups = await channelUploads(cid, st.apiKey, CREATOR_VIDS), own = st.channels.find(c => c.cid === cid), pid2 = 'UU' + cid.slice(2);
          keepFound('pl', pid2, { on: jstDay(Date.now()), items: ups }); items[i] = { pack: id, pid: pid2, creator: true, url: 'https://www.youtube.com/channel/' + cid, title: (ups[0] && ups[0].channel) || (own && own.name) || u.replace(/^.*\/(?=@)/, '') };
        } catch (e) { errs.push('Creator not added: ' + e.message); }
      } else bad++;
    });
    if (bad) errs.push(bad === 1 ? "One link isn't a YouTube video, playlist or creator link." : bad + " links aren't YouTube video, playlist or creator links.");
    setSt(s => {
      const have = new Set(s.packItems.map(packItemKey)), add = items.filter(x => x && !have.has(packItemKey(x)) && have.add(packItemKey(x))).map(x => x.vid ? { ...x, savedAt: s.day } : x), nv = add.filter(x => x.vid).length, n = add.length - nv, dup = items.filter(Boolean).length - add.length;
      const vids = new Set(add.filter(x => x.vid).map(packItemKey));
      return { ...s, packAdding: false, channels: s.channels.map(c => cids[c.url] && !c.cid ? { ...c, cid: cids[c.url] } : c), packLink: errs.length ? s.packLink : '', packItems: [...add, ...s.packItems], packHidden: s.packHidden.filter(k => !vids.has(k)),
        packErr: errs.join(' '), packMsg: [nv && nv + ' saved. See the Saved tab.', n && 'Added ' + n + '.', dup && dup + ' already in this pack.'].filter(Boolean).join(' ') };
    });
  };
  // Removing a video also keeps the search, playlists and creators from offering it again in that pack.
  const dropPackItem = x => setSt(s => { const k = packItemKey(x), had = s.packHidden.includes(k); return { ...s, favOpen: false, favTarget: null, packItems: s.packItems.filter(y => packItemKey(y) !== k), packHidden: x.vid && !had ? [...s.packHidden, k].slice(-HIDDEN_MAX) : s.packHidden,
    undo: { id: Date.now(), label: 'Removed ' + x.title, back: { packItems: [x] }, drop: x.vid && !had ? { packHidden: [k] } : {} } }; });
  const hideFromPack = v => { const k = pack.id + ':' + v.vid; setSt(s => ({ ...s, packHidden: [...s.packHidden.filter(x => x !== k), k].slice(-HIDDEN_MAX), undo: { id: Date.now(), label: 'Removed ' + v.title, back: {}, drop: { packHidden: [k] } } })); };
  // The Learn and grow pack arrives once, filled with the creators from the Channels tab.
  const seeding = React.useRef(false);
  React.useEffect(() => {
    if (sync !== 'synced' || st.packSeed || seeding.current) return;
    seeding.current = true;
    (async () => {
      const got = [], cids = {}; let quota = false;
      await pool(st.channels, 4, async (c, i) => {
        try { const cid = cids[c.url] = await channelId(c, st.apiKey); got[i] = { pack: LEARN.id, pid: 'UU' + cid.slice(2), creator: true, url: 'https://www.youtube.com/channel/' + cid, title: c.name }; }
        catch (e) { if (isQuota(e)) { quota = true; return false; } }
      });
      if (quota) return;   // tried again the next time the app opens
      setSt(s => {
        if (s.packSeed) return s;
        const have = new Set(s.packItems.map(packItemKey));
        return { ...s, packSeed: 1, channels: s.channels.map(c => cids[c.url] && !c.cid ? { ...c, cid: cids[c.url] } : c), packs: s.packs.some(p => p.id === LEARN.id) ? s.packs : [...s.packs, LEARN], packItems: [...s.packItems, ...got.filter(x => x && !have.has(packItemKey(x)) && have.add(packItemKey(x)))] };
      });
    })();
  }, [sync, st.packSeed]);
  const editPack = (id, x) => setSt(s => ({ ...s, packs: s.packs.map(p => p.id === id ? { ...p, ...x } : p) }));
  const openPack = p => setSt(s => ({ ...s, packOpen: s.packOpen === p.id ? null : p.id, packWords: p.words || '', packLink: '', packErr: '', packMsg: '' }));
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const addPack = () => { const p = { id: newId(), icon: '🎬', name: 'New pack', words: '' }; setSt(s => ({ ...s, packs: [...s.packs, p], packOpen: p.id, packWords: '', packLink: '', packErr: '', packMsg: '' })); };
  const dropPack = p => setSt(s => {
    const mine = x => x.pack === p.id;
    return { ...s, packOpen: null, packs: s.packs.filter(x => x.id !== p.id), packItems: s.packItems.filter(x => !mine(x)), packTimes: s.packTimes.filter(x => !mine(x)),
      undo: { id: Date.now(), label: 'Deleted ' + packName(p), back: { packs: [p], packItems: s.packItems.filter(mine), packTimes: s.packTimes.filter(mine) } } };
  });
  const editTime = (id, x) => setSt(s => ({ ...s, packTimes: s.packTimes.map(t => t.id === id ? { ...t, ...x } : t) }));
  const addTime = () => setSt(s => ({ ...s, packTimes: [...s.packTimes, { id: newId(), pack: (s.packs[0] || {}).id, days: [1, 2, 3, 4, 5], from: '19:00', to: '20:00' }] }));
  const packUntil = on.until ? 'until ' + (jstDay(on.until) !== packDay ? new Date(on.until + 324e5).toLocaleDateString('en', { weekday: 'short', timeZone: 'UTC' }) + ' ' : '') + jstTime(on.until) : '';
  // Favourites: videos kept under categories he names, with links he can copy or download.
  // What the last channel check saw, so "nothing new" says why.
  const freshSummary = (() => {
    const t = st.freshStats;
    if (!t) return st.autoAdded ? 'Nothing else new to pick from.' : 'Nothing new in the last ' + FRESH_DAYS + ' days.';
    if (!t.total) return 'No uploads from your channels in the last ' + FRESH_DAYS + ' days.';
    const parts = [t.queued && t.queued + ' in your queue', t.watched && t.watched + ' watched or saved', t.removed && t.removed + ' removed'].filter(Boolean);
    return 'Found ' + t.total + ' video' + (t.total === 1 ? '' : 's') + ' from the last ' + FRESH_DAYS + ' days: ' + parts.join(', ') + '. Nothing else new.';
  })();
  // Saved videos: under a pack's name, or under a category he named. A video is in one place at a time.
  const catName = k => { const p = k.startsWith('pack:') && st.packs.find(x => 'pack:' + x.id === k); return p ? packName(p) : k.replace(/^cat:/, ''); };
  const savedOf = v => { const x = st.packItems.find(y => y.vid === v.vid); if (x) return 'pack:' + x.pack; const f = st.favs.find(y => y.vid === v.vid); return f ? 'cat:' + f.cat : ''; };
  const favCats = [...new Set(st.favs.map(f => f.cat))];
  const groups = [...st.packs.map(p => ({ key: 'pack:' + p.id, icon: p.icon + ' ', items: st.packItems.filter(x => x.pack === p.id && x.vid) })), ...favCats.map(c => ({ key: 'cat:' + c, icon: '', items: st.favs.filter(f => f.cat === c) }))].filter(g => !pack || g.key === 'pack:' + pack.id);
  const savedFilter = !pack && groups.some(g => g.key === st.favFilter) ? st.favFilter : 'All';
  const shownGroups = groups.filter(g => savedFilter === 'All' ? g.items.length : g.key === savedFilter), savedCount = groups.reduce((n, g) => n + g.items.length, 0);
  const flash = msg => { setSt(s => ({ ...s, favMsg: msg })); setTimeout(() => setSt(s => s.favMsg === msg ? { ...s, favMsg: '' } : s), 4000); };
  const openFav = v => setSt(s => ({ ...s, favOpen: true, favCatInput: '', favTarget: { vid: v.vid, url: v.url, title: v.title, channel: v.channel, thumb: v.thumb, short: v.short } }));
  // Saving moves a video out of Today and into Saved.
  const saveTo = (v, key) => setSt(s => {
    const t = { vid: v.vid, url: v.url, title: v.title, channel: v.channel, thumb: v.thumb, ...(v.short && { short: true }) }, id = key.startsWith('pack:') ? key.slice(5) : '', cat = id ? '' : key.slice(4), is = x => x.vid === t.vid;
    const olds = { packItems: s.packItems.filter(is), favs: s.favs.filter(is), queue: s.queue.filter(is) }, moved = olds.packItems.length || olds.favs.length;
    if (moved && (id ? olds.packItems.some(x => x.pack === id) : olds.favs.some(f => f.cat === cat))) return { ...s, favOpen: false, favTarget: null };
    const rest = xs => xs.filter(x => !is(x));
    return { ...s, favOpen: false, favTarget: null, favCatInput: '', queue: rest(s.queue),
      packItems: id ? [{ pack: id, ...t, savedAt: s.day }, ...rest(s.packItems)] : rest(s.packItems), favs: id ? rest(s.favs) : [{ id: Date.now(), ...t, cat, savedAt: s.day }, ...rest(s.favs)],
      packHidden: id ? s.packHidden.filter(k => k !== id + ':' + t.vid) : s.packHidden,
      undo: { id: Date.now(), label: (moved ? 'Moved to ' : 'Saved to ') + catName(key), back: olds, drop: id ? { packItems: [id + ':' + t.vid] } : { favs: [t.vid] } } };
  });
  const saveFav = c => { const cat = String(c || '').trim().slice(0, 40); if (!cat || !st.favTarget) return; const p = st.packs.find(x => packName(x).toLowerCase() === cat.toLowerCase()); saveTo(st.favTarget, p ? 'pack:' + p.id : 'cat:' + cat); };
  const unFav = v => { const x = st.packItems.find(y => y.vid === v.vid); if (x) return dropPackItem(x); setSt(s => ({ ...s, favOpen: false, favTarget: null })); removeItem('favs', f => f.vid === v.vid, 'Removed ' + v.title); };
  const addFavLink = async () => {
    const vid = vidFrom(st.favInput.trim());
    if (!vid) { setSt(s => ({ ...s, favErr: "That doesn't look like a YouTube video link." })); return; }
    const known = [...st.favs, ...st.packItems, ...st.queue, ...st.essentials, ...st.fresh, ...st.playlists.flatMap(p => p.items)].find(x => x.vid === vid);
    let t = known && { vid, url: known.url, title: known.title, channel: known.channel, thumb: known.thumb };
    if (!t) {
      setSt(s => ({ ...s, favAdding: true, favErr: '' }));
      const url = 'https://www.youtube.com/watch?v=' + vid; let title = 'YouTube video', channel = 'YouTube';
      try { const r = await fetch('https://noembed.com/embed?url=' + encodeURIComponent(url)); const j = await r.json(); if (j.title) title = j.title; if (j.author_name) channel = j.author_name; } catch (e) {}
      t = { vid, url, title, channel, thumb: 'https://i.ytimg.com/vi/' + vid + '/hqdefault.jpg' };
    }
    if (SHORT_LINK.test(st.favInput)) t = { ...t, short: true };
    setSt(s => ({ ...s, favAdding: false, favErr: '', favInput: '', ...(pack ? {} : { favOpen: true, favCatInput: '', favTarget: t }) }));
    if (pack) saveTo(t, 'pack:' + pack.id);
  };
  const shownFavs = shownGroups.flatMap(g => g.items.map(f => ({ ...f, cat: catName(g.key) })));
  const copyFavs = async () => {
    const text = shownFavs.map(f => f.url).join('\n'); let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
      try { const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); ok = document.execCommand('copy'); ta.remove(); } catch (e2) {}
    }
    flash(ok ? 'Copied ' + shownFavs.length + ' link' + (shownFavs.length === 1 ? '' : 's') + '. Paste them anywhere.' : "Couldn't copy on this device. Try Download instead.");
  };
  const downloadFavs = () => {
    const cell = x => { let v = String(x == null ? '' : x); if (/^[=+\-@]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
    const rows = [['Category', 'Title', 'Channel', 'Link', 'Saved on'], ...shownFavs.map(f => [f.cat, f.title, f.channel, f.url, f.savedAt])];
    const blob = new Blob(['\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = 'screentoll-favourites' + (savedFilter === 'All' ? '' : '-' + catName(savedFilter).toLowerCase().replace(/[^\w]+/g, '-').replace(/^-|-$/g, '')) + '.csv';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    flash('Downloaded ' + shownFavs.length + ' video' + (shownFavs.length === 1 ? '' : 's') + ' as a spreadsheet file.');
  };
  const addVideo = async () => {
    const raw = st.videoInput.trim(); const vid = vidFrom(raw); const pid = listFrom(raw);
    if (!vid && pid) return addPlaylist(pid);
    if (!vid) { setSt(s => ({ ...s, addErr: "That doesn't look like a YouTube video or playlist link." })); return; }
    setSt(s => ({ ...s, adding: true, addErr: '' }));
    const url = 'https://www.youtube.com/watch?v=' + vid;
    let title = 'YouTube video', channel = 'YouTube';
    try { const r = await fetch('https://noembed.com/embed?url=' + encodeURIComponent(url)); const j = await r.json(); if (j.title) title = j.title; if (j.author_name) channel = j.author_name; } catch (e) {}
    setSt(s => [...s.favs, ...s.packItems].some(q => q.vid === vid) ? { ...s, adding: false, videoInput: '', addErr: 'Already saved. Find it in the Saved tab.' } : s.queue.some(q => q.vid === vid) || s.essentials.some(q => q.vid === vid)
      ? { ...s, adding: false, videoInput: '', addErr: 'Already in your queue.' }
      : { ...s, adding: false, videoInput: '', queue: [{ id: Date.now(), vid, url, title, channel, thumb: 'https://i.ytimg.com/vi/' + vid + '/hqdefault.jpg', ...(SHORT_LINK.test(raw) && { short: true }) }, ...s.queue] });
  };
  const addChannel = async () => {
    const t = st.channelInput.trim(); if (!t) return;
    setSt(s => ({ ...s, channelInput: '' }));
    const vid = vidFrom(t);
    let name, url;
    if (vid) {
      name = 'YouTube channel'; url = 'https://www.youtube.com/watch?v=' + vid;
      try { const r = await fetch('https://noembed.com/embed?url=' + encodeURIComponent(url)); const j = await r.json(); if (j.author_name) name = j.author_name; if (j.author_url) url = j.author_url; } catch (e) {}
    } else {
      const h = t.match(/@([\w.-]+)/);
      const isUrl = t.includes('youtube.com') || t.includes('youtu.be');
      name = h ? '@' + h[1] : t;
      url = isUrl ? (t.startsWith('http') ? t : 'https://' + t) : 'https://www.youtube.com/results?search_query=' + encodeURIComponent(t);
    }
    setSt(s => s.channels.some(c => c.url === url) ? s : ({ ...s, channels: [{ name, topic: 'Added ' + todayKey, url }, ...s.channels] }));
  };
  // Ask the embed to send play/pause events, until it answers: on a slow phone the player starts long after the frame has loaded.
  const playerBox = React.useRef(null);
  const listenPlayer = e => {
    const f = e.target; let n = 0;
    const ask = () => { if (heard.current || !f.isConnected || n++ > 90) return clearInterval(t); f.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 'st', channel: 'widget' }), 'https://www.youtube.com'); };
    const t = setInterval(ask, 1000); ask();
  };
  // ScreenToll's own full screen, so the way out and the meter are always there. YouTube's button is off, and its player isn't allowed
  // to go full screen by itself. Where the browser can't do full screen (iPhone), the player fills the page instead.
  // Opening adds a history entry: Android's back button then closes full screen instead of leaving the app.
  const [full, setFull] = React.useState(false);
  const fullRef = React.useRef(false);
  const fsNow = () => document.fullscreenElement || document.webkitFullscreenElement;
  // Exit and the time left hide after 2 s. Taps on YouTube's player never reach this page, so while they are hidden a clear layer
  // covers the video: the first tap brings them back, and the next one goes to the video.
  const [bar, setBar] = React.useState(false);
  const barTimer = React.useRef(null), mouseAt = React.useRef('');
  const showBar = () => { setBar(true); clearTimeout(barTimer.current); barTimer.current = setTimeout(() => setBar(false), 2000); };
  const mouseShow = e => { const at = e.screenX + ',' + e.screenY; if (e.pointerType !== 'mouse' || at === mouseAt.current) return; const first = !mouseAt.current; mouseAt.current = at; if (!first) showBar(); };   // browsers also send a move when only the layer changed
  const goFull = async () => {
    const el = playerBox.current; if (!el || fullRef.current) return;
    fullRef.current = true; setFull(true); mouseAt.current = ''; showBar();
    if (!(history.state && history.state.stFull)) history.pushState({ stFull: true }, '');
    try { await (el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : el.webkitRequestFullscreen && el.webkitRequestFullscreen()); } catch (x) {}
    if (!fullRef.current) { if (fsNow()) (document.exitFullscreen || document.webkitExitFullscreen).call(document); return; }   // closed again while it was opening
    try { await screen.orientation.lock('landscape'); } catch (x) {}
  };
  const leaveFull = () => {
    if (!fullRef.current) return;
    fullRef.current = false; setFull(false); clearTimeout(barTimer.current);
    try { screen.orientation.unlock(); } catch (x) {}
    if (fsNow()) { try { const r = (document.exitFullscreen || document.webkitExitFullscreen).call(document); if (r && r.catch) r.catch(() => {}); } catch (x) {} }
    if (history.state && history.state.stFull) history.back();   // closed without the back button: take our entry out again
  };
  React.useEffect(() => {
    const change = () => { if (!fsNow()) leaveFull(); };
    if (history.state && history.state.stFull) history.back();     // page was reloaded in full screen
    window.addEventListener('popstate', leaveFull);
    document.addEventListener('fullscreenchange', change); document.addEventListener('webkitfullscreenchange', change);
    return () => { window.removeEventListener('popstate', leaveFull); document.removeEventListener('fullscreenchange', change); document.removeEventListener('webkitfullscreenchange', change); };
  }, []);
  React.useEffect(() => { if (st.screen !== 'watch') leaveFull(); }, [st.screen]);   // out of minutes, or a break started on another device
  const goWatch = id => { setSt(s => ({ ...s, intentOpen: false, screen: 'gate', curId: id, sessionSec: 0 })); setTimeout(() => setSt(s => s.screen === 'gate' ? { ...s, screen: 'watch' } : s), 1500); };
  const startEssential = id => TH.gate === 'none' ? setSt(s => ({ ...s, screen: 'watch', curId: id, sessionSec: 0 })) : goWatch(id);
  // Shorts are looked up for the videos on offer, once each. Until YouTube answers, a video counts as a normal one.
  const [shorts, setShorts] = React.useState(() => { try { return JSON.parse(localStorage.getItem(SHORTS)) || {}; } catch (e) { return {}; } });
  const asked = React.useRef(new Set());
  const offered = st.tab === 'saved' ? shownFavs : pack ? packVids : [...st.queue, ...(st.playlists.find(p => p.id === st.openPlaylist) || { items: [] }).items];
  const unknown = offered.filter(v => v.vid && !v.short && shorts[v.vid] === undefined && !asked.current.has(v.vid)).map(v => v.vid);
  React.useEffect(() => {
    if (!st.apiKey || sync === 'loading' || !unknown.length) return;
    const vids = [...new Set(unknown)], parts = []; vids.forEach(v => asked.current.add(v));
    while (vids.length) parts.push(vids.splice(0, 50));
    pool(parts, 2, async ps => {
      try {
        const got = await findShorts(ps, st.apiKey);
        setShorts(m => { const n = Object.fromEntries(Object.entries({ ...m, ...got }).slice(-SHORTS_MAX)); try { localStorage.setItem(SHORTS, JSON.stringify(n)); } catch (e) {} return n; });
      } catch (e) { setTimeout(() => ps.forEach(v => asked.current.delete(v)), 10 * 60000); return false; }   // asked again later
    });
  }, [unknown.join(' '), !!st.apiKey, sync === 'loading']);
  const isShort = v => !!v.short || shorts[v.vid] === 1;
  // What a video costs, for its card, and what its button does.
  const toll = (v, inPack) => {
    const short = isShort(v), rate = tollFor(st.limits, short, inPack === undefined ? pack && pack.id : inPack), shut = isLocked && rate > 0;
    return { costLabel: (short ? 'Short · ' : '') + (!rate ? 'Uses no minutes' : rate < 1 ? 'Counts half the minutes you watch' : short ? 'Counts minute-for-minute' : 'Counts minute-for-minute while you watch'),
      actionLabel: shut ? 'Opens at midnight' : rate ? TH.pay : TH.vipWatch, actionDisabled: shut,
      onAction: () => {
        if (shut) return;
        if (rate) return setSt(s => ({ ...s, intentOpen: true, pendingId: v.id, pendingItem: v, curRate: rate, intentChip: null, intentText: '' }));
        setSt(s => ({ ...s, curItem: v, curRate: 0, curShort: short, curIntent: '' })); startEssential(v.id);
      } };
  };
  const openGate = () => setSt(s => {
    const id = s.pendingId;
    const intent = s.intentChip || s.intentText.trim();
    const v = s.queue.find(q => q.id === id) || s.playlists.flatMap(p => p.items).find(q => q.id === id) || (s.pendingItem && s.pendingItem.id === id ? s.pendingItem : null);
    const rec = { curItem: v, curIntent: intent, intents: [...(s.intents || []), { t: intent, v: v ? v.title : '' }] };
    if (TH.gate === 'none') return { ...s, ...rec, intentOpen: false, screen: 'watch', curId: id, sessionSec: 0 };
    setTimeout(() => setSt(x => x.screen === 'gate' ? { ...x, screen: 'watch' } : x), 1500);
    return { ...s, ...rec, intentOpen: false, screen: 'gate', curId: id, sessionSec: 0 };
  });
  const finishWatch = (countIt, markIt) => setSt(s => {
    if (curIsEss) return { ...s, watched: s.sessionSec >= MIN_WATCH_SEC ? addWatched(s.watched, s.essentials.find(q => q.id === s.curId)) : s.watched, curId: null, curIntent: '', sessionSec: 0, screen: isLocked ? 'lock' : 'home' };
    if (!countIt) return { ...s, curId: null, curIntent: '', sessionSec: 0, screen: 'home' };
    // Left before the end: not watched, so it stays where it was. "Mark as watched" is there for when he is finished with it anyway.
    if (!player.most && !markIt) return { ...s, curId: null, curIntent: '', sessionSec: 0, screen: 'home', tab: s.tab === 'saved' ? 'saved' : 'today', intents: s.curRate && s.sessionSec < MIN_WATCH_SEC ? (s.intents || []).slice(0, -1) : s.intents,
      notice: 'Not marked as watched, because you left before the end.' + (s.queue.some(q => q.id === s.curId) ? ' It\'s still in your queue.' : '') };
    const done = s.queue.find(q => q.id === s.curId) || s.playlists.flatMap(p => p.items).find(q => q.id === s.curId) || (s.curItem && s.curItem.id === s.curId ? s.curItem : undefined);
    const over = { ...s, watched: addWatched(s.watched, done), curId: null, curIntent: '', sessionSec: 0, videosWatched: s.videosWatched + 1, queue: s.queue.filter(q => q.id !== s.curId), intentChip: null, intentText: '' };
    if (!s.curRate || !player.most) return { ...over, screen: 'home', notice: 'Marked as watched.' };   // the break is only for a paid video seen in full
    return { ...over, breaksTaken: s.breaksTaken + 1, screen: 'break', breakLeft: BREAK_MIN * 60, breakUntil: Date.now() + BREAK_MIN * 60000 };
  });
  React.useEffect(() => { if (player.ended && st.screen === 'watch' && !curIsEss) finishWatch(true); }, [player.ended]);   // seen to the end: the break starts by itself
  const setFolder = f => setSt(s => ({ ...s, folderOpen: false, folderInput: '', folderIcons: f && !s.folderIcons[f] ? { ...s.folderIcons, [f]: s.folderEmoji } : s.folderIcons, openFolder: s.openFolder && !s.channels.some(c => c.folder === s.openFolder && c.url !== s.folderTarget) && f !== s.openFolder ? null : s.openFolder, channels: s.channels.map(c => c.url === s.folderTarget ? { ...c, folder: f || undefined } : c) }));
  const fIcon = f => st.folderIcons[f] || '📁';
  const folders = [...new Set(st.channels.map(c => c.folder).filter(Boolean))];
  const looseChannels = st.channels.filter(c => !c.folder);
  const targetCh = st.channels.find(c => c.url === st.folderTarget);
  const chipLabels = ['Learn something specific', 'Unwind for a bit', 'Cook along', 'Catch up on a channel'];
  const renderChannel = c => <ChannelRow key={c.url} name={c.name} topic={c.topic} link={c.url}
    secondaryLabel={c.folder ? fIcon(c.folder) + ' ' + c.folder : '📁 Add to folder'}
    onSecondary={() => setSt(s => ({ ...s, folderOpen: true, folderTarget: c.url, folderInput: '' }))}
    onRemove={() => removeItem('channels', x => x.url === c.url, 'Removed ' + c.name)} />;
  const Stripe = ({ h = 8, style }) => <div style={{ height: h, borderRadius: h / 2, background: STRIPE, ...style }}></div>;
  const BackBtn = ({ onClick, label }) => <button type="button" aria-label={label} onClick={onClick} style={{ width: 44, height: 44, borderRadius: '50%', background: 'var(--surface-card)', boxShadow: 'var(--shadow-rest)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16, fontWeight: 800, color: T.strong, flexShrink: 0 }}>←</button>;
  const Tile = ({ icon, title, sub, onOpen, onMore, moreLabel }) => <div style={{ position: 'relative' }}>
    <button type="button" onClick={onOpen} style={{ width: '100%', boxSizing: 'border-box', background: 'var(--surface-card)', borderRadius: 18, padding: '16px 14px', boxShadow: 'var(--shadow-rest)', display: 'flex', flexDirection: 'column', gap: 6, textAlign: 'left' }}>
      <span style={{ fontSize: 30, lineHeight: 1 }}>{icon}</span>
      <span style={{ display: 'block', maxWidth: '100%', fontSize: 14, fontWeight: 800, color: T.strong, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', paddingRight: 28, boxSizing: 'border-box' }}>{title}</span>
      <span style={{ display: 'block', maxWidth: '100%', fontSize: 12, fontWeight: 700, color: T.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{sub}</span>
    </button>
    <button type="button" aria-label={moreLabel} onClick={onMore} style={{ position: 'absolute', top: 2, right: 2, width: 44, height: 44, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, fontWeight: 800, color: 'var(--text-muted)' }}>⋯</button>
  </div>;
  // One tap to any pack, at the top of Today.
  const packTiles = st.packs.length > 0 && <div className="st-tiles" role="group" aria-label="Your packs">
    {[...st.packs.map(p => [p.id, p.icon, packName(p)]), [null, '📺', 'All videos']].map(([id, icon, name]) => <button type="button" key={id || 'all'} aria-pressed={on.pack === id} onClick={() => on.pack !== id && usePack(id)}><span>{icon}</span><b>{name}</b></button>)}
  </div>;
  const packLinkBox = id => <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
    <div style={{ display: 'flex', gap: 8 }}>
      <TextField value={st.packLink} onChange={e => { const v = e.target.value; setSt(s => ({ ...s, packLink: v, packErr: '', packMsg: '' })); }} onKeyDown={e => e.key === 'Enter' && addToPack(id, st.packLink)} placeholder="Paste a video, playlist or creator link…" style={{ flex: 1 }} />
      <Button variant="go" shape="rounded" size="lg" disabled={st.packAdding} onClick={() => addToPack(id, st.packLink)}>{st.packAdding ? '…' : 'Add'}</Button>
    </div>
    {(st.packErr || st.packMsg) && <div role="status" style={{ fontSize: 12, fontWeight: 700, color: st.packErr ? 'var(--accent-text-deep)' : T.muted }}>{[st.packMsg, st.packErr].filter(Boolean).join(' ')}</div>}
  </div>;
  const ico = d => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>;
  const tabs = [
    { key: 'today', label: 'Today', icon: ico(<React.Fragment><rect x="3" y="5" width="18" height="14" rx="3" /><path d="M10 9.5v5l4.5-2.5z" fill="currentColor" stroke="none" /></React.Fragment>) },
    { key: 'essentials', label: 'VIP', icon: ico(<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" />) },
    { key: 'channels', label: 'Channels', icon: ico(<React.Fragment><path d="M4 6h16M4 12h16M4 18h10" /></React.Fragment>) },
    { key: 'saved', label: 'Saved', icon: ico(<path d="M12 20s-7.5-4.6-7.5-10.2A4.2 4.2 0 0 1 12 7.2a4.2 4.2 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z" />) },
    { key: 'stats', label: 'Stats', icon: ico(<React.Fragment><path d="M5 20V11M12 20V5M19 20v-6" /></React.Fragment>) },
    { key: 'settings', label: 'Settings', icon: ico(<React.Fragment><circle cx="12" cy="12" r="3" /><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" /></React.Fragment>) }
  ];
  return (
    <div data-theme={st.theme} className="st-frame st-app" style={{ background: 'var(--surface-app)', display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative', fontFamily: T.body }}>
      {(st.screen === 'home' || pack) && <div className="st-packbar" data-screen-label="Pack bar">
        <div className="st-packname"><b>{pack ? pack.icon + ' ' + packName(pack) : 'All videos'}</b>{pack && packUntil ? <span> {packUntil}</span> : null}</div>
        {st.screen === 'home' && <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
          {st.packs.some(p => p.id === LIFT) && on.pack !== LIFT && <button type="button" onClick={() => usePack(LIFT)}>I'm feeling dull</button>}
          <button type="button" aria-pressed={st.tab === 'packs'} onClick={() => setSt(s => ({ ...s, tab: 'packs' }))}>Packs</button>
        </div>}
      </div>}
      {st.screen === 'home' && <div className="st-home" data-screen-label="Home">
        <div className="st-head" style={{ padding: '24px 24px 0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          {TH.sign === 'plaza' && <React.Fragment>
            <div style={{ background: '#1E6B4F', border: '2px solid #F5F1E8', borderRadius: 10, padding: '7px 12px', color: '#fff' }}>
              <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.12em', whiteSpace: 'nowrap' }}>SCREEN TOLL PLAZA</div>
              <div style={{ fontSize: 17, fontWeight: 800, whiteSpace: 'nowrap' }}>{headerByTab[st.tab]} ⟶</div>
            </div>
            <div style={{ background: '#000', border: '1px solid #2E2A22', borderRadius: 10, padding: '8px 12px', textAlign: 'right' }}>
              <div style={{ fontFamily: 'monospace', fontSize: 10, fontWeight: 700, color: '#A39C8A', letterSpacing: '0.1em' }}>TOLL BALANCE</div>
              <div style={{ fontFamily: 'monospace', fontSize: 15, fontWeight: 800, color: '#F0B429', textShadow: '0 0 8px rgba(240,180,41,.6)', whiteSpace: 'nowrap' }}>{minutesLeft} MIN LEFT</div>
            </div>
          </React.Fragment>}
          {TH.sign === 'booth' && <React.Fragment>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
              <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.14em', color: 'var(--accent-text)', whiteSpace: 'nowrap' }}>SCREEN TOLL · BOOTH Nº 1</div>
              <div style={{ fontSize: 22, fontWeight: 800, color: T.strong, whiteSpace: 'nowrap' }}>{headerByTab[st.tab]}</div>
            </div>
            <div style={{ border: '2px dashed var(--accent-text)', borderRadius: 10, padding: '6px 12px', textAlign: 'center', flexShrink: 0 }}>
              <div style={{ fontSize: 9, fontWeight: 800, color: T.muted, letterSpacing: '0.08em' }}>BALANCE</div>
              <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--accent-text-deep)', whiteSpace: 'nowrap' }}>{minutesLeft} min left</div>
            </div>
          </React.Fragment>}
          {TH.sign === 'plain' && <React.Fragment>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--accent-text)' }}>Screen Toll</div>
              <div style={{ fontSize: 22, fontWeight: 800, color: T.strong }}>{headerByTab[st.tab]}</div>
            </div>
            <BudgetPill label={minutesLeft + ' min left'} />
          </React.Fragment>}
        </div>
        <div className="st-main st-scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
          {pack && ['essentials', 'channels'].includes(st.tab) && <div style={{ padding: '18px 24px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <InfoBanner dot={false}>{'Your ' + packName(pack) + ' pack is on, so only its videos are shown.'}</InfoBanner>
            <Button shape="rounded" size="lg" block onClick={() => setSt(s => ({ ...s, tab: 'today' }))}>{'Go to ' + packName(pack)}</Button>
            <Button variant="secondary" shape="rounded" size="lg" block onClick={() => { const t = st.tab; usePack(null); setSt(s => ({ ...s, tab: t })); }}>Show all videos</Button>
          </div>}
          {pack && st.tab === 'today' && <div data-screen-label="Pack">
            <div style={{ padding: '6px 24px 0', fontSize: 14, color: T.muted, fontWeight: 600 }}>{'Only your ' + packName(pack) + ' pack' + (packVids.length ? ': ' + packVids.length + ' new video' + (packVids.length === 1 ? '' : 's') : '') + '.' + (savedCount ? ' ' + savedCount + ' more in Saved.' : '')}</div>
            <div style={{ padding: '18px 24px 24px', display: 'flex', flexDirection: 'column', gap: 18 }}>
              {packTiles}
              {packLinkBox(pack.id)}
              {st.notice && <div role="status" onClick={() => setSt(s => ({ ...s, notice: '' }))} style={{ cursor: 'pointer' }}><InfoBanner dot={false}>{st.notice} <b>✕</b></InfoBanner></div>}
              {isLocked && <InfoBanner tone="accent" dot={false}>Today's minutes are used up. Free videos stay open; the rest open again at midnight.</InfoBanner>}
              {packLoad.busy && <InfoBanner dot={false}>Looking for videos…</InfoBanner>}
              {packLoad.err && <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}><InfoBanner tone="accent" dot={false}>{"Couldn't get everything for this pack. " + packLoad.err}</InfoBanner><Button variant="secondary" shape="rounded" size="sm" onClick={loadPack}>Try again</Button></div>}
              {!packLoad.busy && !packLoad.err && !packVids.length && <InfoBanner dot={false}>Nothing new in this pack right now. Under Packs you can give it search words, playlists or creators to follow.</InfoBanner>}
              <div className="st-cards">
              {packVids.slice(0, st.packShown).map(v => <VideoCard key={v.id} title={v.title} channel={v.channel} link={v.url} thumb={v.thumb}
                badge={v.from === 'found' ? 'Found by your search words' : v.from === 'playlist' ? 'From your playlist' : 'From a creator you follow'}
                {...toll(v)}
                actions={[{ label: '♡ Save', onClick: () => saveTo(v, 'pack:' + pack.id) }, { label: 'Remove', faint: true, onClick: () => hideFromPack(v) }]} />)}
              </div>
              {packVids.length > st.packShown && <Button variant="secondary" shape="rounded" size="lg" block onClick={() => setSt(s => ({ ...s, packShown: s.packShown + 10 }))}>Show 10 more</Button>}
              <Button variant="secondary" shape="rounded" size="lg" block onClick={() => usePack(null)}>Show all videos</Button>
            </div>
          </div>}
          {st.tab === 'packs' && <div data-screen-label="Packs">
            <div style={{ padding: '6px 24px 0', fontSize: 14, color: T.muted, fontWeight: 600 }}>Choose what you watch by mood, not by scrolling.</div>
            <div style={{ padding: '18px 24px 24px', display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div className="st-panel">
                <h3>Switch now</h3>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {st.packs.map(p => <Chip key={p.id} label={p.icon + ' ' + packName(p)} selected={on.pack === p.id} onClick={() => usePack(p.id)} />)}
                  <Chip label="All videos" selected={!on.pack} onClick={() => usePack(null)} />
                </div>
                <p>{on.by === 'hand' ? 'Chosen by you' + (on.until ? ', ' + packUntil + '. Then the schedule takes over.' : '.') : on.by === 'schedule' ? 'Chosen by the schedule, ' + packUntil + '.' : st.packAuto ? 'Nothing is scheduled right now.' : 'The schedule is off.'}</p>
                {on.by === 'hand' && st.packAuto && <Button variant="secondary" shape="rounded" size="sm" onClick={() => { setNow(Date.now()); setSt(s => ({ ...s, packPick: null })); }}>Back to the schedule</Button>}
              </div>
              <div className="st-panel">
                <h3>Your packs</h3>
                {st.packs.map(p => { const mine = st.packItems.filter(x => x.pack === p.id), vids = mine.filter(x => x.vid), open = st.packOpen === p.id; return <div key={p.id} className="st-packrow">
                  <button type="button" aria-expanded={open} onClick={() => openPack(p)} className="st-packhead"><span>{p.icon} {packName(p)}</span><small>{vids.length} saved {open ? '▲' : '▼'}</small></button>
                  {open && <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 14 }}>
                    <label><span>Name</span><TextField value={p.name} onChange={e => { const name = e.target.value.slice(0, 30); editPack(p.id, { name }); }} placeholder="Pack name" /></label>
                    <label><span>Search words, separated by commas</span><TextField value={st.packWords} onChange={e => { const w = e.target.value; setSt(s => ({ ...s, packWords: w })); }} onKeyDown={e => e.key === 'Enter' && editPack(p.id, { words: st.packWords.trim() })} placeholder="for example: workout motivation" /></label>
                    {st.packWords.trim() !== (p.words || '') && <Button variant="go" shape="rounded" size="md" onClick={() => editPack(p.id, { words: st.packWords.trim() })}>Save search words</Button>}
                    <p>New videos show in Today, updated once a day: first from playlists and creators you add, then from the search words. Leave the words empty to skip the search. Videos you save go to the Saved tab.</p>
                    {packLinkBox(p.id)}
                    {st.channels.length > 0 && <React.Fragment><h4>Creators from your Channels tab</h4><div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{st.channels.map(c => { const x = c.cid && mine.find(y => y.pid === 'UU' + c.cid.slice(2)); return <Chip key={c.url} label={(x ? '✓ ' : '+ ') + c.name} selected={!!x} onClick={() => x ? dropPackItem(x) : !st.packAdding && addToPack(p.id, c.cid ? 'https://www.youtube.com/channel/' + c.cid : c.url)} />; })}</div></React.Fragment>}
                    {mine.length > 0 && <h4>In this pack</h4>}
                    {mine.map(x => <div key={packItemKey(x)} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontSize: 14, fontWeight: 700, color: T.strong, overflowWrap: 'anywhere' }}>{x.title}</div><div style={{ fontSize: 12, fontWeight: 600, color: T.muted }}>{x.creator ? 'Creator' : x.pid ? 'Playlist' + (x.count ? ' · ' + x.count + ' videos' : '') : x.channel}</div></div>
                      <Button variant="secondary" shape="rounded" size="sm" onClick={() => dropPackItem(x)}>Remove</Button>
                    </div>)}
                    {st.packHidden.some(k => k.startsWith(p.id + ':')) && <Button variant="secondary" shape="rounded" size="sm" onClick={() => setSt(s => ({ ...s, packHidden: s.packHidden.filter(k => !k.startsWith(p.id + ':')) }))}>Bring back removed videos</Button>}
                    <Button variant="secondary" shape="rounded" size="sm" onClick={() => dropPack(p)}>{vids.length ? 'Delete this pack and its ' + vids.length + ' saved' : 'Delete this pack'}</Button>
                  </div>}
                </div>; })}
                <Button variant="go" shape="rounded" size="md" onClick={addPack}>+ New pack</Button>
              </div>
              <div className="st-panel">
                <h3>Schedule <small>Japan time</small></h3>
                <div style={{ display: 'flex', gap: 8 }}><Chip label="Automatic on" selected={st.packAuto} onClick={() => !st.packAuto && setAuto(true)} /><Chip label="Off" selected={!st.packAuto} onClick={() => st.packAuto && setAuto(false)} /></div>
                <p>{st.packAuto ? 'Packs switch on by themselves at these times.' : 'Packs change only when you choose one.'}</p>
                {st.packTimes.map(t => <div key={t.id} className="st-slot">
                  <select aria-label="Pack" value={st.packs.some(p => p.id === t.pack) ? t.pack : ''} onChange={e => { const v = e.target.value; editTime(t.id, { pack: v }); }}>
                    {!st.packs.some(p => p.id === t.pack) && <option value="">Choose a pack</option>}{st.packs.map(p => <option key={p.id} value={p.id}>{p.icon + ' ' + packName(p)}</option>)}
                  </select>
                  <div className="st-days">{[1, 2, 3, 4, 5, 6, 0].map(d => { const has = t.days.includes(d), nm = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]; return <button type="button" key={d} aria-label={nm} aria-pressed={has} onClick={() => editTime(t.id, { days: has ? t.days.filter(x => x !== d) : [...t.days, d].sort() })}>{nm.slice(0, 2)}</button>; })}</div>
                  <div className="st-times"><input type="time" aria-label="From" value={t.from} onChange={e => { const v = e.target.value; if (v) editTime(t.id, { from: v }); }} /><span>to</span><input type="time" aria-label="To" value={t.to} onChange={e => { const v = e.target.value; if (v) editTime(t.id, { to: v }); }} /></div>
                  {(!t.days.length || t.from >= t.to) && <p>{!t.days.length ? 'Pick at least one day.' : t.from === t.to ? 'Start and end are the same, so this never switches on.' : 'Ends the next day.'}</p>}
                  <Button variant="secondary" shape="rounded" size="sm" onClick={() => setSt(s => ({ ...s, packTimes: s.packTimes.filter(x => x.id !== t.id), undo: { id: Date.now(), label: 'Removed a time', back: { packTimes: [t] } } }))}>Remove this time</Button>
                </div>)}
                {st.packs.length > 0 && <Button variant="go" shape="rounded" size="md" onClick={addTime}>+ Add a time</Button>}
              </div>
            </div>
          </div>}
          {!pack && st.tab === 'today' && <div>
            <div style={{ padding: '6px 24px 0', fontSize: 14, color: T.muted, fontWeight: 600 }}>{st.queue.length ? st.queue.length + " picks in your queue. That's the whole feed." : 'Your queue is empty — paste a video you actually want.'}</div>
            <div style={{ padding: '4px 24px 0', fontSize: 12, color: T.muted, fontWeight: 700 }}>{todayLabel} · resets at midnight</div>
            <div style={{ padding: '18px 24px 24px', display: 'flex', flexDirection: 'column', gap: 18 }}>
              {!st.openPlaylist && packTiles}
              {st.openPlaylist && (() => { const pl = st.playlists.find(p => p.id === st.openPlaylist); return pl ? <React.Fragment>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <BackBtn label="Back to your queue" onClick={() => setSt(s => ({ ...s, openPlaylist: null }))} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 15, fontWeight: 800, color: T.strong, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>▶ {pl.title}</div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: T.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{pl.channel ? pl.channel + ' · ' : ''}{pl.count} videos{(pl.newVids || []).length ? ' · ' + pl.newVids.length + ' new' : ''}</div>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: T.muted }}>{st.plBusy[pl.id] ? 'Updating from YouTube…' : pl.refreshedOn === st.day ? 'Updated today · refreshes once a day' : pl.refreshedOn ? 'Last updated ' + pl.refreshedOn : 'Refreshes once a day when you open the app'}</div>
                  <Button variant="secondary" shape="rounded" size="sm" disabled={!st.apiKey || !!st.plBusy[pl.id]} onClick={() => refreshPlaylists(pl.id)}>↻ Refresh</Button>
                </div>
                {pl.err && !st.plBusy[pl.id] && <InfoBanner tone="accent" dot={false}>Couldn't update this playlist: {pl.err} The videos below are from the last update.</InfoBanner>}
                {pl.more && <InfoBanner dot={false}>Showing the first {pl.count} videos of this playlist.</InfoBanner>}
                {isLocked && <InfoBanner tone="accent" dot={false}>Today's toll is paid. Free videos stay open; the rest open again at midnight.</InfoBanner>}
                <div className="st-cards">
                {pl.items.map(v => <VideoCard key={v.id} title={v.title} channel={v.channel} link={v.url} thumb={v.thumb}
                  badge={(pl.newVids || []).includes(v.vid) ? 'New today' : undefined}
                  {...toll(v)}
                  actions={[{ label: st.queue.some(q => q.vid === v.vid) ? 'In queue ✓' : '+ Add to queue', onClick: () => setSt(s => s.queue.some(q => q.vid === v.vid) ? s : { ...s, queue: [{ ...v, id: Date.now() }, ...s.queue] }) }, { label: savedOf(v) ? '♥ Saved' : '♡ Save', onClick: () => openFav(v) }]} />)}
                </div>
              </React.Fragment> : null; })()}
              {!st.openPlaylist && <React.Fragment>
              {TH.stripes && <Stripe h={7} />}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <TextField value={st.videoInput} onChange={e => setSt(s => ({ ...s, videoInput: e.target.value, addErr: '' }))} onKeyDown={e => e.key === 'Enter' && addVideo()} placeholder="Paste a video or playlist link…" style={{ flex: 1 }} />
                  <Button variant="go" shape="rounded" size="lg" disabled={st.adding} onClick={addVideo}>{st.adding ? '…' : 'Add'}</Button>
                </div>
                {st.addErr && <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent-text-deep)' }}>{st.addErr}</div>}
              </div>
              {st.playlists.length > 0 && <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                {st.playlists.map(p => <Tile key={p.id} icon="▶" title={p.title} sub={st.plBusy[p.id] ? 'Updating…' : 'Playlist · ' + p.count + ' videos' + ((p.newVids || []).length ? ' · ' + p.newVids.length + ' new' : '')} moreLabel={'Options for ' + p.title}
                  onOpen={() => setSt(s => ({ ...s, openPlaylist: p.id }))}
                  onMore={() => setSt(s => ({ ...s, plOpen: true, plTarget: p.id, plInput: 'https://www.youtube.com/playlist?list=' + p.id }))} />)}
              </div>}
              {freshOpen.length > 0 && <button type="button" onClick={() => setSt(s => ({ ...s, tab: 'channels', openFolder: null }))} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, minHeight: 48, padding: '10px 16px', borderRadius: 16, background: 'var(--surface-card)', boxShadow: 'var(--shadow-rest)', fontSize: 14, fontWeight: 800, color: T.strong }}>
                <span>📺 {freshOpen.length} new from your channels</span><span style={{ color: 'var(--accent-text)', whiteSpace: 'nowrap' }}>Pick →</span>
              </button>}
              {st.notice && <div role="status" onClick={() => setSt(s => ({ ...s, notice: '' }))} style={{ cursor: 'pointer' }}><InfoBanner dot={false}>{st.notice} <b>✕</b></InfoBanner></div>}
              {isLocked && <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <InfoBanner tone="accent" dot={false}>{TH.sign === 'plain' ? 'Toll paid for today — the queue unlocks at midnight. ★ VIP Lane and free videos stay open.' : '■ LANE CLOSED ■ — toll paid for today; the queue reopens at midnight. ★ VIP Lane and free videos stay open.'}</InfoBanner>
                {st.essentials.length > 0 && <Button variant="secondary" shape="rounded" size="lg" block onClick={() => setSt(s => ({ ...s, tab: 'essentials' }))}>Go to ★ VIP Lane</Button>}
              </div>}
              <div className="st-cards">
              {st.queue.map(v => <VideoCard key={v.id} title={v.title} channel={v.channel} link={v.url} thumb={v.thumb}
                badge={[v.auto && 'New from your channels', v.downloaded && '⬇ On your device'].filter(Boolean).join(' · ') || undefined}
                {...toll(v)}
                actions={[{ label: '✓ Watched', onClick: () => markWatched(v) }, { label: v.downloaded ? '⬇ Downloaded ✓' : '⬇ Mark downloaded', onClick: () => toggleDl(v.id, 'queue') }, { label: '★ Move to VIP Lane', onClick: () => setSt(s => ({ ...s, essOpen: true, essPendingId: v.id, essReason: '' })) }, { label: savedOf(v) ? '♥ Saved' : '♡ Save', onClick: () => openFav(v) }, { label: 'Remove', faint: true, onClick: () => removeQueued(v) }]} />)}
              </div>
              {TH.stripes && <div style={{ background: 'var(--surface-card)', borderRadius: 16, padding: '12px 16px', boxShadow: 'var(--shadow-rest)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 11, fontWeight: 800, color: T.muted }}><span style={{ whiteSpace: 'nowrap' }}>TOLL METER</span><span style={{ whiteSpace: 'nowrap' }}>{Math.floor(st.usedSec / 60)} / {Math.round(budgetSec / 60)} MIN USED</span></div>
                <div style={{ height: 12, borderRadius: 6, background: 'var(--track)', overflow: 'hidden' }}><Stripe h={12} style={{ width: Math.max(3, st.usedSec / budgetSec * 100) + '%', borderRadius: 0 }} /></div>
              </div>}
              {st.queue.length > 0 && <InfoBanner>After each video you watch to the end: a {BREAK_MIN}-minute {TH.gate === 'none' ? 'water break' : 'rest-area stop'}. Screen locks, you sip. Deal?</InfoBanner>}
              </React.Fragment>}
            </div>
          </div>}
          {!pack && st.tab === 'essentials' && <div>
            <div style={{ padding: '6px 24px 0', fontSize: 14, color: T.muted, fontWeight: 600 }}>Unlimited replays, no toll — only videos that earn the lane.</div>
            <div style={{ padding: '18px 24px 24px', display: 'flex', flexDirection: 'column', gap: 18 }}>
              {st.essentials.length > 0 && <div className="st-cards">
              {st.essentials.map(v => <VideoCard key={v.id} title={v.title} channel={v.channel} link={v.url} thumb={v.thumb}
                badge={'★ VIP · unlimited' + (v.downloaded ? ' · ⬇ on device' : '')} actionLabel={TH.vipWatch} costLabel="Rides free — doesn't touch your budget"
                actions={[{ label: v.downloaded ? '⬇ Downloaded ✓' : '⬇ Mark downloaded', onClick: () => toggleDl(v.id, 'essentials') }, { label: savedOf(v) ? '♥ Saved' : '♡ Save', onClick: () => openFav(v) }, { label: 'Remove', faint: true, onClick: () => removeItem('essentials', q => q.id === v.id, 'Removed ' + v.title) }]}
                onAction={() => startEssential(v.id)} />)}
              </div>}
              {st.essentials.length === 0 && <InfoBanner dot={false}>The VIP Lane is empty. On the Today tab, tap "★ Move to VIP Lane" under a video — after a lot of thinking.</InfoBanner>}
              {st.essentials.length > 0 && <InfoBanner dot={false}>These play free of the toll — even after the daily lock. Add sparingly.</InfoBanner>}
            </div>
          </div>}
          {!pack && st.tab === 'channels' && <div>
            <div style={{ padding: '6px 24px 0', fontSize: 14, color: T.muted, fontWeight: 600 }}>Only channels you chose. No trending, no rabbit holes.</div>
            <div style={{ padding: '18px 24px 24px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <TextField value={st.channelInput} onChange={e => setSt(s => ({ ...s, channelInput: e.target.value }))} onKeyDown={e => e.key === 'Enter' && addChannel()} placeholder="Paste a link to the channel, or to one of its videos…" style={{ flex: 1 }} />
                <Button variant="go" shape="rounded" size="lg" onClick={addChannel}>Add</Button>
              </div>
              {!st.openFolder && st.channels.length > 0 && <div style={{ background: 'var(--surface-card)', borderRadius: 18, padding: 16, display: 'flex', flexDirection: 'column', gap: 12, boxShadow: 'var(--shadow-rest)' }} data-screen-label="New from your channels">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 15, fontWeight: 800, color: T.strong }}>New from your channels{st.fresh.length ? ' · ' + st.fresh.length : ''}</div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: T.muted, lineHeight: 1.5 }}>{!st.apiKey ? "YouTube access isn't set up yet. See Settings." : st.checking ? 'Checking ' + st.channels.length + ' channel' + (st.channels.length === 1 ? '' : 's') + '…' : (st.freshOn === st.day ? 'Checked today' : st.freshOn ? 'Last checked ' + st.freshOn : 'Not checked yet') + ' · last ' + FRESH_DAYS + ' days'}</div>
                  </div>
                  <Button variant="secondary" shape="rounded" size="sm" disabled={!st.apiKey || st.checking} onClick={checkChannels}>{st.checking ? '…' : '↻ Check now'}</Button>
                </div>
                {st.apiKey && <div style={{ fontSize: 12, fontWeight: 600, color: T.muted, lineHeight: 1.5 }}>The newest ones go into your queue by themselves, with no more than {AUTO_MAX} of them waiting there at a time. Pick from the rest here.{st.autoAdded ? ' Just added ' + st.autoAdded + ' to your queue.' : ''}</div>}
                {st.freshErrs.length > 0 && <InfoBanner tone="accent" dot={false}>{"Couldn't check " + st.freshErrs.length + ' channel' + (st.freshErrs.length === 1 ? '' : 's') + ': ' + st.freshErrs.slice(0, 3).map(e => e.name + ' (' + e.msg + ')').join('; ') + (st.freshErrs.length > 3 ? '; and ' + (st.freshErrs.length - 3) + ' more' : '')}</InfoBanner>}
                {st.apiKey && !st.checking && st.freshOn && st.fresh.length === 0 && <div style={{ fontSize: 13, fontWeight: 600, color: T.muted }}>{freshSummary}</div>}
                {(st.freshAll ? st.fresh : st.fresh.slice(0, 5)).map(v => { const inQ = st.queue.some(q => q.vid === v.vid) || st.freshHidden.includes(v.vid); return <div key={v.id} style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  <a href={v.url} target="_blank" rel="noreferrer" aria-label={'Open ' + v.title + ' on YouTube'} style={{ flexShrink: 0 }}><img src={v.thumb} alt="" loading="lazy" style={{ width: 112, height: 63, objectFit: 'cover', borderRadius: 10, display: 'block', background: 'var(--surface-thumb)' }} /></a>
                  <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <div style={{ fontSize: 14, fontWeight: 800, color: T.strong, lineHeight: 1.3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{v.title}</div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: T.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{v.channel}{v.published ? ' · ' + ago(v.published) : ''}</div>
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                      <Button variant={inQ ? 'secondary' : 'go'} shape="rounded" size="sm" disabled={inQ} onClick={() => queueFresh(v)}>{inQ ? 'Added ✓' : '+ Add to queue'}</Button>
                      <button type="button" onClick={() => openFav(v)} style={{ minHeight: 44, padding: '0 10px', fontSize: 13, fontWeight: 800, color: savedOf(v) ? 'var(--accent-text)' : 'var(--text-muted)' }}>{savedOf(v) ? '♥ Saved' : '♡ Save'}</button>
                      {!inQ && <button type="button" onClick={() => hideFresh(v)} style={{ minHeight: 44, padding: '0 10px', fontSize: 13, fontWeight: 800, color: 'var(--text-muted)', textDecoration: 'underline', textUnderlineOffset: 3 }}>Hide</button>}
                    </div>
                  </div>
                </div>; })}
                {st.fresh.length > 5 && <Button variant="secondary" shape="rounded" size="sm" onClick={() => setSt(s => ({ ...s, freshAll: !s.freshAll }))}>{st.freshAll ? 'Show fewer' : 'Show all ' + st.fresh.length}</Button>}
              </div>}
              {!st.openFolder && <React.Fragment>
                {folders.length > 0 && <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  {folders.map(f => { const n = st.channels.filter(c => c.folder === f).length; return <Tile key={f} icon={fIcon(f)} title={f} sub={n + ' channel' + (n === 1 ? '' : 's')} moreLabel={'Change the icon for ' + f}
                    onOpen={() => setSt(s => ({ ...s, openFolder: f }))}
                    onMore={() => setSt(s => ({ ...s, iconOpen: true, iconTarget: f }))} />; })}
                </div>}
                {folders.length > 0 && looseChannels.length > 0 && <div style={{ fontSize: 14, fontWeight: 800, color: T.strong, padding: '4px 2px 0' }}>Unsorted <span style={{ fontSize: 12, fontWeight: 700, color: T.muted }}>{looseChannels.length}</span></div>}
                {looseChannels.map(renderChannel)}
              </React.Fragment>}
              {st.openFolder && <React.Fragment>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <BackBtn label="Back to all channels" onClick={() => setSt(s => ({ ...s, openFolder: null }))} />
                  <div style={{ fontSize: 16, fontWeight: 800, color: T.strong, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{fIcon(st.openFolder)} {st.openFolder}</div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: T.muted }}>{st.channels.filter(c => c.folder === st.openFolder).length}</div>
                </div>
                {st.channels.filter(c => c.folder === st.openFolder).map(renderChannel)}
                {st.channels.filter(c => c.folder === st.openFolder).length === 0 && <InfoBanner dot={false}>Folder's empty now — head back and file some channels into it.</InfoBanner>}
              </React.Fragment>}
            </div>
          </div>}
          {st.tab === 'settings' && <div>
            <div style={{ padding: '6px 24px 0', fontSize: 14, color: T.muted, fontWeight: 600 }}>The booth's back office.</div>
            <div style={{ padding: '18px 24px 24px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ background: 'var(--surface-card)', borderRadius: 18, padding: 16, display: 'flex', flexDirection: 'column', gap: 10, boxShadow: 'var(--shadow-rest)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ fontSize: 14, fontWeight: 800, color: T.strong }}>Account</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontFamily: 'monospace', fontSize: 10, fontWeight: 800, letterSpacing: '0.08em', color: sync === 'error' ? '#E06B4F' : sync === 'synced' ? 'var(--calm-text)' : 'var(--text-muted)' }}>
                    <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'currentColor', animation: sync === 'saving' || sync === 'loading' ? 'blinkLed 1.2s infinite' : 'none' }}></span>
                    {sync === 'error' ? 'SYNC FAILED' : sync === 'synced' ? 'SYNCED' : sync === 'saving' ? 'SAVING…' : 'LOADING…'}
                  </div>
                </div>
                <div style={{ fontSize: 12, fontWeight: 600, color: T.muted, lineHeight: 1.5, wordBreak: 'break-all' }}>Signed in as {session.user.email}{access && access.role ? ' · ' + access.role : ''}. Your queue, VIP Lane, channels and history live in your Supabase account — open this app anywhere and sign in to find them.</div>
                <Button variant="secondary" shape="rounded" size="lg" onClick={leaveLane}>Sign out</Button>
              </div>
              {(() => { const cur = { ...LIMITS, ...(st.limits || {}) }, next = st.limitsNext ? { ...LIMITS, ...st.limitsNext } : cur;
                const cats = [['shorts', '📱 Shorts, in any pack'], ...st.packs.map(p => ['pack:' + p.id, p.icon + ' ' + packName(p)]), ['other', '🎬 Everything else']];
                const edit = fn => setSt(s => { const was = { ...LIMITS, ...(s.limits || {}) }, base = { ...was, ...(s.limitsNext || {}) }, nx = { ...base, ...fn(base) }; const same = ['wdMin', 'weMin'].every(x => nx[x] === was[x]) && cats.every(([k]) => tollOf(nx, k) === tollOf(was, k)); return { ...s, limitsNext: same ? null : { ...nx, from: s.day } }; });
                const bump = (k, d, lo, hi) => edit(b => ({ [k]: Math.min(hi, Math.max(lo, b[k] + d)) }));
                const step = (k, d, lo, hi, text, what) => <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <Button variant="secondary" shape="rounded" size="sm" onClick={() => bump(k, -d, lo, hi)} ariaLabel={'Fewer ' + what}>−</Button>
                  <div style={{ minWidth: 68, textAlign: 'center', fontSize: 14, fontWeight: 800, color: T.strong, whiteSpace: 'nowrap' }}>{text}</div>
                  <Button variant="secondary" shape="rounded" size="sm" onClick={() => bump(k, d, lo, hi)} ariaLabel={'More ' + what}>+</Button>
                </div>;
                const row = (label, mk) => <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: T.muted }}>{label}</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' }}>{step(mk, 15, 15, 240, next[mk] + ' min', 'minutes')}</div>
                </div>;
                return <React.Fragment><div style={{ background: 'var(--surface-card)', borderRadius: 18, padding: 16, display: 'flex', flexDirection: 'column', gap: 12, boxShadow: 'var(--shadow-rest)' }} data-screen-label="Daily toll">
                  <div style={{ fontSize: 14, fontWeight: 800, color: T.strong }}>Your daily toll</div>
                  {row('Mon – Fri', 'wdMin')}
                  {row('Sat & Sun', 'weMin')}
                  <div style={{ fontSize: 12, fontWeight: 600, color: T.muted, lineHeight: 1.5 }}>{st.limitsNext ? 'Changes start tomorrow. Today stays at ' + lim.min + ' min, any number of videos.' : 'Today: ' + lim.min + ' min, any number of videos. Changes start the next day.'}</div>
                </div>
                <div className="st-panel" data-screen-label="Toll by category">
                  <h3>Toll by category</h3>
                  <p>Choose what uses up your minutes. Free videos also skip the {BREAK_MIN}-minute break and stay open after your minutes run out.</p>
                  {cats.map(([k, name]) => { const now = tollOf(cur, k), then = tollOf(next, k), say = v => v === 1 ? 'Full' : v ? 'Half' : 'Free'; return <div key={k} role="group" aria-label={'Toll for ' + name} className="st-tollrow">
                    <div>{name}{now !== then && <small> {say(now)} today, {say(then)} from tomorrow</small>}</div>
                    <div style={{ display: 'flex', gap: 6 }}>{[1, 0.5, 0].map(v => <Chip key={v} label={say(v)} selected={then === v} onClick={() => edit(b => ({ tolls: { ...(b.tolls || {}), [k]: v } }))} />)}</div>
                  </div>; })}
                  <p>Changes start the next day, like your daily minutes. VIP videos are always free.</p>
                </div></React.Fragment>; })()}
              <div style={{ background: 'var(--surface-card)', borderRadius: 18, padding: 16, display: 'flex', flexDirection: 'column', gap: 10, boxShadow: 'var(--shadow-rest)' }}>
                <div style={{ fontSize: 14, fontWeight: 800, color: T.strong }}>App theme</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {Object.entries(THEMES).map(([k, t]) => <Chip key={k} label={t.label} selected={st.theme === k} onClick={() => setSt(s => ({ ...s, theme: k }))} />)}
                </div>
              </div>
              <div style={{ background: 'var(--surface-card)', borderRadius: 18, padding: 16, display: 'flex', flexDirection: 'column', gap: 10, boxShadow: 'var(--shadow-rest)' }}>
                <div style={{ fontSize: 14, fontWeight: 800, color: T.strong }}>YouTube access (for playlists and channels)</div>
                {CFG.YOUTUBE_API_KEY ? <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent-text)', lineHeight: 1.5 }}>Set up ✓ Saved playlists refresh once a day, and your channels are checked for new videos when you open the app.</div> : <React.Fragment>
                  <div style={{ fontSize: 12, fontWeight: 600, color: T.muted, lineHeight: 1.5 }}>YouTube lets the app read playlists and channels with a free access key from Google: console.cloud.google.com → new project → turn on “YouTube Data API v3” → Credentials → Create API key. Put it in config.js to use it on every device, or paste it here for this device only.</div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <TextField value={st.keyInput} onChange={e => setSt(s => ({ ...s, keyInput: e.target.value }))} placeholder="AIza…" style={{ flex: 1 }} />
                    <Button variant="go" shape="rounded" size="lg" disabled={!st.keyInput.trim()} onClick={() => setSt(s => ({ ...s, apiKey: s.keyInput.trim(), keyInput: '' }))}>Save</Button>
                  </div>
                  {st.apiKey && <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent-text)' }}>Saved ✓ Now you can paste playlist links on the Today tab.</div>}
                </React.Fragment>}
              </div>
              <InfoBanner dot={false}>YouTube offers no way for apps to read the downloads inside its own app — mark those videos yourself with “⬇ Mark downloaded” on any card.</InfoBanner>
            </div>
          </div>}
          {st.tab === 'saved' && <div data-screen-label="Saved">
            <div style={{ padding: '6px 24px 0', fontSize: 14, color: T.muted, fontWeight: 600 }}>{pack ? 'Only your ' + packName(pack) + ' pack: ' + savedCount + ' saved.' : savedCount ? savedCount + ' saved. New videos are in Today.' : 'Videos you save are kept here, under your pack names.'}</div>
            <div style={{ padding: '18px 24px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <TextField value={st.favInput} onChange={e => setSt(s => ({ ...s, favInput: e.target.value, favErr: '' }))} onKeyDown={e => e.key === 'Enter' && addFavLink()} placeholder="Paste a video link to save…" style={{ flex: 1 }} />
                <Button variant="go" shape="rounded" size="lg" disabled={!st.favInput.trim() || st.favAdding} onClick={addFavLink}>{st.favAdding ? '…' : 'Save'}</Button>
              </div>
              {st.favErr && <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--accent-text)' }}>{st.favErr}</div>}
              {st.notice && <div role="status" onClick={() => setSt(s => ({ ...s, notice: '' }))} style={{ cursor: 'pointer' }}><InfoBanner dot={false}>{st.notice} <b>✕</b></InfoBanner></div>}
              {!pack && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {[{ key: 'All', icon: '', n: savedCount }, ...groups.map(g => ({ ...g, n: g.items.length }))].map(g => <Chip key={g.key} label={g.icon + (g.key === 'All' ? 'All' : catName(g.key)) + ' · ' + g.n} selected={savedFilter === g.key} onClick={() => setSt(s => ({ ...s, favFilter: g.key }))} />)}
              </div>}
              {!shownFavs.length && <InfoBanner dot={false}>Nothing saved here yet. Tap ♡ Save on a video in Today, or paste a link above.</InfoBanner>}
              {shownFavs.length > 0 && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button variant="secondary" shape="rounded" size="sm" onClick={copyFavs}>⧉ Copy {shownFavs.length} link{shownFavs.length === 1 ? '' : 's'}</Button>
                <Button variant="secondary" shape="rounded" size="sm" onClick={downloadFavs}>⬇ Download as spreadsheet</Button>
              </div>}
              {st.favMsg && <div role="status" style={{ fontSize: 13, fontWeight: 700, color: 'var(--accent-text)' }}>{st.favMsg}</div>}
              {shownGroups.filter(g => g.items.length).map(g => <div key={g.key} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 15, fontWeight: 800, color: T.strong, padding: '6px 2px 0' }}>{g.icon}{catName(g.key)} <span style={{ fontSize: 12, fontWeight: 700, color: T.muted }}>{g.items.length}</span></div>
                {g.items.map(f => { const t = toll({ ...f, id: 'sv_' + f.vid }, g.key.startsWith('pack:') ? g.key.slice(5) : null), seen = st.watched.some(w => w.vid === f.vid); return <div key={f.vid} className="st-saved">
                  <button type="button" onClick={t.onAction} disabled={t.actionDisabled} aria-label={'Play ' + f.title}><img src={f.thumb} alt="" loading="lazy" /></button>
                  <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <div style={{ fontSize: 14, fontWeight: 800, color: T.strong, lineHeight: 1.3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{f.title}</div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: T.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.channel}{f.savedAt ? ' · saved ' + f.savedAt : ''}</div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: T.muted }}>{t.costLabel}</div>
                  </div>
                  <div className="st-savedacts">
                    <Button size="sm" disabled={t.actionDisabled} onClick={t.onAction}>{t.actionLabel}</Button>
                    <button type="button" onClick={() => setSt(s => ({ ...s, watched: s.watched.some(w => w.vid === f.vid) ? s.watched.filter(w => w.vid !== f.vid) : addWatched(s.watched, f) }))} style={{ color: seen ? 'var(--go-text)' : 'var(--accent-text)' }}>{seen ? '✓ Watched' : 'Mark watched'}</button>
                    <button type="button" onClick={() => openFav(f)} style={{ color: 'var(--accent-text)' }}>Move</button>
                    <button type="button" onClick={() => unFav(f)} style={{ color: 'var(--text-muted)', textDecoration: 'underline', textUnderlineOffset: 3 }}>Remove</button>
                  </div>
                </div>; })}
              </div>)}
              {pack && <Button variant="secondary" shape="rounded" size="lg" block onClick={() => { usePack(null); setSt(s => ({ ...s, tab: 'saved' })); }}>Show all saved videos</Button>}
            </div>
          </div>}
          {st.tab === 'stats' && <div>
            <div style={{ padding: '6px 24px 0', fontSize: 14, color: T.muted, fontWeight: 600 }}>Your last 7 days, honestly.</div>
            <div style={{ padding: '18px 24px 24px', display: 'flex', flexDirection: 'column', gap: 16 }}>
              <WeekChart days={week} />
              <div style={{ display: 'flex', gap: 12 }}>
                <StatCard value={weekVids} label="videos this week" />
                <StatCard value={weekBreaks} label="water breaks taken" tone="go" />
                <StatCard value={daysUnder} label="days under budget" tone="accent" />
              </div>
              {(() => {
                const sum = k => last7.reduce((n, x) => n + ((x.h && x.h[k]) || 0), 0), all = FREE.reduce((n, k) => n + sum(k), 0), day = FREE.reduce((n, k) => n + (st[k] || 0), 0), paid = last7.reduce((n, x) => n + ((x.h && x.h.min) || 0), 0);
                const time = sec => { const m = Math.round(sec / 60); return !sec ? '0 min' : m < 1 ? 'under 1 min' : m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60 ? m % 60 + ' min' : ''); };
                return <div className="st-panel" data-screen-label="Free video time">
                  <h3>Free video time</h3>
                  <div className="st-freesum"><div><b>{time(day)}</b><small>today</small></div><div><b>{time(all)}</b><small>last 7 days</small></div></div>
                  {[['freeShort', '📱 Free Shorts'], ['freeVip', '★ VIP videos'], ['freeRest', '🎬 Other free videos']].map(([k, name]) => <div key={k} className="st-freerow">
                    <div><span>{name}</span><span>{time(sum(k))}</span></div><i><i style={{ width: (all ? sum(k) / all * 100 : 0) + '%' }}></i></i>
                  </div>)}
                  <p>For comparison, you used {time(paid * 60)} of toll minutes in the last 7 days. Free time counts only while ScreenToll is on your screen, and uses no minutes.</p>
                </div>; })()}
              <div style={{ background: 'var(--surface-card)', borderRadius: 22, padding: '18px 18px 14px', boxShadow: 'var(--shadow-card)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 14, fontWeight: 800, color: T.strong }}>Why you pressed play</div>
                {weekIntents.length === 0 && <div style={{ fontSize: 13, fontWeight: 600, color: T.muted, lineHeight: 1.5 }}>Your answers to "what are you here for?" show up here.</div>}
                {weekIntents.slice(0, 8).map((x, i) => <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingTop: i ? 10 : 0, borderTop: i ? '1px solid var(--border-hairline)' : 'none' }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: T.strong }}>{x.t}</div>
                  {x.v && <div style={{ fontSize: 12, fontWeight: 600, color: T.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{x.v}</div>}
                </div>)}
              </div>
              <div style={{ background: 'var(--surface-card)', borderRadius: 22, padding: '18px 18px 14px', boxShadow: 'var(--shadow-card)', display: 'flex', flexDirection: 'column', gap: 10 }} data-screen-label="Watched">
                <div style={{ fontSize: 14, fontWeight: 800, color: T.strong }}>Watched{st.watched.length ? ' · ' + st.watched.length : ''}</div>
                {st.watched.length === 0 && <div style={{ fontSize: 13, fontWeight: 600, color: T.muted, lineHeight: 1.5 }}>Tap "✓ Watched" on a video in your queue, or finish one with "I'm done". New-video checks skip anything listed here.</div>}
                {(st.watchedAll ? st.watched : st.watched.slice(0, 10)).map((w, i) => <div key={w.vid} style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: i ? 10 : 0, borderTop: i ? '1px solid var(--border-hairline)' : 'none' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 700, color: T.strong, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{w.title}</div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: T.muted }}>{w.channel}{w.on ? ' · ' + w.on : ''}</div>
                  </div>
                  <Button variant="secondary" shape="rounded" size="sm" onClick={() => unwatch(w)}>Not watched</Button>
                </div>)}
                {st.watched.length > 10 && <Button variant="secondary" shape="rounded" size="sm" onClick={() => setSt(s => ({ ...s, watchedAll: !s.watchedAll }))}>{st.watchedAll ? 'Show fewer' : 'Show all ' + st.watched.length}</Button>}
              </div>
            </div>
          </div>}
        </div>
        <TabBar className="st-tabs" items={tabs} active={st.tab} onChange={k => setSt(s => ({ ...s, tab: k }))} />
        {st.undo && <div className="st-toast" role="status" style={{ position: 'absolute', left: 16, right: 16, bottom: 'calc(84px + env(safe-area-inset-bottom))', zIndex: 5, display: 'flex', alignItems: 'center', gap: 12, background: 'var(--text-strong)', color: 'var(--surface-app)', borderRadius: 16, padding: '6px 6px 6px 16px', boxShadow: 'var(--shadow-card)', maxWidth: 560 }}>
          <div style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{st.undo.label}</div>
          <button type="button" onClick={undoRemove} style={{ minHeight: 44, padding: '0 14px', fontSize: 14, fontWeight: 800, color: 'var(--accent-hex)' }}>Undo</button>
        </div>}
      </div>}
      {st.screen === 'gate' && <div style={{ display: 'flex', flexDirection: 'column', flex: 1, alignItems: 'center', justifyContent: 'center', gap: 26 }} data-screen-label="Toll gate">
        {TH.gate === 'stamp' ? <div style={{ background: '#fff', borderRadius: 12, padding: '18px 22px', boxShadow: '0 10px 26px rgba(60,40,20,.18)', position: 'relative' }}>
          <div style={{ fontFamily: 'monospace', fontSize: 11, color: '#8A7E70', fontWeight: 700, lineHeight: 1.8 }}>SCREEN TOLL — TICKET<br/>LANE ....... {curIsEss ? 'VIP' : curFree ? 'FREE' : '1'}<br/>DATE ....... {todayKey}</div>
          <div style={{ position: 'absolute', right: 10, bottom: 10, border: '3px solid #B0563C', color: '#B0563C', borderRadius: 6, padding: '2px 8px', fontSize: 13, fontWeight: 800, animation: 'stampIn .9s ease forwards', letterSpacing: '0.08em' }}>{curIsEss ? 'VIP' : curFree ? 'FREE' : 'PAID'}</div>
        </div> : <div style={{ width: 240, height: 130, position: 'relative' }}>
          <div style={{ position: 'absolute', bottom: 0, left: 8, width: 18, height: 78, background: TH.sign === 'plaza' ? '#2E2A22' : '#D8CFC2', borderRadius: 4 }}></div>
          <div style={{ position: 'absolute', bottom: 62, left: 17, width: 205, height: 18, borderRadius: 9, transformOrigin: '9px 9px', animation: 'gateLift 1.3s ease forwards', background: STRIPE }}></div>
        </div>}
        <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--accent-text-deep)', letterSpacing: '0.06em', textAlign: 'center' }}>{curIsEss ? "★ VIP — gate's always open" : curFree ? 'Free — gate lifting…' : TH.gate === 'stamp' ? 'Ticket punched — head on in…' : 'Toll accepted — gate lifting…'}</div>
      </div>}
      {st.screen === 'watch' && <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }} data-screen-label="Watching">
        {curIsEss && <div style={{ padding: '10px 24px', background: 'var(--accent-tint)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
          <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--accent-text-deep)' }}>★ VIP Lane — rides free of your toll</div>
        </div>}
        {!curFree && st.usedSec >= budgetSec * 0.8 && <div style={{ padding: '10px 24px', background: 'var(--accent-tint)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
          <div style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--accent)', animation: 'sipPulse 1.5s ease-in-out infinite' }}></div>
          <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--accent-text-deep)' }}>{minutesLeft} min left today — wrap up soon</div>
        </div>}
        <div className="st-scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', width: '100%', maxWidth: 900, margin: '0 auto' }}>
        <div ref={playerBox} className={"st-player" + (full ? " st-full" : "")} style={{ margin: '20px 24px 0', borderRadius: 22, overflow: 'hidden', boxShadow: 'var(--shadow-card)', background: '#000', flexShrink: 0 }}>
          {/* sandbox: no allow-popups or allow-top-navigation, so YouTube's logo and title can't open youtube.com */}
          {cur && cur.vid ? <iframe title="player" onLoad={listenPlayer} src={'https://www.youtube.com/embed/' + cur.vid + '?autoplay=1&fs=0&rel=0&playsinline=1&enablejsapi=1&origin=' + encodeURIComponent(location.origin)} sandbox="allow-scripts allow-same-origin allow-presentation" allow="autoplay; encrypted-media; picture-in-picture" style={{ width: '100%', height: 'auto', aspectRatio: '16 / 9', border: 0, display: 'block' }}></iframe> : <ThumbPlaceholder height={200} dark label="video player" />}
          {full && !bar && <div className="st-fulltap" onClick={showBar} onPointerMove={mouseShow}></div>}
          {full && <div className={"st-fullbar" + (bar ? "" : " st-hidden")}>
            <button type="button" onClick={leaveFull} onFocus={showBar}>✕ Exit</button>
            <div>{curFree ? (curIsEss ? '★ VIP · ' : 'Free · ') + 'uses no minutes' : fmt(Math.max(0, budgetSec - st.usedSec)) + ' left'}</div>
          </div>}
        </div>
        {cur && cur.vid && <div style={{ margin: '10px 24px 0', display: 'flex', justifyContent: 'flex-end' }}><Button variant="secondary" shape="rounded" size="sm" onClick={goFull}>⛶ Full screen</Button></div>}
        {playerNote && <div role="status" style={{ margin: '10px 24px 0', background: 'var(--accent-tint)', borderRadius: 14, padding: '10px 14px', fontSize: 14, fontWeight: 700, color: T.strong, lineHeight: 1.4 }}>{playerNote}</div>}
        {!curIsEss && st.curIntent && <div style={{ margin: '14px 24px 0', background: 'var(--accent-tint)', borderRadius: 14, padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.08em', color: 'var(--accent-text-deep)' }}>YOU CAME HERE TO</div>
          <div style={{ fontSize: 15, fontWeight: 800, color: T.strong }}>{st.curIntent}</div>
        </div>}
        <div style={{ padding: '16px 24px 0', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontSize: 17, fontWeight: 800, color: T.strong, lineHeight: 1.3 }}>{cur ? cur.title : ''}</div>
          <div style={{ fontSize: 13, fontWeight: 700, color: T.muted }}>{cur ? cur.channel : ''}</div>
        </div>
        <div style={{ margin: '18px 24px 0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--surface-card)', borderRadius: 16, padding: '12px 16px', boxShadow: 'var(--shadow-rest)' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: T.muted, letterSpacing: '0.06em' }}>{curIsEss ? '★ VIP — RIDES FREE' : curFree ? 'FREE — NO MINUTES USED' : TH.gate === 'none' ? 'This session' : player.on ? 'METER RUNNING' : 'METER STOPPED'}</div>
            <div style={{ fontFamily: 'monospace', fontSize: 18, fontWeight: 800, color: T.strong, animation: curFree || !player.on || TH.gate === 'none' ? 'none' : 'blinkLed 1.6s infinite' }}>{fmt(st.sessionSec)}</div>
          </div>
          {!curFree && <div style={{ display: 'flex', flexDirection: 'column', gap: 2, textAlign: 'right' }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: T.muted, letterSpacing: '0.06em' }}>{TH.gate === 'none' ? 'Budget left' : 'BALANCE LEFT'}</div>
            <div style={{ fontFamily: 'monospace', fontSize: 18, fontWeight: 800, color: 'var(--accent-text)' }}>{fmt(Math.max(0, budgetSec - st.usedSec))}</div>
          </div>}
        </div>
        <div style={{ padding: '18px 24px 0', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Button shape="rounded" size="lg" block onClick={() => finishWatch(true)}>{curFree || !player.most ? "I'm done" : TH.gate === 'none' ? "I'm done — start my water break" : "I'm done — pull into the rest area"}</Button>
          {!curIsEss && !player.most && <Button variant="secondary" shape="rounded" size="lg" block onClick={() => finishWatch(true, true)}>Mark as watched</Button>}
          {!curIsEss && player.most && <Button variant="secondary" shape="rounded" size="lg" block onClick={() => finishWatch(false)}>{curFree ? 'Save for later' : 'Save for later — minutes still counted'}</Button>}
          {!curFree && <div style={{ fontSize: 12, fontWeight: 700, color: T.muted, textAlign: 'center', lineHeight: 1.5 }}>The {BREAK_MIN}-minute break comes only after you watch a video to the end.</div>}
          {!player.most && st.queue.some(q => q.id === st.curId) && <div style={{ fontSize: 12, fontWeight: 700, color: T.muted, textAlign: 'center', lineHeight: 1.5 }}>If you leave before the end, it stays in your queue.</div>}
          {cur && <Button variant="secondary" shape="rounded" size="md" block onClick={() => openFav(cur)}>{savedOf(cur) ? '♥ Saved in ' + catName(savedOf(cur)) : '♡ Save'}</Button>}
        </div>
        <div style={{ marginTop: 'auto', padding: '18px 24px 22px', textAlign: 'center', fontSize: 12, fontWeight: 700, color: 'var(--text-faint-warm)' }}>{curIsEss ? 'VIP videos use no minutes' : curFree ? 'This video uses no minutes' : (st.curRate < 1 ? 'This video counts half. ' : '') + 'Minutes count only while the video plays. It pauses when you leave this page or turn the screen off.'}</div>
        </div>
      </div>}
      {st.screen === 'break' && <div style={{ display: 'flex', flexDirection: 'column', flex: 1, alignItems: 'center', justifyContent: 'center', gap: 20, background: 'var(--calm-bg)', padding: 32 }} data-screen-label="Rest area">
        {TH.gate !== 'none' && <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.12em', color: 'var(--calm-text)', whiteSpace: 'nowrap' }}>⛽ REST AREA · NEXT EXIT 0 MI</div>}
        <CircularTimer progress={1 - st.breakLeft / (BREAK_MIN * 60)} label={fmt(st.breakLeft)} sublabel={TH.gate === 'none' ? 'until unlock' : 'until the gate lifts'} />
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, textAlign: 'center' }}>
          <div style={{ fontSize: 22, fontWeight: 800, color: T.strong }}>{TH.gate === 'none' ? 'Water break' : 'Rest area'}</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: T.muted, lineHeight: 1.5, maxWidth: 260 }}>{TH.gate === 'none' ? "Screen's locked — go take a sip." : 'Pull over — grab a sip of water.'} {isLocked ? 'That was your last ride today.' : "Then you're set for your next pick."}</div>
        </div>
        <div style={{ padding: '8px 16px', background: 'var(--surface-card)', borderRadius: 999, fontSize: 12, fontWeight: 800, color: 'var(--calm-text)' }}>No skipping — that was the deal</div>
      </div>}
      {st.screen === 'lock' && <div className="st-scroll" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, padding: '36px 28px 28px', gap: 20, background: 'var(--surface-lock)', overflowY: 'auto' }} data-screen-label="Locked"><div style={{ display: 'flex', flexDirection: 'column', gap: 20, flex: 1, width: '100%', maxWidth: 640, margin: '0 auto' }}>
        {TH.lock === 'led' && <React.Fragment>
          <div style={{ alignSelf: 'center', background: '#3B0F0C', border: '1px solid #6B1A14', borderRadius: 10, padding: '6px 16px', fontFamily: 'monospace', fontSize: 12, fontWeight: 800, color: '#FF6B5A', letterSpacing: '0.1em', animation: 'blinkLed 1.6s infinite', whiteSpace: 'nowrap' }}>■ LANE CLOSED ■</div>
          <Stripe h={16} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 28, fontWeight: 800, color: T.strong, lineHeight: 1.2 }}>Toll paid. Barrier's down.</div>
            <div style={{ fontSize: 15, fontWeight: 600, color: T.muted, lineHeight: 1.5 }}>Your {budgetSec / 60} minutes are used up. Nicely done — you watched what you came for. The gate lifts at midnight.</div>
          </div>
          <div style={{ background: '#000', borderRadius: 12, padding: '12px 16px', border: '1px solid #2E2A22', fontFamily: 'monospace', fontSize: 11, color: '#F0B429', lineHeight: 1.9, animation: 'printDown 1s ease' }}>TODAY'S RECEIPT<br/>VIDEOS ......... {st.videosWatched}<br/>MINUTES ....... {Math.round(st.usedSec / 60)}<br/>REST STOPS ..... {st.breaksTaken}<br/>STATUS ... PAID IN FULL</div>
        </React.Fragment>}
        {TH.lock === 'paper' && <React.Fragment>
          <div style={{ fontSize: 28, fontWeight: 800, color: T.strong, lineHeight: 1.2 }}>Toll paid for today.</div>
          <div style={{ background: '#fff', padding: '16px 18px 24px', boxShadow: '0 10px 26px rgba(60,40,20,.14)', position: 'relative', animation: 'printDown 1.1s ease', clipPath: 'polygon(0 0,100% 0,100% calc(100% - 8px),92% 100%,84% calc(100% - 8px),76% 100%,68% calc(100% - 8px),60% 100%,52% calc(100% - 8px),44% 100%,36% calc(100% - 8px),28% 100%,20% calc(100% - 8px),12% 100%,4% calc(100% - 8px),0 100%)' }}>
            <div style={{ fontFamily: 'monospace', fontSize: 11, color: '#8A7E70', lineHeight: 2, fontWeight: 700 }}>SCREEN TOLL — RECEIPT<br/>VIDEOS WATCHED ..... {st.videosWatched}<br/>MINUTES USED ...... {Math.round(st.usedSec / 60)}<br/>REST STOPS ......... {st.breaksTaken}<br/>——————————————<br/>BALANCE DUE ..... 0:00</div>
            <div style={{ position: 'absolute', right: 14, bottom: 24, border: '3px solid #B0563C', color: '#B0563C', borderRadius: 6, padding: '2px 8px', fontSize: 13, fontWeight: 800, animation: 'stampIn 1.4s ease forwards', letterSpacing: '0.08em', whiteSpace: 'nowrap' }}>PAID IN FULL</div>
          </div>
          <div style={{ fontSize: 13, fontWeight: 600, color: T.muted, lineHeight: 1.5 }}>Booth reopens tomorrow. ★ VIP Lane videos still ride free.</div>
        </React.Fragment>}
        {TH.lock === 'stripes' && <React.Fragment>
          <Stripe h={16} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 28, fontWeight: 800, color: T.strong, lineHeight: 1.2 }}>Toll paid. Gate's down for today.</div>
            <div style={{ fontSize: 15, fontWeight: 600, color: T.muted, lineHeight: 1.5 }}>Your {budgetSec / 60} minutes are used up. {Math.round(st.usedSec / 60)} honest minutes. The barrier lifts tomorrow.</div>
          </div>
          <Stripe h={16} />
        </React.Fragment>}
        {TH.lock === 'plain' && <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 30, fontWeight: 800, color: T.strong, lineHeight: 1.2 }}>Toll paid for today.</div>
          <div style={{ fontSize: 15, fontWeight: 600, color: T.muted, lineHeight: 1.5 }}>Your {budgetSec / 60} minutes are used up. Nicely done — you watched what you came for. Unlocks tomorrow.</div>
        </div>}
        {st.essentials.length > 0 && <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <div style={{ fontSize: 14, fontWeight: 800, color: T.strong }}>★ VIP Lane stays open</div>
            <div style={{ fontSize: 12, fontWeight: 700, color: T.muted }}>unlimited · no toll</div>
          </div>
          {st.essentials.map(v => <div key={v.id} style={{ display: 'flex', alignItems: 'center', gap: 12, background: 'var(--surface-card)', borderRadius: 18, padding: '12px 14px', boxShadow: 'var(--shadow-rest)' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: T.strong, lineHeight: 1.3 }}>{v.title}</div>
              <div style={{ fontSize: 11, fontWeight: 700, color: T.muted }}>{v.channel}</div>
            </div>
            <Button size="sm" onClick={() => startEssential(v.id)}>Watch</Button>
          </div>)}
        </div>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: T.strong }}>Something else instead?</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {['Go for a walk', 'Read a book', 'Stretch a little', 'Drink water', 'Message a friend', 'Just breathe'].map(l => <Chip key={l} label={l} shadow />)}
          </div>
        </div>
        {!st.extensionUsed && <div style={{ marginTop: 'auto', background: 'var(--surface-card)', borderRadius: 20, padding: 18, display: 'flex', flexDirection: 'column', gap: 10, boxShadow: 'var(--shadow-panel)' }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: T.strong }}>Really need 5 more minutes?</div>
          <div style={{ fontSize: 12, fontWeight: 600, color: T.muted }}>One per day. Tell yourself why first.</div>
          <TextArea value={st.extReason} onChange={e => setSt(s => ({ ...s, extReason: e.target.value }))} placeholder="I need this because…" height={52} radius={12} />
          <Button shape="rounded-sm" block disabled={!st.extReason.trim()} onClick={() => setSt(s => ({ ...s, extensionUsed: true, extraSec: s.extraSec + 300, screen: 'home', tab: 'today' }))} style={{ padding: 11 }}>Unlock +5 minutes</Button>
        </div>}
        {st.extensionUsed && <InfoBanner tone="accent" dot={false} align="center" style={{ marginTop: 'auto' }}>Emergency extension already used today.</InfoBanner>}
        <Button variant="secondary" size="sm" onClick={() => setSt(s => ({ ...s, screen: 'home', tab: 'essentials' }))} style={{ alignSelf: 'center' }}>Back to the app</Button>
      </div></div>}
      <BottomSheet open={st.intentOpen} onScrimClick={() => setSt(s => ({ ...s, intentOpen: false, pendingId: null }))}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} data-screen-label="Intent prompt">
          <div style={{ fontSize: 19, fontWeight: 800, color: T.strong }}>Before you press play —</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: T.muted }}>what are you here for?</div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {chipLabels.map(l => <Chip key={l} label={l} selected={st.intentChip === l} onClick={() => setSt(s => ({ ...s, intentChip: s.intentChip === l ? null : l }))} />)}
        </div>
        <TextArea value={st.intentText} onChange={e => setSt(s => ({ ...s, intentText: e.target.value }))} placeholder="…or type it in your own words" />
        <div style={{ display: 'flex', gap: 10 }}>
          <Button variant="secondary" shape="rounded" size="lg" style={{ flex: 1 }} onClick={() => setSt(s => ({ ...s, intentOpen: false, pendingId: null }))}>Not now</Button>
          <Button shape="rounded" size="lg" style={{ flex: 2 }} disabled={!intentReady} onClick={() => intentReady && openGate()}>{TH.payStart}</Button>
        </div>
      </BottomSheet>
      <BottomSheet open={st.essOpen} onScrimClick={() => setSt(s => ({ ...s, essOpen: false, essPendingId: null }))}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} data-screen-label="Move to VIP Lane">
          <div style={{ fontSize: 19, fontWeight: 800, color: T.strong }}>Move it to the ★ VIP Lane?</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: T.muted, lineHeight: 1.5 }}>VIP Lane videos ride unlimited, free of the toll — reserved for videos that genuinely make you better. Add after a lot of thinking, not on a whim.</div>
        </div>
        <TextArea value={st.essReason} onChange={e => setSt(s => ({ ...s, essReason: e.target.value }))} placeholder="Why does this one earn it?" />
        <div style={{ display: 'flex', gap: 10 }}>
          <Button variant="secondary" shape="rounded" size="lg" style={{ flex: 1 }} onClick={() => setSt(s => ({ ...s, essOpen: false, essPendingId: null }))}>Not sure yet</Button>
          <Button shape="rounded" size="lg" style={{ flex: 2 }} disabled={!st.essReason.trim()} onClick={() => st.essReason.trim() && setSt(s => { const v = s.queue.find(q => q.id === s.essPendingId); if (!v) return { ...s, essOpen: false, essPendingId: null }; return { ...s, essOpen: false, essPendingId: null, essReason: '', queue: s.queue.filter(q => q.id !== v.id), essentials: [...s.essentials, v] }; })}>★ Move to VIP Lane</Button>
        </div>
      </BottomSheet>
      <BottomSheet open={st.iconOpen} onScrimClick={() => setSt(s => ({ ...s, iconOpen: false, iconTarget: null }))}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} data-screen-label="Folder icon picker">
          <div style={{ fontSize: 19, fontWeight: 800, color: T.strong }}>{st.iconTarget ? fIcon(st.iconTarget) + ' ' + st.iconTarget : ''}</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: T.muted }}>Pick an icon for this folder</div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          {EMOJIS.map(e => <button type="button" key={e} aria-pressed={!!(st.iconTarget && fIcon(st.iconTarget) === e)} onClick={() => setSt(s => ({ ...s, iconOpen: false, folderIcons: { ...s.folderIcons, [s.iconTarget]: e }, iconTarget: null }))} style={{ width: 46, height: 46, borderRadius: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24, background: st.iconTarget && fIcon(st.iconTarget) === e ? 'var(--accent-tint)' : 'var(--surface-app)', boxShadow: 'var(--shadow-chip)' }}>{e}</button>)}
        </div>
      </BottomSheet>
      <BottomSheet open={st.plOpen} onScrimClick={() => setSt(s => ({ ...s, plOpen: false, plTarget: null }))}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} data-screen-label="Playlist options">
          <div style={{ fontSize: 19, fontWeight: 800, color: T.strong }}>▶ {(st.playlists.find(p => p.id === st.plTarget) || {}).title || 'Playlist'}</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: T.muted }}>Edit the link to point this at a different playlist, or refresh it.</div>
        </div>
        <TextField value={st.plInput} onChange={e => setSt(s => ({ ...s, plInput: e.target.value }))} onKeyDown={e => e.key === 'Enter' && savePlaylistLink()} placeholder="https://www.youtube.com/playlist?list=…" />
        <div style={{ display: 'flex', gap: 10 }}>
          <Button variant="secondary" shape="rounded" size="lg" style={{ flex: 1 }} onClick={() => { const pl = st.playlists.find(p => p.id === st.plTarget); removeItem('playlists', p => p.id === st.plTarget, 'Removed ' + (pl ? pl.title : 'playlist'), s => ({ plOpen: false, plTarget: null, openPlaylist: s.openPlaylist === s.plTarget ? null : s.openPlaylist })); }}>✕ Remove</Button>
          <Button shape="rounded" size="lg" style={{ flex: 2 }} disabled={!listFrom(st.plInput.trim())} onClick={savePlaylistLink}>Save & reload</Button>
        </div>
      </BottomSheet>
      <BottomSheet open={st.favOpen} onScrimClick={() => setSt(s => ({ ...s, favOpen: false, favTarget: null }))}>
        {st.favTarget && (() => { const t = st.favTarget, was = savedOf(t); return <React.Fragment>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} data-screen-label="Save to favourites">
            <div style={{ fontSize: 19, fontWeight: 800, color: T.strong }}>{was ? '♥ Move to…' : '♡ Save to…'}</div>
            <div style={{ fontSize: 14, fontWeight: 600, color: T.muted }}>{t.title}</div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {[...st.packs.map(p => ['pack:' + p.id, p.icon + ' ' + packName(p)]), ...favCats.map(c => ['cat:' + c, c])].map(([k, l]) => <Chip key={k} label={l} selected={was === k} onClick={() => saveTo(t, k)} />)}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <TextField value={st.favCatInput} onChange={e => setSt(s => ({ ...s, favCatInput: e.target.value }))} onKeyDown={e => e.key === 'Enter' && saveFav(st.favCatInput)} placeholder="Or a new category…" style={{ flex: 1 }} />
            <Button variant="go" shape="rounded" size="lg" disabled={!st.favCatInput.trim()} onClick={() => saveFav(st.favCatInput)}>Save</Button>
          </div>
          {was && <Button variant="secondary" shape="rounded" size="md" block onClick={() => unFav(t)}>Remove from Saved</Button>}
        </React.Fragment>; })()}
      </BottomSheet>
      <BottomSheet open={st.folderOpen} onScrimClick={() => setSt(s => ({ ...s, folderOpen: false, folderTarget: null }))}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} data-screen-label="Folder picker">
          <div style={{ fontSize: 19, fontWeight: 800, color: T.strong }}>📁 File this channel</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: T.muted }}>{targetCh ? targetCh.name : ''}</div>
        </div>
        {folders.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {folders.map(f => <Chip key={f} label={fIcon(f) + ' ' + f} selected={!!(targetCh && targetCh.folder === f)} onClick={() => setFolder(f)} />)}
          {targetCh && targetCh.folder && <Chip label="✕ No folder" onClick={() => setFolder(null)} />}
        </div>}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          <span style={{ width: '100%', fontSize: 11, fontWeight: 800, color: T.muted, letterSpacing: '0.08em' }}>NEW FOLDER ICON</span>
          {EMOJIS.map(e => <button type="button" key={e} aria-pressed={st.folderEmoji === e} onClick={() => setSt(s => ({ ...s, folderEmoji: e }))} style={{ width: 44, height: 44, borderRadius: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 20, background: st.folderEmoji === e ? 'var(--accent-tint)' : 'var(--surface-app)', boxShadow: 'var(--shadow-chip)' }}>{e}</button>)}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <TextField value={st.folderInput} onChange={e => setSt(s => ({ ...s, folderInput: e.target.value }))} onKeyDown={e => e.key === 'Enter' && st.folderInput.trim() && setFolder(st.folderInput.trim())} placeholder="New folder, e.g. Cooking" style={{ flex: 1 }} />
          <Button variant="go" shape="rounded" size="lg" disabled={!st.folderInput.trim()} onClick={() => setFolder(st.folderInput.trim())}>Create</Button>
        </div>
      </BottomSheet>
    </div>
  );
}
function Root() {
  const [sb, setSb] = React.useState(null);
  const [session, setSession] = React.useState(undefined);
  const [access, setAccess] = React.useState(undefined);
  const theme = React.useMemo(() => loadStore().theme, []);
  React.useEffect(() => {
    if (!cfgReady) { setSession(null); return; }
    let client;
    try { client = createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY); } catch (e) { setSession(null); return; }
    setSb(client);
    // Loaded async so a slow or missing script never holds up the app.
    const tag = document.getElementById('akatsuki');
    const cast = () => { if (window.AkatsukiBroadcast) window.AkatsukiBroadcast(client, 'screentoll').start(); };
    if (window.AkatsukiBroadcast) cast(); else if (tag) tag.addEventListener('load', cast, { once: true });
    client.auth.getSession().then(({ data }) => setSession(data.session || null)).catch(() => setSession(null));
    const { data: sub } = client.auth.onAuthStateChange((_e, s) => setSession(s || null));
    return () => sub.subscription.unsubscribe();
  }, []);
  React.useEffect(() => {
    if (!sb || !session) { setAccess(undefined); return; }
    let dead = false;
    sb.from(ROLES_TABLE).select('email,role,name').ilike('email', session.user.email).maybeSingle().then(({ data, error }) => {
      if (dead) return;
      if (error) { setAccess({ error: error.message }); return; }
      setAccess(data || null);
    });
    return () => { dead = true; };
  }, [sb, session && session.user.id]);   // not on every token refresh: a failed re-check would close the app mid-video
  const signOut = async () => {
    localStorage.removeItem(LS); localStorage.removeItem(FOUND); localStorage.removeItem(SHORTS);
    if (sb) await sb.auth.signOut();
    setSession(null); setAccess(undefined);
  };
  // From the "can't read the list" screen (also shown when offline): don't throw away changes that never reached the cloud.
  const signOutAsk = () => {
    let d = null; try { d = JSON.parse(localStorage.getItem(LS)); } catch (e) {}
    if (d && d.dirty && !window.confirm("Some changes haven't reached the cloud yet. Sign out and lose them?")) return;
    signOut();
  };
  const waiting = txt => <Shell theme={theme}><div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'monospace', fontSize: 12, fontWeight: 800, letterSpacing: '0.1em', color: 'var(--text-muted)' }}>{txt}</div></Shell>;
  if (!cfgReady) return <NotConfigured theme={theme} />;
  if (session === undefined) return waiting('OPENING THE BOOTH\u2026');
  if (!session) return <LoginScreen sb={sb} theme={theme} />;
  if (access === undefined) return waiting('CHECKING THE LIST\u2026');
  if (access && access.error) return <DeniedScreen email={session.user.email} error={access.error} onSignOut={signOutAsk} theme={theme} />;
  if (!access) return <DeniedScreen email={session.user.email} onSignOut={signOutAsk} theme={theme} />;
  return <App key={session.user.id} sb={sb} session={session} access={access} onSignOut={signOut} />;
}
createRoot(document.getElementById('root')).render(<Root/>);
