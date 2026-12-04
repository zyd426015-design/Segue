/* Segue · whole site
   Shared by every page: the data, one player that follows you from page to page,
   saved episodes, segments added by curators, and one render function per page type.
   No libraries, no server. */
(function () {
'use strict';

/* ---------- rules from the build brief ---------- */
const MAX_LEN = 8 * 60;          // 8:00, allowed exactly
const MIN_LEN = 30;              // 0:30, allowed exactly
const MIN_COVERS_WORDS = 5;
const MIN_COVERS_CHINESE = 10;
const SHORT_LIMIT = 6 * 60;      // filter page: "Under 6 min" or "6 to 8 min"

const KEY_POS = 'segue-position';   // where she stopped (S17)
const KEY_SAVED = 'segue-saved';    // saved full episodes (S08)
const KEY_ADDED = 'segue-added';    // segments a curator added (S11)
const SKEY_TAB = 'segue-tab';       // this tab has already opened a Segue page
const SKEY_ENDED = 'segue-ended';   // the list ended in this tab
const HANDOFF_MS = 30000;           // a segment keeps playing if the next page opens within 30 s

/* ---------- small helpers ---------- */
const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);

function storage(kind) {
  let s = null;
  try { s = window[kind]; s.setItem('__segue', '1'); s.removeItem('__segue'); } catch (e) { s = null; }
  return {
    get(key, fallback) {
      if (!s) return fallback;
      try { const v = s.getItem(key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
    },
    set(key, value) { if (s) try { s.setItem(key, JSON.stringify(value)); } catch (e) { /* full or blocked */ } },
    del(key) { if (s) try { s.removeItem(key); } catch (e) { /* blocked */ } }
  };
}
const local = storage('localStorage');
const session = storage('sessionStorage');

function parseCSV(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') { inQuotes = false; }
      else { field += c; }
    } else if (c === '"') { inQuotes = true; }
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else { field += c; }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function parseTime(text) {
  const m = /^(\d+):([0-5]\d):([0-5]\d)$/.exec(String(text).trim());
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function fmt(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

// Only a word with at least one letter counts ("- - - - -" and "1 2 3 4 5" are not five words).
function wordCount(text) {
  return String(text).trim().split(/\s+/).filter(w => /\p{L}/u.test(w)).length;
}
function chineseCount(text) {
  return (String(text).match(/[㐀-䶿一-鿿豈-﫿]/g) || []).length;
}

function slugify(text) {
  return String(text).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/* ---------- links between pages ---------- */
const link = {
  home: 'index.html',
  saved: 'saved.html',
  topic: (topic, id) => `topic.html?t=${encodeURIComponent(slugify(topic))}${id ? '#' + id : ''}`,
  segment: id => `segment.html?id=${encodeURIComponent(id)}`,
  curate: topic => topic ? `curate.html?topic=${encodeURIComponent(slugify(topic))}` : 'curate.html',
  search(values) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(values || {})) if (v) q.set(k, v);
    const s = q.toString();
    return 'search.html' + (s ? '?' + s : '');
  }
};

/* ---------- data ---------- */
// A segment may be listed, found or played only if it has a covers line and lasts 0:30 to 8:00.
function isListable(seg) {
  return typeof seg.covers === 'string' && seg.covers.trim() !== '' && seg.len >= MIN_LEN && seg.len <= MAX_LEN;
}

function loadBase() {
  const rows = parseCSV(window.SEGUE_CSV || '');
  const header = rows.shift() || [];
  return rows.filter(cols => cols.some(c => c.trim() !== '')).map(cols => {
    const r = {};
    header.forEach((key, i) => { r[key] = (cols[i] || '').trim(); });
    const start = parseTime(r.start), end = parseTime(r.end);
    return {
      id: r.segment_id, topic: r.topic, angle: r.angle, kind: r.kind,
      covers: r.covers, show: r.show, episode: r.episode,
      speaker: r.speaker || '', picked: r.picked_because || '',
      start: start, len: (start === null || end === null) ? -1 : end - start
    };
  }).filter(isListable);
}

/* Topic lists and kinds can be started by a curator. Two names that differ only in capitals,
   spaces or punctuation are the same list (or kind), so one topic never splits in two. */
const BASE_KINDS = ['Practical tip', 'Background'];
const NAME_LIMITS = { topic: 40, kind: 24 };
const cleanName = text => String(text).trim().replace(/\s+/g, ' ');
const nameKey = text => String(text).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
const findName = (list, name) => list.find(x => nameKey(x) === nameKey(name)) || null;
const validName = (name, max) => name.length >= 2 && name.length <= max && /\p{L}/u.test(name);

const TEXT_FIELDS = ['id', 'topic', 'angle', 'kind', 'covers', 'show', 'episode', 'speaker', 'picked'];
function cleanAdded(list) {
  if (!Array.isArray(list)) return [];
  const ids = new Set(S.base.map(s => s.id));
  const out = [];
  for (const s of list) {
    if (!s || !TEXT_FIELDS.every(k => typeof s[k] === 'string')) continue;
    if (!/^G\d+$/.test(s.id) || ids.has(s.id)) continue;
    if (!Number.isFinite(s.start) || !Number.isFinite(s.len) || !isListable(s)) continue;
    const topicName = cleanName(s.topic), kindName = cleanName(s.kind);
    let topic = findName(S.topics, topicName), kind = findName(S.kinds, kindName);
    if (!topic) { if (!validName(topicName, NAME_LIMITS.topic)) continue; topic = topicName; S.topics.push(topic); }
    if (!kind) { if (!validName(kindName, NAME_LIMITS.kind)) continue; kind = kindName; S.kinds.push(kind); }
    ids.add(s.id);
    out.push({ id: s.id, topic, angle: s.angle, kind, covers: s.covers, show: s.show,
               episode: s.episode, speaker: s.speaker, picked: s.picked, start: s.start, len: s.len });
  }
  return out;
}

const S = {
  page: document.body.dataset.page || '',
  base: loadBase(),
  topics: [],         // topic lists in the data, then any a curator started
  kinds: [],          // the two kinds, then any a curator added
  added: [],
  segments: [],
  saved: [],          // episode keys, in the order saved
  player: { id: null, ms: 0, paused: false, ended: false, last: 0, lastWrite: 0 },
  reopened: false     // a remembered position came back paused (S17)
};

function loadStored() {
  S.topics = [...new Set(S.base.map(s => s.topic))];
  S.kinds = [...new Set(BASE_KINDS.concat(S.base.map(s => s.kind)))];
  S.added = cleanAdded(local.get(KEY_ADDED, []));
  S.segments = S.base.concat(S.added);
  const saved = local.get(KEY_SAVED, []);
  S.saved = Array.isArray(saved) ? [...new Set(saved.filter(k => typeof k === 'string'))] : [];
}

const byId = id => S.segments.find(s => s.id === id);
const segmentsOf = topic => S.segments.filter(s => s.topic === topic);
const topicBySlug = slug => S.topics.find(t => slugify(t) === slug);
const episodeKey = seg => `${seg.show} · ${seg.episode}`;
const isSaved = seg => S.saved.includes(episodeKey(seg));
const totalMin = segs => Math.floor(segs.reduce((sum, s) => sum + s.len, 0) / 60);
const kindValue = kind => kind === 'Practical tip' ? 'tip' : kind === 'Background' ? 'background' : 'k-' + slugify(kind);
function listMeta(topic) {
  const segs = segmentsOf(topic);
  return `${plural(segs.length, 'segment')} · ${totalMin(segs)} min`;
}
function positionOf(seg) {
  const list = segmentsOf(seg.topic);
  return { list, index: list.findIndex(s => s.id === seg.id), total: list.length };
}
function showsOf(topic) {
  const counts = new Map();
  for (const s of segmentsOf(topic)) counts.set(s.show, (counts.get(s.show) || 0) + 1);
  return [...counts];
}
function matchesQuery(seg, q) {
  return !q || seg.topic.toLowerCase().includes(q) || seg.angle.toLowerCase().includes(q) || seg.covers.toLowerCase().includes(q);
}

/* ---------- player (S05, S06, S17) ----------
   No audio: the player only counts time, in real seconds, and moves down the list by itself.
   Moving to another Segue page in the same tab keeps it playing; closing or reloading
   the page brings it back paused, where it stopped. */
function writePosition() {
  const p = S.player;
  p.lastWrite = Date.now();
  if (p.id) {
    local.set(KEY_POS, { id: p.id, sec: Math.floor(p.ms / 1000), ms: Math.floor(p.ms), playing: !p.paused, at: Date.now() });
  } else {
    local.del(KEY_POS);
  }
  session.set(SKEY_ENDED, !!p.ended);
}

function restorePlayer(fromCache) {
  const p = S.player;
  const nav = !fromCache && performance.getEntriesByType ? performance.getEntriesByType('navigation')[0] : null;
  const reload = !!(nav && nav.type === 'reload');
  const sameTab = session.get(SKEY_TAB, false) === true;
  session.set(SKEY_TAB, true);
  const carryOn = sameTab && !reload;            // came here from another Segue page in this tab
  const pos = local.get(KEY_POS, null);
  const seg = pos && typeof pos.id === 'string' ? byId(pos.id) : null;
  p.last = Date.now();
  p.lastWrite = 0;
  S.reopened = false;
  if (!seg) {
    if (pos) local.del(KEY_POS);                 // the remembered segment no longer exists
    p.id = null; p.ms = 0; p.paused = false;
    p.ended = carryOn && session.get(SKEY_ENDED, false) === true;
    if (!carryOn) session.set(SKEY_ENDED, false);
    return;
  }
  let ms = Number.isFinite(pos.ms) ? pos.ms : (Number(pos.sec) || 0) * 1000;
  ms = Math.max(0, Math.min(ms, (seg.len - 1) * 1000));
  p.id = seg.id; p.ended = false;
  const gap = Date.now() - Number(pos.at || 0);
  if (carryOn && pos.playing === true && gap >= 0 && gap < HANDOFF_MS) {
    p.paused = false; p.ms = ms + gap;
  } else {
    p.paused = true; p.ms = ms; S.reopened = !carryOn;
    writePosition();                             // keep the stored state paused too
  }
}

function play(id) {
  const p = S.player;
  p.id = id; p.ms = 0; p.paused = false; p.ended = false; p.last = Date.now();
  writePosition();
}

// End the current segment: the next one in its list starts at 0:00, or the list ends.
function advance() {
  const p = S.player;
  const cur = byId(p.id);
  const list = cur ? segmentsOf(cur.topic) : [];
  const next = cur ? list[list.findIndex(s => s.id === cur.id) + 1] : null;
  if (next) { play(next.id); }
  else { p.id = null; p.ms = 0; p.paused = false; p.ended = true; writePosition(); }
}

function tick() {
  const p = S.player;
  if (!p.id || p.paused) return;
  const now = Date.now();
  p.ms += now - p.last;
  p.last = now;
  let moved = false;
  while (p.id && byId(p.id) && p.ms >= byId(p.id).len * 1000) {
    const over = p.ms - byId(p.id).len * 1000;
    advance();
    if (p.id) p.ms = over;
    moved = true;
  }
  if (p.id && !byId(p.id)) { p.id = null; p.ended = false; writePosition(); moved = true; }
  if (p.id && now - p.lastWrite >= 5000) writePosition();
  if (moved) refresh(); else renderProgress();
}

function togglePlay() {
  const p = S.player;
  if (!p.id) return;
  if (p.paused) { p.paused = false; p.last = Date.now(); }
  else { tick(); if (p.id) p.paused = true; }
  writePosition();
  refresh();
}

// A play button on a segment: starts it at 0:00, or pauses and resumes it if it is the current one.
function playSegment(id) {
  if (!byId(id)) return;
  if (S.player.id === id) { togglePlay(); return; }
  play(id);
  refresh();
}

// Skip and "Jump to end of segment": the next segment starts at 0:00; a paused player stays paused.
function skipToNext() {
  const p = S.player;
  if (!p.id) return;
  const wasPaused = p.paused;
  advance();
  if (wasPaused && p.id) { p.paused = true; writePosition(); }
  refresh();
}

/* ---------- saved episodes (S08) ----------
   An episode is saved at most once. Tapping "Saved" again, or Remove on the Saved page,
   takes it off the list, with an Undo in the message. */
function saveEpisode(seg) {
  const key = episodeKey(seg);
  if (!S.saved.includes(key)) {
    S.saved.push(key);
    local.set(KEY_SAVED, S.saved);
    toast(`Saved the full episode: ${key}`, S.page === 'saved' ? null : { href: link.saved, label: 'See saved' });
  }
  refresh();
}

function removeSaved(key) {
  const at = S.saved.indexOf(key);
  if (at < 0) return;
  S.saved.splice(at, 1);
  local.set(KEY_SAVED, S.saved);
  toast(`Removed from Saved: ${key}`, {
    label: 'Undo',
    action() {
      if (S.saved.includes(key)) return;
      S.saved.splice(Math.min(at, S.saved.length), 0, key);
      local.set(KEY_SAVED, S.saved);
      toast(`Back in Saved: ${key}`);
      refresh();
    }
  });
  refresh();
}

function toggleSave(seg) {
  if (isSaved(seg)) removeSaved(episodeKey(seg)); else saveEpisode(seg);
}

/* ---------- DOM helpers ---------- */
function h(tag, props, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else if (v !== false && v != null) node.setAttribute(k, v);
  }
  for (const kid of kids.flat(3)) {
    if (kid != null && kid !== false) node.append(kid instanceof Node ? kid : document.createTextNode(kid));
  }
  return node;
}

const ICONS = {
  play: '<path d="M8 5.6v12.8a1 1 0 0 0 1.52.85l10.2-6.4a1 1 0 0 0 0-1.7L9.52 4.75A1 1 0 0 0 8 5.6z" fill="currentColor"/>',
  pause: '<rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/>',
  skip: '<path d="M5.5 6.3v11.4a.9.9 0 0 0 1.4.75l8.5-5.7a.9.9 0 0 0 0-1.5L6.9 5.55a.9.9 0 0 0-1.4.75z" fill="currentColor"/><rect x="16.6" y="5.5" width="2.6" height="13" rx="1.1" fill="currentColor"/>',
  bookmark: '<path d="M7 4.5h10a1 1 0 0 1 1 1V20l-6-3.9L6 20V5.5a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  bookmarkFill: '<path d="M7 4.5h10a1 1 0 0 1 1 1V20l-6-3.9L6 20V5.5a1 1 0 0 1 1-1z" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  arrowRight: '<path d="M5 12h13M13 6.5l5.5 5.5-5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  arrowLeft: '<path d="M19 12H6M11 6.5 5.5 12l5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  search: '<circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M16 16l4.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>'
};
function icon(name, cls) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', 'icon' + (cls ? ' ' + cls : ''));
  svg.innerHTML = ICONS[name] || '';
  return svg;
}

const BRAND_MARK = '<svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect class="bm-bg" width="32" height="32" rx="9"/><path class="bm-fg" d="M11.4 21.2c5.2 0 3.9-10.4 9.2-10.4" stroke-width="2.3" stroke-linecap="round"/><circle class="bm-dot" cx="9" cy="21.2" r="2.5"/><circle class="bm-dot" cx="23" cy="10.8" r="2.5"/></svg>';

/* ---------- topic covers, drawn here so no image files are needed ---------- */
let artId = 0;
function waves(y0, step, count, amp, opacity) {
  let out = '';
  for (let i = 0; i < count; i++) {
    const y = y0 + i * step, a = amp - i * 1.4;
    out += `<path d="M-20 ${y} C 30 ${y - a}, 70 ${y + a}, 120 ${y} S 210 ${y - a}, 260 ${y} S 350 ${y + a}, 420 ${y}" stroke-opacity="${Math.max(.08, opacity - i * .08).toFixed(2)}"/>`;
  }
  return out;
}
function sleepArt(u) {
  const stars = [[42, 38, 1.4, .9], [88, 70, 1, .6], [140, 30, 1.2, .8], [196, 58, .9, .5], [236, 22, 1.3, .7], [58, 112, .9, .5],
                 [372, 34, 1.1, .7], [356, 126, .8, .5], [168, 104, 1, .55], [258, 100, .8, .45], [112, 146, .8, .4], [388, 92, .9, .5]];
  return `<svg viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" focusable="false">
<defs>
<linearGradient id="${u}g" x1="0" y1="0" x2=".7" y2="1"><stop offset="0" stop-color="#0f1430"/><stop offset=".55" stop-color="#252a5e"/><stop offset="1" stop-color="#4b4794"/></linearGradient>
<radialGradient id="${u}r" cx="74%" cy="30%" r="42%"><stop offset="0" stop-color="#f6e7c1" stop-opacity=".32"/><stop offset="1" stop-color="#f6e7c1" stop-opacity="0"/></radialGradient>
<mask id="${u}m"><rect width="400" height="250" fill="#fff"/><circle cx="309" cy="67" r="25" fill="#000"/></mask>
</defs>
<rect width="400" height="250" fill="url(#${u}g)"/><rect width="400" height="250" fill="url(#${u}r)"/>
<circle cx="296" cy="77" r="27" fill="#f4e6c4" mask="url(#${u}m)"/>
<g fill="#f4e6c4">${stars.map(([x, y, r, o]) => `<circle cx="${x}" cy="${y}" r="${r}" opacity="${o}"/>`).join('')}</g>
<g fill="none" stroke="#c9c6ff" stroke-width="1.6" stroke-linecap="round">${waves(166, 15, 5, 16, .55)}</g>
</svg>`;
}
function romeArt(u) {
  let big = '', small = '';
  for (let x = -30; x < 430; x += 64) big += `<path d="M${x} 252 V 196 A 24 24 0 0 1 ${x + 48} 196 V 252"/>`;
  for (let x = -14; x < 430; x += 32) small += `<path d="M${x} 168 V 150 A 11 11 0 0 1 ${x + 22} 150 V 168"/>`;
  return `<svg viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" focusable="false">
<defs>
<linearGradient id="${u}g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#561d13"/><stop offset=".55" stop-color="#9a4326"/><stop offset="1" stop-color="#d38c47"/></linearGradient>
<radialGradient id="${u}r" cx="78%" cy="24%" r="46%"><stop offset="0" stop-color="#ffe2b0" stop-opacity=".5"/><stop offset="1" stop-color="#ffe2b0" stop-opacity="0"/></radialGradient>
</defs>
<rect width="400" height="250" fill="url(#${u}g)"/><rect width="400" height="250" fill="url(#${u}r)"/>
<circle cx="312" cy="64" r="28" fill="#ffe3b5" opacity=".92"/>
<g fill="none" stroke="#ffe9cc" stroke-linecap="round">
<path d="M-20 140 H 420" stroke-opacity=".42" stroke-width="1.6"/>
<g stroke-opacity=".38" stroke-width="1.6">${small}</g>
<path d="M-20 172 H 420" stroke-opacity=".6" stroke-width="2"/><path d="M-20 178 H 420" stroke-opacity=".3" stroke-width="1.4"/>
<g stroke-opacity=".58" stroke-width="2">${big}</g>
</g>
</svg>`;
}
function plainArt(u, topic) {
  let hue = 0;
  for (const c of topic) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  return `<svg viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" focusable="false">
<defs><linearGradient id="${u}g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 42% 16%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360} 48% 42%)"/></linearGradient></defs>
<rect width="400" height="250" fill="url(#${u}g)"/>
<g fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round">${waves(150, 18, 5, 18, .4)}</g>
</svg>`;
}
function topicArt(topic) {
  const u = 'art' + (++artId) + '-';
  const slug = slugify(topic);
  const div = document.createElement('div');
  div.className = 'art';
  div.setAttribute('aria-hidden', 'true');
  div.innerHTML = slug === 'sleep-science' ? sleepArt(u) : slug === 'ancient-rome' ? romeArt(u) : plainArt(u, topic);
  return div;
}

// A made-up waveform, the same for the same segment every time. It only decorates; there is no audio.
function seeded(str) {
  let a = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) { a ^= str.charCodeAt(i); a = Math.imul(a, 16777619) >>> 0; }
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function waveform(id, n) {
  n = n || 56;
  const rnd = seeded(id);
  const box = h('div', { class: 'wave', 'aria-hidden': 'true', 'data-wave': id });
  for (let i = 0; i < n; i++) {
    const env = 0.55 + 0.45 * Math.sin((i / (n - 1)) * Math.PI);
    const v = Math.max(0.12, Math.min(1, env * (0.3 + 0.7 * rnd())));
    const bar = document.createElement('span');
    bar.style.height = (v * 100).toFixed(1) + '%';
    box.append(bar);
  }
  return box;
}

function highlight(text, q) {
  if (!q) return [text];
  const out = [], lower = text.toLowerCase();
  let i = 0;
  for (;;) {
    const j = lower.indexOf(q, i);
    if (j < 0) break;
    if (j > i) out.push(text.slice(i, j));
    out.push(h('mark', null, text.slice(j, j + q.length)));
    i = j + q.length;
  }
  if (i < text.length) out.push(text.slice(i));
  return out;
}

/* ---------- shared pieces ---------- */
// A kind tag opens the filter page with that kind, so every pill on the site can be tapped.
// plain = true inside another link, where a link cannot go.
function tag(kind, plain) {
  const cls = 'tag ' + (kind === 'Practical tip' ? 'tag-tip' : kind === 'Background' ? 'tag-bg' : 'tag-other');
  if (plain) return h('span', { class: cls }, kind);
  return h('a', { class: cls, href: link.search({ kind: kindValue(kind) }), 'aria-label': `${kind}: see every one` }, kind);
}
function statusLabel(id) {
  return h('span', { class: 'seg-status', 'data-status': id, hidden: true },
    h('span', { class: 'eq', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
    h('span', { class: 'status-text' }, 'Playing'));
}
function playButton(seg, variant) {
  variant = variant || 'card';
  const cls = { card: 'btn btn-play', round: 'btn btn-play btn-round', long: 'btn btn-play btn-lg' }[variant];
  const b = h('button', { class: cls, type: 'button', 'data-play': seg.id, 'data-variant': variant },
    icon('play', 'i-play'), icon('pause', 'i-pause'));
  if (variant !== 'round') b.append(h('span', { class: 'lbl' }, variant === 'long' ? 'Play this segment' : 'Play'));
  return b;
}
function saveButton(seg, large) {
  return h('button', { class: 'btn btn-save' + (large ? ' btn-lg' : ''), type: 'button', 'data-save': seg.id },
    icon('bookmark', 'i-off'), icon('bookmarkFill', 'i-on'), h('span', { class: 'lbl' }, 'Save full episode'));
}
function lengthBar(len) {
  const bar = h('span', { class: 'len-bar', 'aria-hidden': 'true', title: 'Length, out of the 8:00 limit' }, h('i'));
  bar.firstChild.style.width = Math.min(100, (len / MAX_LEN) * 100).toFixed(1) + '%';
  return bar;
}
function crumbs(items, onDark) {
  return h('nav', { class: 'crumbs' + (onDark ? '' : ' on-light'), 'aria-label': 'Breadcrumb' },
    h('ol', null, ...items.map(([label, href]) => h('li', null,
      href ? h('a', { href }, label) : h('span', { 'aria-current': 'page' }, label)))));
}

// Compact segment: home rail, search results, "More from this show".
function segRow(seg, q) {
  const pos = positionOf(seg);
  return h('article', { class: 'seg seg-row', 'data-seg': seg.id },
    playButton(seg, 'round'),
    h('div', null,
      h('div', { class: 'seg-top' },
        tag(seg.kind),
        h('span', { class: 'seg-row-where' }, `${seg.topic} · ${pos.index + 1} of ${pos.total}`),
        statusLabel(seg.id)),
      h('h3', { class: 'seg-row-angle' }, h('a', { class: 'stretched', href: link.segment(seg.id) }, highlight(seg.angle, q))),
      h('p', { class: 'seg-row-covers' }, highlight(seg.covers, q)),
      h('p', { class: 'seg-row-source' }, `${seg.show} · ${fmt(seg.len)}`)));
}

// Full segment card on the section page (S03, S04).
function segCard(seg, index, total) {
  const n = String(index + 1).padStart(2, '0');
  return h('article', { class: 'seg seg-card', id: seg.id, 'data-seg': seg.id, 'aria-label': `${index + 1} of ${total}: ${seg.angle}` },
    h('div', { class: 'seg-num', 'aria-hidden': 'true' }, n),
    h('div', null,
      h('div', { class: 'seg-top' },
        h('span', { class: 'seg-num-inline', 'aria-hidden': 'true' }, n),
        tag(seg.kind),
        statusLabel(seg.id)),
      h('h3', { class: 'seg-angle' }, h('a', { href: link.segment(seg.id) }, seg.angle)),
      h('p', { class: 'seg-covers' }, seg.covers),
      h('p', { class: 'seg-source' }, h('span', { class: 'show' }, seg.show), ' · ', seg.episode),
      h('div', { class: 'seg-people' },
        seg.speaker ? h('p', null, h('span', { class: 'lbl-k' }, 'Speaker: '), seg.speaker) : null,
        seg.picked ? h('p', null, h('span', { class: 'lbl-k' }, 'Picked because: '), seg.picked) : null),
      h('p', { class: 'seg-length' }, lengthBar(seg.len), `${fmt(seg.len)} · Starts at ${fmt(seg.start)} of the full episode`),
      h('div', { class: 'seg-actions' },
        playButton(seg, 'card'),
        saveButton(seg),
        h('a', { class: 'link-arrow', href: link.segment(seg.id), 'aria-label': `Details: ${seg.angle}` }, 'Details', icon('arrowRight')))));
}

// The whole card opens the list (data-href); each angle chip opens the list at that segment.
function topicCard(topic) {
  const segs = segmentsOf(topic);
  const shows = showsOf(topic).length;
  return h('article', { class: 'topic-card', 'data-href': link.topic(topic) },
    h('div', { class: 'topic-card-art' },
      topicArt(topic),
      h('span', { class: 'topic-card-kicker' }, 'Topic list'),
      h('h3', { class: 'topic-card-title' }, h('a', { href: link.topic(topic) }, topic))),
    h('div', { class: 'topic-card-body' },
      h('p', { class: 'topic-card-meta' }, `${listMeta(topic)} · ${plural(shows, 'show')}`),
      h('ul', { class: 'angle-chips', 'aria-label': `Angles in ${topic}` },
        ...segs.map(s => h('li', null, h('a', { href: link.topic(topic, s.id) }, s.angle)))),
      h('a', { class: 'link-arrow', href: link.topic(topic), 'aria-label': `Open list: ${topic}` }, 'Open list', icon('arrowRight'))));
}

function flash(el) {
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1700);
}

function topicMini(topic, matches) {
  const total = segmentsOf(topic).length;
  return h('a', { class: 'topic-mini', href: link.topic(topic) },
    h('span', { class: 'art-box' }, topicArt(topic)),
    h('span', null,
      h('strong', null, topic),
      h('small', null, listMeta(topic)),
      matches != null && matches < total ? h('span', { class: 'match-badge' }, `${matches} of ${total} match`) : null),
    icon('arrowRight'));
}

function notFound(root, title, text) {
  root.replaceChildren(h('div', { class: 'wrap notice-page' },
    h('div', { class: 'empty-state' },
      h('h1', { class: 'h2' }, title),
      h('p', null, text),
      h('div', { class: 'topic-minis', style: 'max-width:520px;margin:0 auto 18px;text-align:left' }, ...S.topics.map(t => topicMini(t))),
      h('a', { class: 'btn', href: link.home }, 'Back to the home page'))));
}

/* ---------- toast ---------- */
let toastTimer = 0;
// act: { href, label } for a link, or { action, label } for a button such as Undo.
function toast(text, act) {
  let zone = $('toast-zone');
  if (!zone) {
    zone = h('div', { class: 'toast-zone', id: 'toast-zone', role: 'status', 'aria-live': 'polite' });
    document.body.append(zone);
  }
  let extra = null;
  if (act && act.href) extra = h('a', { href: act.href }, act.label);
  else if (act && act.action) extra = h('button', { class: 'toast-btn', type: 'button', onclick: () => { zone.replaceChildren(); act.action(); } }, act.label);
  zone.replaceChildren(h('div', { class: 'toast' }, icon('check'), h('span', null, text), extra));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => zone.replaceChildren(), act && act.action ? 7000 : 4500);
}

/* ---------- player bar, on every page ---------- */
function buildPlayer() {
  const el = h('section', { class: 'player', id: 'player', 'aria-label': 'Player' },
    h('div', { class: 'p-progress', 'aria-hidden': 'true' }, h('span', { id: 'p-bar' })),
    h('div', { class: 'wrap p-inner' },
      h('div', { class: 'p-art', id: 'p-art', 'aria-hidden': 'true' }),
      h('div', { class: 'p-info' },
        h('p', { class: 'p-now', id: 'p-now', 'aria-live': 'polite' }),
        h('p', { class: 'p-sub', id: 'p-sub' })),
      h('p', { class: 'p-time', id: 'p-time' }),
      h('div', { class: 'p-controls' },
        h('button', { class: 'p-btn p-main', id: 'p-playpause', type: 'button', 'aria-label': 'Play' }, icon('play', 'i-play'), icon('pause', 'i-pause')),
        h('button', { class: 'p-btn', id: 'p-skip', type: 'button', 'aria-label': 'Skip' }, icon('skip'), h('span', { class: 'p-skip-lbl' }, 'Skip')),
        h('button', { class: 'p-btn', id: 'p-save', type: 'button' }, icon('bookmark', 'i-off'), icon('bookmarkFill', 'i-on'), h('span', { class: 'lbl' }, 'Save full episode'))),
      h('div', { class: 'p-test' },
        h('span', null, 'Test control'),
        h('button', { class: 'p-test-btn', id: 'p-jump', type: 'button' }, 'Jump to end of segment'))));
  document.body.append(el);
  $('p-playpause').addEventListener('click', togglePlay);
  $('p-skip').addEventListener('click', skipToNext);
  $('p-jump').addEventListener('click', skipToNext);
  $('p-save').addEventListener('click', () => {
    const seg = S.player.id && byId(S.player.id);
    if (seg) toggleSave(seg);
  });
  const setHeight = () => document.documentElement.style.setProperty('--player-h', el.offsetHeight + 'px');
  if ('ResizeObserver' in window) new ResizeObserver(setHeight).observe(el);
  setHeight();
}

let playerArtFor = null;
function renderPlayer() {
  const p = S.player;
  const seg = p.id && byId(p.id);
  const player = $('player');
  player.classList.toggle('is-idle', !seg);
  const art = $('p-art');
  const artKey = seg ? seg.topic : '';
  if (playerArtFor !== artKey) {
    playerArtFor = artKey;
    if (seg) art.replaceChildren(topicArt(seg.topic)); else art.innerHTML = BRAND_MARK;
  }
  if (seg) {
    const pos = positionOf(seg);
    $('p-now').replaceChildren(h('a', { href: link.segment(seg.id) }, seg.angle), h('span', { class: 'p-show' }, ` · ${seg.show}`));
    $('p-sub').replaceChildren(`${pos.index + 1} of ${pos.total} in `, h('a', { href: link.topic(seg.topic, seg.id) }, seg.topic));
  } else {
    $('p-now').textContent = p.ended ? 'End of list' : 'Tap a segment to start';
    $('p-sub').textContent = p.ended ? 'Pick another segment or list.' : 'Press play on any segment.';
  }
  const pp = $('p-playpause');
  const active = !!seg && !p.paused;
  pp.classList.toggle('is-active', active);
  pp.setAttribute('aria-label', active ? 'Pause' : 'Play');
  pp.disabled = !seg;
  $('p-skip').disabled = !seg;
  $('p-jump').disabled = !seg;
  const save = $('p-save');
  const saved = !!seg && isSaved(seg);
  save.classList.toggle('is-saved', saved);
  save.querySelector('.lbl').textContent = saved ? 'Saved' : 'Save full episode';
  save.disabled = !seg;
  save.setAttribute('aria-pressed', String(saved));
  save.title = saved ? 'Tap again to remove it from Saved' : '';
  renderProgress();
}

function renderProgress() {
  const p = S.player;
  const seg = p.id && byId(p.id);
  const frac = seg ? Math.min(1, p.ms / (seg.len * 1000)) : 0;
  $('p-time').textContent = seg ? `${fmt(p.ms / 1000)} / ${fmt(seg.len)}` : '';
  $('p-bar').style.width = (frac * 100).toFixed(2) + '%';
  document.querySelectorAll('[data-wave]').forEach(w => {
    const on = w.dataset.wave === p.id ? Math.floor(frac * w.children.length) : 0;
    if (w._on === on) return;
    w._on = on;
    [...w.children].forEach((bar, i) => bar.classList.toggle('on', i < on));
  });
  document.querySelectorAll('[data-time-for]').forEach(el => {
    const s = byId(el.dataset.timeFor);
    if (!s) return;
    const now = p.id === s.id ? fmt(p.ms / 1000) : '0:00';
    const key = now + '/' + s.len;
    if (el._key === key) return;
    el._key = key;
    el.replaceChildren(h('strong', null, now), h('span', null, `of ${fmt(s.len)}`));
  });
}

// Bring every play button, save button and "Playing" label on the page in line with the player.
function syncSegments() {
  const p = S.player;
  document.querySelectorAll('[data-seg]').forEach(el => {
    const cur = p.id === el.dataset.seg;
    el.classList.toggle('is-current', cur);
    el.classList.toggle('is-playing', cur && !p.paused);
    el.classList.toggle('is-paused', cur && p.paused);
  });
  document.querySelectorAll('[data-play]').forEach(b => {
    const seg = byId(b.dataset.play);
    if (!seg) return;
    const cur = p.id === seg.id, active = cur && !p.paused;
    const word = active ? 'Pause' : cur ? 'Resume' : (b.dataset.variant === 'long' ? 'Play this segment' : 'Play');
    b.classList.toggle('is-active', active);
    const lbl = b.querySelector('.lbl');
    if (lbl) lbl.textContent = word;
    b.setAttribute('aria-label', `${word}: ${seg.angle}`);
  });
  document.querySelectorAll('[data-save]').forEach(b => {
    const seg = byId(b.dataset.save);
    if (!seg) return;
    const saved = isSaved(seg);
    b.classList.toggle('is-saved', saved);
    b.querySelector('.lbl').textContent = saved ? 'Saved' : 'Save full episode';
    b.setAttribute('aria-pressed', String(saved));
    b.setAttribute('aria-label', `${saved ? 'Saved' : 'Save full episode'}: ${episodeKey(seg)}`);
    b.title = saved ? 'Tap again to remove it from Saved' : '';
  });
  document.querySelectorAll('[data-status]').forEach(el => {
    const cur = p.id === el.dataset.status;
    el.hidden = !cur;
    if (cur) el.querySelector('.status-text').textContent = p.paused ? 'Paused' : 'Playing';
  });
  document.querySelectorAll('[data-saved-count]').forEach(el => { el.textContent = S.saved.length || ''; });
}

function refresh() {
  renderPlayer();
  syncSegments();
  const page = PAGES[S.page];
  if (page && page.update) page.update();
}

/* ======================================================================
   Pages
   ====================================================================== */

/* ---------- Homepage ---------- */
const home = {
  render() {
    const stack = $('hero-stack');
    const first = S.topics[0];
    if (stack && first) {
      stack.replaceChildren(
        h('a', { class: 'hero-art', href: link.topic(first), 'aria-label': `Open list: ${first}` }, topicArt(first),
          h('div', { class: 'hero-art-label' }, h('small', null, 'Topic list'), h('span', null, first))),
        ...segmentsOf(first).slice(0, 3).map(s => h('a', { class: 'stack-card', href: link.segment(s.id) },
          h('span', { class: 'seg-top' }, tag(s.kind, true), h('span', { class: 'seg-row-where' }, fmt(s.len))),
          h('b', null, s.angle),
          h('span', { class: 'stack-covers' }, s.covers))));
    }
    $('topic-grid').replaceChildren(...S.topics.map(topicCard));
    $('tips-list').replaceChildren(...S.segments.filter(s => s.kind === 'Practical tip').slice(0, 3).map(s => segRow(s)));
  }
};

/* ---------- Section page: one topic list ---------- */
const topicPage = {
  topic: null,
  render() {
    const root = $('page-root');
    const topic = topicBySlug(params.get('t') || '');
    this.topic = topic;
    if (!topic) {
      document.title = 'Topic list not found · Segue';
      notFound(root, 'We could not find that topic list', 'Pick one of these lists instead.');
      return;
    }
    document.title = `${topic} · Segue`;
    const segs = segmentsOf(topic);
    const shows = showsOf(topic);
    const others = S.topics.filter(t => t !== topic);
    root.replaceChildren(
      h('section', { class: 'topic-hero', 'aria-labelledby': 'topic-title' },
        topicArt(topic),
        h('div', { class: 'wrap topic-hero-inner' },
          crumbs([['Home', link.home], [topic]], true),
          h('div', null,
            h('p', { class: 'kicker' }, 'Topic list'),
            h('h1', { class: 'h1', id: 'topic-title' }, topic),
            h('p', { class: 'topic-hero-meta' },
              h('span', null, plural(segs.length, 'segment')),
              h('span', null, `${totalMin(segs)} min`),
              h('span', null, plural(shows.length, 'show'))),
            h('ul', { class: 'angle-chips on-dark', 'aria-label': 'Jump to an angle in this list' },
              ...segs.map(s => h('li', null, h('a', { href: '#' + s.id, 'data-jump': s.id }, s.angle))))))),
      h('div', { class: 'wrap' },
        h('div', { class: 'list-intro' },
          h('p', null, icon('play'), 'Press Play on any segment. The ones after it play by themselves, in this order.'),
          h('a', { class: 'link-arrow', href: link.curate(topic) }, 'Add a segment to this list', icon('arrowRight'))),
        h('div', { class: 'list-layout' },
          h('div', null,
            h('h2', { class: 'sr-only' }, `${listMeta(topic)}`),
            h('div', { class: 'seg-list' }, ...segs.map((s, i) => segCard(s, i, segs.length))),
            h('p', { class: 'list-end' }, `End of ${topic} · ${listMeta(topic)}`)),
          h('aside', { class: 'aside-stack', 'aria-label': 'About this list' },
            h('section', { class: 'aside-card' },
              h('h2', null, 'Shows in this list'),
              h('ul', { class: 'show-list' }, ...shows.map(([show, n]) => h('li', null, h('span', null, show), h('span', null, plural(n, 'segment')))))),
            h('section', { class: 'aside-card' },
              h('h2', null, 'Looking for one angle?'),
              h('p', null, 'Search every list by a word, or filter by kind and length.'),
              h('a', { class: 'link-arrow', href: link.search({ topic: slugify(topic) }) }, 'Search and filter', icon('arrowRight'))),
            others.length ? h('section', { class: 'aside-card' },
              h('h2', null, 'Other topic lists'),
              h('div', { class: 'topic-minis' }, ...others.map(t => topicMini(t)))) : null))));
  },
  afterRender() {
    if (!this.topic) return;
    const hash = decodeURIComponent(location.hash.slice(1));
    const cur = S.player.id && byId(S.player.id);
    let target = null, doFlash = false;
    if (hash && document.getElementById(hash) && byId(hash)) { target = hash; doFlash = true; }
    else if (S.reopened && cur && cur.topic === this.topic) target = cur.id;
    if (!target) return;
    requestAnimationFrame(() => {
      const el = document.getElementById(target);
      el.scrollIntoView({ block: 'start' });
      if (doFlash) flash(el);
    });
  }
};

/* ---------- Content page: one segment ---------- */
const segmentPage = {
  render() {
    const root = $('page-root');
    const seg = byId(params.get('id') || '');
    if (!seg) {
      document.title = 'Segment not available · Segue';
      notFound(root, 'This segment is not available',
        'Segue only lists segments that are 0:30 to 8:00 long and say what they cover. Pick a topic list to find one.');
      return;
    }
    document.title = `${seg.angle} · ${seg.topic} · Segue`;
    const pos = positionOf(seg);
    const prev = pos.list[pos.index - 1], next = pos.list[pos.index + 1];
    const sameShow = S.segments.filter(s => s.show === seg.show && s.id !== seg.id);
    const fact = (label, value) => value ? h('div', null, h('dt', null, label), h('dd', null, value)) : null;
    root.replaceChildren(h('div', { class: 'seg-page' }, h('div', { class: 'wrap' },
      crumbs([['Home', link.home], [seg.topic, link.topic(seg.topic)], [seg.angle]]),
      h('div', { class: 'seg-layout', 'data-seg': seg.id },
        h('header', { class: 'seg-head' },
          h('p', { class: 'kicker' }, `Segment ${pos.index + 1} of ${pos.total} in `, h('a', { href: link.topic(seg.topic) }, seg.topic)),
          h('h1', { class: 'h1' }, seg.angle),
          h('div', { class: 'seg-tagline' },
            tag(seg.kind),
            h('span', { class: 'chip-len' }, `${fmt(seg.len)} · Starts at ${fmt(seg.start)} of the full episode`),
            statusLabel(seg.id)),
          h('p', { class: 'seg-lead' }, seg.covers)),
        h('section', { class: 'listen', 'aria-label': 'Listen' },
          h('div', { class: 'listen-art' },
            topicArt(seg.topic),
            h('div', { class: 'listen-art-top' },
              h('a', { href: link.topic(seg.topic) }, seg.topic),
              h('span', null, `${pos.index + 1} / ${pos.total}`)),
            waveform(seg.id)),
          h('div', { class: 'listen-body' },
            h('div', { class: 'listen-time', 'data-time-for': seg.id }),
            playButton(seg, 'long'),
            saveButton(seg, true),
            h('p', { class: 'listen-next' }, next
              ? ['When it ends, ', h('a', { href: link.segment(next.id) }, `${pos.index + 2} · ${next.angle}`), ' plays next.']
              : `This is the last segment in ${seg.topic}. The player stops after it.`))),
        h('div', { class: 'seg-detail' },
          seg.picked ? h('blockquote', { class: 'pull' }, h('p', { class: 'kicker' }, 'Picked because'), h('p', { class: 'quote' }, seg.picked)) : null,
          h('dl', { class: 'facts' },
            fact('Speaker', seg.speaker),
            fact('Show', seg.show),
            fact('Episode', seg.episode),
            fact('In the episode', `${fmt(seg.start)} to ${fmt(seg.start + seg.len)}`),
            fact('Length', `${fmt(seg.len)} of the 8:00 limit`),
            fact('Topic list', h('a', { href: link.topic(seg.topic, seg.id) }, seg.topic))),
          h('nav', { class: 'pager', 'aria-label': 'Previous and next segment' },
            prev ? h('a', { class: 'prev', href: link.segment(prev.id) }, h('small', null, icon('arrowLeft'), 'Previous'), h('strong', null, prev.angle))
                 : h('span', { class: 'pager-end' }, 'First in the list'),
            next ? h('a', { class: 'next', href: link.segment(next.id) }, h('small', null, 'Next', icon('arrowRight')), h('strong', null, next.angle))
                 : h('span', { class: 'pager-end next' }, 'Last in the list')),
          h('section', { class: 'in-list', 'aria-labelledby': 'in-list-h' },
            h('h2', { class: 'sub-h', id: 'in-list-h' }, `All ${plural(pos.total, 'segment')} in ${seg.topic}`),
            h('ol', null, ...pos.list.map((s, i) => h('li', null,
              h('a', { href: link.segment(s.id), 'aria-current': s.id === seg.id ? 'page' : false },
                h('span', { class: 'in-n' }, String(i + 1).padStart(2, '0')),
                h('span', { class: 'in-angle' }, s.angle),
                h('span', { class: 'in-len' }, fmt(s.len))))))),
          sameShow.length ? h('section', { 'aria-labelledby': 'same-show-h' },
            h('h2', { class: 'sub-h', id: 'same-show-h' }, `More from ${seg.show}`),
            h('div', { class: 'seg-rows' }, ...sameShow.map(s => segRow(s)))) : null)))));
  }
};

/* ---------- Filter page: search and filters (S01) ---------- */
const searchPage = {
  groups: [],
  init() {
    this.groups = [
      { name: 'topic', legend: 'Topic list',
        options: [{ value: '', label: 'All lists' }, ...S.topics.map(t => ({ value: slugify(t), label: t }))],
        test: (s, v) => !v || slugify(s.topic) === v },
      { name: 'kind', legend: 'Kind',
        options: [{ value: '', label: 'All kinds' }, ...S.kinds.map(k => ({ value: kindValue(k), label: k }))],
        test: (s, v) => !v || kindValue(s.kind) === v },
      { name: 'length', legend: 'Length',
        options: [{ value: '', label: 'Any length' }, { value: 'short', label: 'Under 6 min' }, { value: 'long', label: '6 to 8 min' }],
        test: (s, v) => !v || (v === 'short' ? s.len < SHORT_LIMIT : s.len >= SHORT_LIMIT) }
    ];
    const form = $('filters');
    form.replaceChildren(
      ...this.groups.map(g => h('fieldset', { class: 'filter-group' },
        h('legend', null, g.legend),
        h('div', { class: 'chip-set' }, ...g.options.map(o => h('label', { class: 'chip-radio' },
          h('input', { type: 'radio', name: g.name, value: o.value }),
          h('span', null, o.label, h('em', { class: 'count', 'data-count': `${g.name}:${o.value}` }))))))),
      h('button', { class: 'btn btn-sm filter-clear', type: 'button', 'data-clear-search': true }, 'Clear search and filters'));
    const q = $('q');
    q.value = params.get('q') || '';
    for (const g of this.groups) {
      const v = params.get(g.name) || '';
      const value = g.options.some(o => o.value === v) ? v : '';
      form.querySelector(`input[name="${g.name}"][value="${value}"]`).checked = true;
    }
    q.addEventListener('input', () => this.update());
    $('search-form').addEventListener('submit', e => { e.preventDefault(); this.update(); });
    form.addEventListener('change', () => this.update());
    this.update();
  },
  values() {
    const form = $('filters');
    const v = { q: $('q').value };
    for (const g of this.groups) {
      const checked = form.querySelector(`input[name="${g.name}"]:checked`);
      v[g.name] = checked ? checked.value : '';
    }
    return v;
  },
  clear() {
    $('q').value = '';
    for (const g of this.groups) $('filters').querySelector(`input[name="${g.name}"][value=""]`).checked = true;
    this.update();
    $('q').focus();
  },
  update() {
    const v = this.values();
    const word = v.q.trim();
    const q = word.toLowerCase();
    history.replaceState(null, '', link.search({ q: word, topic: v.topic, kind: v.kind, length: v.length }));
    const passes = (s, skip) => matchesQuery(s, q) && this.groups.every(g => g.name === skip || g.test(s, v[g.name]));
    const results = S.segments.filter(s => passes(s));
    for (const g of this.groups) {
      for (const o of g.options) {
        const n = S.segments.filter(s => passes(s, g.name) && g.test(s, o.value)).length;
        const el = document.querySelector(`[data-count="${g.name}:${o.value}"]`);
        el.textContent = n;
        el.closest('.chip-radio').classList.toggle('is-zero', n === 0);
      }
    }
    const filtered = this.groups.some(g => v[g.name]);
    document.querySelector('.filter-clear').hidden = !word && !filtered;
    const lists = S.topics.filter(t => results.some(s => s.topic === t));
    const summary = $('results-summary');
    const box = $('results');
    if (results.length) {
      summary.replaceChildren(h('strong', null, plural(results.length, 'segment')), ` in ${plural(lists.length, 'topic list')}`,
        ...(word ? [' for “', h('strong', null, word), '”'] : []), filtered ? ', with filters' : '');
      box.replaceChildren(
        h('section', { class: 'result-block', 'aria-labelledby': 'r-lists' },
          h('h2', { class: 'sub-h', id: 'r-lists' }, 'Topic lists'),
          h('div', { class: 'topic-minis' }, ...lists.map(t => topicMini(t, results.filter(s => s.topic === t).length)))),
        h('section', { class: 'result-block', 'aria-labelledby': 'r-segs' },
          h('h2', { class: 'sub-h', id: 'r-segs' }, 'Segments'),
          h('div', { class: 'seg-rows' }, ...results.map(s => segRow(s, q)))));
    } else {
      summary.textContent = 'No topic lists match';
      box.replaceChildren(h('div', { class: 'empty-state' },
        h('h2', null, 'No topic lists match'),
        h('p', null, word
          ? `Nothing matches “${word}”${filtered ? ' with these filters' : ''}. Try another word${filtered ? ' or clear the filters' : ''}.`
          : 'No segment fits all of these filters. Try clearing one.'),
        h('button', { class: 'btn', type: 'button', 'data-clear-search': true }, 'Clear search and filters'),
        h('a', { class: 'btn', href: link.home }, 'Browse topic lists')));
    }
    syncSegments();
  }
};

/* ---------- Saved page (S08) ---------- */
const savedPage = {
  render() {
    const n = S.saved.length;
    $('saved-count').textContent = plural(n, 'saved episode');
    $('saved-empty').hidden = n > 0;
    const list = $('saved-list');
    list.hidden = n === 0;
    list.replaceChildren(...S.saved.map(key => {
      const seg = S.segments.find(s => episodeKey(s) === key);
      const show = seg ? seg.show : key.split(' · ')[0];
      const episode = seg ? seg.episode : key.split(' · ').slice(1).join(' · ');
      return h('li', { class: 'saved-item' },
        h('span', { class: 'art-box' }, topicArt(seg ? seg.topic : show)),
        h('div', null,
          h('p', { class: 'saved-show' }, show, h('span', { class: 'sr-only' }, ' · ')),
          h('p', { class: 'saved-ep' }, episode),
          seg ? h('p', { class: 'saved-from' }, 'From the segment ', h('a', { href: link.segment(seg.id) }, seg.angle), ` in ${seg.topic}`)
              : h('p', { class: 'saved-from' }, 'The segment it came from is no longer listed.')),
        h('div', { class: 'saved-actions' },
          seg ? h('a', { class: 'link-arrow', href: link.topic(seg.topic, seg.id) }, 'Back to its list', icon('arrowRight')) : null,
          h('button', { class: 'btn btn-sm', type: 'button', 'data-unsave': key, 'aria-label': `Remove from Saved: ${key}` }, 'Remove')));
    }));
  },
  update() { this.render(); }
};

/* ---------- Curate page (S11) ---------- */
const NEW = '__new__';
const FIELDS = ['topic', 'new_topic', 'angle', 'kind', 'new_kind', 'covers', 'show', 'episode', 'speaker', 'picked_because', 'start', 'end'];

function addSegment(form) {
  const f = Object.fromEntries(FIELDS.map(k => [k, form.elements[k].value.trim()]));
  const newTopic = f.topic === NEW, newKind = f.kind === NEW;
  const required = FIELDS.filter(k => (k !== 'new_topic' || newTopic) && (k !== 'new_kind' || newKind));
  if (required.some(k => f[k] === '')) return { error: 'Fill in every field' };
  const start = parseTime(f.start), end = parseTime(f.end);
  if (start === null || end === null) return { error: 'Write times as h:mm:ss, such as 0:10:00' };
  if (end <= start) return { error: 'End must be after start' };
  if (end - start > MAX_LEN) return { error: 'Segments must be 8:00 or shorter' };
  if (end - start < MIN_LEN) return { error: 'Segments must be at least 0:30' };
  if (wordCount(f.covers) < MIN_COVERS_WORDS && chineseCount(f.covers) < MIN_COVERS_CHINESE) {
    return { error: 'Say what this segment covers in at least 5 words (or 10 Chinese characters)' };
  }
  const typedTopic = cleanName(f.new_topic), typedKind = cleanName(f.new_kind);
  if (newTopic && !validName(typedTopic, NAME_LIMITS.topic)) return { error: `Name the new topic list in 2 to ${NAME_LIMITS.topic} characters, with at least one letter` };
  if (newKind && !validName(typedKind, NAME_LIMITS.kind)) return { error: `Name the new kind in 2 to ${NAME_LIMITS.kind} characters, with at least one letter` };
  if (!newTopic && !S.topics.includes(f.topic)) return { error: 'Fill in every field' };
  if (!newKind && !S.kinds.includes(f.kind)) return { error: 'Fill in every field' };

  loadStored();   // another tab may have added one
  const notes = [];
  let topic = f.topic, kind = f.kind;
  if (newTopic) {
    const same = findName(S.topics, typedTopic);
    topic = same || typedTopic;
    notes.push(same ? `“${typedTopic}” matches the list ${same}, so the segment joined it.` : `Started a new topic list: ${topic}.`);
  }
  if (newKind) {
    const same = findName(S.kinds, typedKind);
    kind = same || typedKind;
    notes.push(same ? `“${typedKind}” matches the kind ${same}, so it uses that kind.` : `Added a new kind: ${kind}.`);
  }
  if (!S.topics.includes(topic)) S.topics.push(topic);
  if (!S.kinds.includes(kind)) S.kinds.push(kind);
  const nextNum = Math.max(0, ...S.segments.map(s => Number(s.id.slice(1)) || 0)) + 1;
  const seg = {
    id: 'G' + String(nextNum).padStart(2, '0'),
    topic, angle: f.angle, kind, covers: f.covers,
    show: f.show, episode: f.episode, speaker: f.speaker, picked: f.picked_because,
    start: start, len: end - start
  };
  S.added.push(seg);
  S.segments.push(seg);
  local.set(KEY_ADDED, S.added);
  return { ok: `Added to ${seg.topic} · ${listMeta(seg.topic)}`, notes, seg };
}

const curatePage = {
  fillChoices(topic) {
    $('f-topic').replaceChildren(
      h('option', { value: '' }, 'Choose a topic list'),
      ...S.topics.map(t => h('option', { value: t }, t)),
      h('option', { value: NEW }, '+ Start a new topic list'));
    $('f-kind').replaceChildren(
      h('option', { value: '' }, 'Choose a kind'),
      ...S.kinds.map(k => h('option', { value: k }, k)),
      h('option', { value: NEW }, '+ Add a new kind'));
    if (topic) $('f-topic').value = topic;
    this.showNewFields();
  },
  // "+ Start a new topic list" or "+ Add a new kind" opens a box to type the name.
  showNewFields(focusWhich) {
    for (const [select, box, input] of [['f-topic', 'new-topic-field', 'f-new-topic'], ['f-kind', 'new-kind-field', 'f-new-kind']]) {
      const open = $(select).value === NEW;
      $(box).hidden = !open;
      if (!open) $(input).value = '';
      if (open && focusWhich === select) $(input).focus();
    }
  },
  init() {
    this.fillChoices(topicBySlug(params.get('topic') || ''));
    $('f-topic').addEventListener('change', () => this.showNewFields('f-topic'));
    $('f-kind').addEventListener('change', () => this.showNewFields('f-kind'));
    const form = $('curate-form');
    form.addEventListener('submit', e => {
      e.preventDefault();
      const result = addSegment(form);
      const msg = $('curate-msg');
      const next = $('curate-next');
      if (result.error) {
        msg.className = 'form-msg error';
        msg.textContent = result.error;
        next.hidden = true;
        return;
      }
      form.reset();
      this.fillChoices();
      msg.className = 'form-msg ok';
      msg.textContent = result.ok;
      next.replaceChildren(
        ...result.notes.map(n => h('p', { class: 'form-note' }, n)),
        h('a', { class: 'link-arrow', href: link.topic(result.seg.topic, result.seg.id) }, `See it in ${result.seg.topic}`, icon('arrowRight')),
        h('a', { class: 'link-arrow', href: link.segment(result.seg.id) }, 'Open its segment page', icon('arrowRight')));
      next.hidden = false;
      this.readout();
      renderFooterTopics();
      refresh();
    });
    ['f-start', 'f-end'].forEach(id => $(id).addEventListener('input', () => this.readout()));
    this.readout();
  },
  // A live hint while typing. The checks that decide are the ones in addSegment.
  readout() {
    const out = $('length-readout');
    const start = parseTime($('f-start').value), end = parseTime($('f-end').value);
    const bar = out.querySelector('.len-bar i');
    const text = out.querySelector('.len-text');
    if (start === null || end === null) {
      out.classList.remove('is-bad');
      bar.style.width = '0%';
      text.textContent = 'Length appears here once both times are written as h:mm:ss';
      return;
    }
    const len = end - start;
    const ok = len >= MIN_LEN && len <= MAX_LEN;
    out.classList.toggle('is-bad', !ok);
    bar.style.width = Math.max(0, Math.min(100, (len / MAX_LEN) * 100)).toFixed(1) + '%';
    text.textContent = len <= 0 ? 'End is not after start'
      : `Length ${fmt(len)}` + (len > MAX_LEN ? ', over the 8:00 limit' : len < MIN_LEN ? ', under 0:30' : ', within 0:30 to 8:00');
  }
};

const PAGES = { home, topic: topicPage, segment: segmentPage, search: searchPage, saved: savedPage, curate: curatePage };

/* ---------- start ---------- */
// The footer lists every topic list, including any a curator started.
function renderFooterTopics() {
  document.querySelectorAll('[data-footer-topics]').forEach(ul => {
    ul.replaceChildren(...S.topics.map(t => h('li', null, h('a', { href: link.topic(t) }, t))));
  });
}

function renderPage() {
  const page = PAGES[S.page];
  if (!page) return;
  if (page.init) page.init(); else if (page.render) page.render();
}

function onLeave() { tick(); writePosition(); }

function start() {
  loadStored();
  restorePlayer(false);
  buildPlayer();
  renderFooterTopics();
  renderPage();
  tick();          // a segment that ended while the next page was opening moves on now
  refresh();
  const page = PAGES[S.page];
  if (page && page.afterRender) page.afterRender();
  setInterval(tick, 250);

  document.addEventListener('click', e => {
    // An angle chip on a topic list: scroll to that segment's card on the same page.
    const jump = e.target.closest('a[data-jump]');
    if (jump) {
      const card = document.getElementById(jump.dataset.jump);
      if (card) {
        e.preventDefault();
        const still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
        card.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
        history.replaceState(null, '', '#' + card.id);
        flash(card);
      }
      return;
    }
    // A whole card that opens a page, unless a link or button inside it was tapped.
    const card = e.target.closest('[data-href]');
    if (card && !e.target.closest('a, button')) { location.href = card.dataset.href; return; }
    const playBtn = e.target.closest('[data-play]');
    if (playBtn) { playSegment(playBtn.dataset.play); return; }
    const saveBtn = e.target.closest('[data-save]');
    if (saveBtn) { const seg = byId(saveBtn.dataset.save); if (seg) toggleSave(seg); return; }
    const unsave = e.target.closest('[data-unsave]');
    if (unsave) { removeSaved(unsave.dataset.unsave); return; }
    if (e.target.closest('[data-clear-search]') && S.page === 'search') { searchPage.clear(); return; }
    if (e.target.closest('[data-reset]')) {
      if (!window.confirm('Reset the prototype? This clears where you stopped, your saved episodes and the segments you added, in this browser only.')) return;
      [KEY_POS, KEY_SAVED, KEY_ADDED].forEach(k => local.del(k));
      session.del(SKEY_ENDED);
      S.player.id = null; S.player.ended = false; S.player.paused = false;
      location.href = link.home;
    }
  });

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') onLeave(); });
  window.addEventListener('pagehide', onLeave);
  // Coming back with the browser's Back button can show this page from memory: read the latest state again.
  window.addEventListener('pageshow', e => {
    if (!e.persisted) return;
    loadStored();
    restorePlayer(true);
    renderFooterTopics();
    if (S.page === 'search') searchPage.update();
    else if (S.page !== 'curate') renderPage();
    tick();
    refresh();
  });
}

start();
})();
