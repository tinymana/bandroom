// Shared state and small UI helpers used by every screen.
import * as api from './api.js';

export const APP_NAME = 'Bandroom';
export const S = { token: null, me: null, data: null, events: [], live: null, features: {}, route: { view: 'home', id: null }, loadedAt: 0, ai: null };

// ---------- DOM ----------
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'selected') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids);
  return el;
}
function add(el, kids) {
  for (const k of kids) {
    if (k == null || k === false) continue;
    if (Array.isArray(k)) add(el, k);
    else el.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
}

/** Append, and replace contents: both skip nulls and flatten lists. */
export const put = (el, ...kids) => add(el, kids);
export const swap = (el, ...kids) => { el.replaceChildren(); add(el, kids); };

const ICONS = {
  back: 'M15 5l-7 7 7 7', close: 'M6 6l12 12M18 6L6 18', plus: 'M12 5v14M5 12h14',
  takes: 'M3 12h2M7 7v10M11 4v16M15 8v8M19 10v4M22 12h0', songs: 'M9 18V6l10-2v12M9 18a3 3 0 11-6 0 3 3 0 016 0zM19 16a3 3 0 11-6 0 3 3 0 016 0z',
  ideas: 'M9 18h6M10 21h4M12 3a6 6 0 00-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.500A6 6 0 0012 3z',
  plan: 'M5 5h14a1 1 0 011 1v13a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1zM4 10h16M8 3v4M16 3v4',
  tools: 'M12 3l6 18H6l6-18zM12 14l6-7M9 21h6', people: 'M16 19v-1a4 4 0 00-4-4H7a4 4 0 00-4 4v1M9.5 10a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM21 19v-1a4 4 0 00-3-3.800M15.5 3.200a3.5 3.5 0 010 6.7',
  upload: 'M12 16V4M7 9l5-5 5 5M5 20h14', download: 'M12 4v12M7 11l5 5 5-5M5 20h14', share: 'M12 15V3M8 7l4-4 4 4M5 12v7a1 1 0 001 1h12a1 1 0 001-1v-7',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', up: 'M6 15l6-6 6 6', down: 'M6 9l6 6 6-6', check: 'M5 12l5 5 9-10',
  back10: 'M11 5L6 9l5 4M6 9h7a5 5 0 110 10h-2', fwd10: 'M13 5l5 4-5 4M18 9h-7a5 5 0 100 10h2', mic: 'M12 3a3 3 0 00-3 3v6a3 3 0 006 0V6a3 3 0 00-3-3zM5 11a7 7 0 0014 0M12 18v3',
  spark: 'M12 3l1.8 5.200L19 10l-5.2 1.800L12 17l-1.8-5.200L5 10l5.2-1.800L12 3zM19 16l.800 2.200L22 19l-2.2.800L19 22l-.800-2.200L16 19l2.2-.800L19 16z',
  loop: 'M17 2l4 4-4 4M3 11V9a4 4 0 014-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 01-4 4H3', edit: 'M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4',
};
export function icon(name, cls = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'i ' + cls); svg.setAttribute('aria-hidden', 'true');
  if (name === 'play' || name === 'pause') {
    svg.setAttribute('class', 'i fill ' + cls);
    svg.innerHTML = name === 'play' ? '<path d="M8 5.500v13a1 1 0 001.5.900l11-6.500a1 1 0 000-1.800l-11-6.500A1 1 0 008 5.500z"/>' : '<rect x="6" y="5" width="4.5" height="14" rx="1"/><rect x="13.5" y="5" width="4.5" height="14" rx="1"/>';
  } else {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', ICONS[name] || ''); svg.append(p);
  }
  return svg;
}

// ---------- formatting ----------
export function fmtTime(sec) {
  if (sec == null || !isFinite(sec)) return '–:––';
  sec = Math.max(0, Math.round(sec));
  const hh = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (hh ? hh + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
}
const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
export function fmtDay(iso) {
  const d = new Date(iso), diff = Math.round((dayStart(new Date()) - dayStart(d)) / 864e5);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff === -1) return 'Tomorrow';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}
export const fmtClock = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
export const fmtWhen = (iso) => `${fmtDay(iso)}, ${fmtClock(iso)}`;
export function fmtBytes(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(1) + ' GB';
  if (n >= 1e6) return Math.round(n / 1e6) + ' MB';
  return Math.max(1, Math.round(n / 1e3)) + ' KB';
}
export const fmtBpm = (b) => (b == null ? null : String(Math.round(Number(b) * 2) / 2).replace(/\.0$/, ''));
export const STATUS = { idea: 'Idea', learning: 'Learning', tight: 'Tight', gig: 'Gig-ready' };

// ---------- messages ----------
const ERRORS = {
  offline: 'You’re offline. Check your connection and try again.',
  server_down: 'Bandroom’s server isn’t answering. It’s not your connection. Try again in a minute.',
  band_not_found: "This band link doesn't work. Ask a bandmate to send it again.",
  member_not_found: "This phone isn't in the band any more. Open the invite link again to rejoin.",
  too_many_bands: 'Too many new bands from this connection today. Try again tomorrow.',
  band_full: 'This band already has 40 members.',
  too_big: 'That recording is too big to upload (200 MB limit).',
  band_storage_full: "Your band's recording space is full. Delete some old takes to make room.",
  bad_type: "That file type isn't supported. Try MP3, M4A, WAV or WebM.",
  upload_failed: "The upload didn't finish. Stay on this screen and try again.",
  upload_missing: "The upload didn't finish. Try again.",
  ai_not_set_up: "AI ideas aren't switched on for Bandroom yet.",
  daily_limit: 'Your band has used all of today\'s AI ideas. They reset tomorrow.',
  ai_failed: "The AI didn't answer. Try again in a moment.",
  not_yours: 'Only the person who recorded this can delete it.',
  owner_only: 'Only the person who opened the band can do that.',
  delete_failed: 'That didn’t delete. Try again.',
  title_required: 'Give it a name first.',
  split_not_set_up: "Splitting songs isn't switched on for Bandroom yet.",
  split_too_long: 'That one is too big to split. Keep it under 10 minutes and 60 MB.',
  split_limit: 'Your band has used its 5 splits for this month.',
  split_busy: 'Bandroom has hit its splits for today. Try again tomorrow.',
  split_working: 'This song is already being split. Give it a few minutes.',
  not_found: "That's gone. A bandmate may have deleted it.",
};
export const errText = (e) => ERRORS[e && e.code] || ERRORS[e && e.message] || 'Something went wrong. Try again.';

let toastTimer;
export function toast(msg, isError) {
  document.querySelector('.toast')?.remove();
  const el = h('div', { class: 'toast' + (isError ? ' err' : ''), role: 'status' }, msg);
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), isError ? 5200 : 2600);
}
export const fail = (e) => { console.error(e); toast(errText(e), true); };

/** Bottom sheet. build(close) returns the content. */
export function sheet(title, build, opts = {}) {
  document.querySelector('.toast')?.remove();
  const scrim = h('div', { class: 'scrim' });
  let closed = false;
  const close = (result) => {
    if (closed) return; closed = true;
    scrim.remove(); document.removeEventListener('keydown', onKey);
    if (stale && !sheetOpen()) { stale = false; listeners.forEach((f) => f()); }
    opts.onClose && opts.onClose(result);
  };
  const onKey = (e) => { if (e.key === 'Escape' && !opts.sticky) close(); };
  const body = h('div', { class: 'sheet' + (opts.full ? ' full' : ''), role: 'dialog', 'aria-label': title });
  if (title != null) body.append(h('div', { class: 'sheet-head' }, h('h3', {}, title),
    h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => (opts.beforeClose ? opts.beforeClose(close) : close()) }, icon('close'))));
  add(body, [build(close)]);
  scrim.append(body);
  if (!opts.sticky) scrim.addEventListener('click', (e) => { if (e.target === scrim) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(scrim);
  return { close, body };
}
export const sheetOpen = () => !!document.querySelector('.scrim');

export function confirmSheet(question, actionLabel, danger = true) {
  return new Promise((resolve) => {
    let answer = false;
    sheet(question, (close) => h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { class: 'btn grow', onclick: () => close() }, 'Cancel'),
      h('button', { class: 'btn grow ' + (danger ? 'danger' : 'primary'), onclick: () => { answer = true; close(); } }, actionLabel)),
    { onClose: () => resolve(answer) });
  });
}

export function field(label, input) { return h('label', { class: 'field' }, label, input); }
export function select(options, value, onchange, attrs = {}) {
  const el = h('select', { ...attrs, onchange: (e) => onchange && onchange(e.target.value) },
    options.map((o) => { const [v, t] = Array.isArray(o) ? o : [o, o]; return h('option', { value: v, selected: String(v) === String(value ?? '') }, t); }));
  return el;
}
export function seg(options, value, onchange) {
  const el = h('div', { class: 'seg', role: 'group' });
  const draw = (cur) => el.replaceChildren(...options.map(([v, t]) => h('button', { type: 'button', 'aria-pressed': String(v === cur), onclick: () => { draw(v); onchange(v); } }, t)));
  draw(value);
  return el;
}

// ---------- navigation ----------
export const href = (path = 'takes') => `#/b/${S.token}/${path}`;
export const go = (path) => { location.hash = href(path); };

// ---------- data ----------
const listeners = new Set();
let stale = false;
export const onData = (fnc) => { listeners.add(fnc); return () => listeners.delete(fnc); };

export async function reload() {
  const [data, events, live] = await Promise.all([
    api.rpc('state', { p_token: S.token, p_member: S.me?.id || null }),
    api.rpc('events', { p_token: S.token }),
    api.rpc('live', { p_token: S.token }).catch(() => null),
  ]);
  S.data = data; S.events = events || []; S.live = live; S.loadedAt = Date.now();
  rememberBand({ name: data.band.name });
  listeners.forEach((f) => f());
  loadFeatures();
  return data;
}
/** Which paid extras are switched on. Their buttons stay hidden otherwise. */
let featuresAt = 0;
async function loadFeatures() {
  if (Date.now() - featuresAt < 600000) return;
  if (!featuresAt) S.features = local('features') || {};
  featuresAt = Date.now();
  try {
    const r = await api.fn('spark', { action: 'status', token: S.token }), next = { ai: !!r.ready, split: !!r.split };
    if (JSON.stringify(next) !== JSON.stringify(S.features)) { S.features = next; local('features', next); listeners.forEach((f) => f()); }
  } catch { featuresAt = 0; }
}
export const save = (kind, data) => api.rpc('save', { p_token: S.token, p_member: S.me.id, p_kind: kind, p_data: data });
export const remove = (kind, id) => api.rpc('delete', { p_token: S.token, p_kind: kind, p_id: id });
export const songById = (id) => S.data?.songs.find((s) => s.id === id);
export const takeById = (id) => S.data?.takes.find((t) => t.id === id);
export const memberName = (id) => S.data?.members.find((m) => m.id === id)?.name || 'Someone';
export const songOptions = (none = 'No song') => [['', none], ...(S.data?.songs || []).map((s) => [s.id, s.title])];

// ---------- this device ----------
const LS = 'bandroom.bands';
export function savedBands() { try { return JSON.parse(localStorage.getItem(LS)) || []; } catch { return []; } }
function writeBands(list) { try { localStorage.setItem(LS, JSON.stringify(list)); } catch { /* private mode */ } }
export function rememberBand(patch) {
  if (!S.token) return;
  const list = savedBands(), i = list.findIndex((b) => b.token === S.token);
  const entry = { ...(i >= 0 ? list[i] : { token: S.token }), ...patch, at: Date.now() };
  if (i >= 0) list.splice(i, 1);
  list.unshift(entry); writeBands(list.slice(0, 12));
}
export function forgetBand(token) { writeBands(savedBands().filter((b) => b.token !== token)); }
export function local(key, value) {
  const k = `bandroom.${key}`;
  try {
    if (value === undefined) return JSON.parse(localStorage.getItem(k));
    localStorage.setItem(k, JSON.stringify(value));
  } catch { /* private mode */ }
  return value ?? null;
}

/** Draws a screen now and again whenever band data changes (unless someone is typing in it). */
export function liveView(root, draw) {
  const run = () => { root.replaceChildren(); draw(root); };
  run();
  return onData(() => {
    const a = document.activeElement;
    if (a && root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
    if (sheetOpen()) { stale = true; return; } // redraw when the sheet closes
    const y = window.scrollY; run(); window.scrollTo(0, y);
  });
}
export const mark = () => h('img', { class: 'mark', src: 'img/mark.webp', alt: '', width: 400, height: 400 });
export function topBar(title, backPath, ...actions) {
  return h('div', { class: 'top' },
    backPath != null ? h('a', { class: 'icon-btn', href: href(backPath), 'aria-label': 'Back' }, icon('back')) : null,
    h('h1', { class: 'grow' }, title), actions);
}
export const ago = (iso) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 90) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  return fmtDay(iso);
};

/** Opens the phone's share sheet (group text, WhatsApp…) with a link straight to a take or idea. */
export async function shareToBand(title, path, message) {
  const url = `${window.location.origin}${window.location.pathname}${href(path)}`;
  if (navigator.share) {
    try { await navigator.share({ title, text: message || `${title} (${S.data.band.name} on Bandroom)`, url }); return; }
    catch (e) { if (e && e.name === 'AbortError') return; }
  }
  const full = message ? `${message} ${url}` : url;
  try { await navigator.clipboard.writeText(full); toast('Copied. Paste it in the band chat.'); }
  catch { sheet('Copy this for the band', () => { const box = h('textarea', { readonly: true, onfocus: (e) => e.target.select() }); box.value = full; setTimeout(() => box.focus(), 50); return box; }); }
}
/** After something is posted: nobody gets a notification, so offer to text them. */
export function tellBand(heading, title, path, message) {
  setTimeout(() => sheet(heading, (close) => h('div', { class: 'stack' },
    h('p', { class: 'muted', style: 'margin:0' }, 'Bandroom doesn’t send notifications, so text the band to make sure they see it.'),
    h('div', { class: 'row' }, h('button', { class: 'btn grow', onclick: () => close() }, 'Not now'),
      h('button', { class: 'btn primary grow', onclick: () => { close(); shareToBand(title, path, message); } }, icon('share'), 'Text the band')))), 90);
}

/** Checks for an open band session between full reloads, so the join banner shows up fast. */
export async function pollLive() {
  try { const live = await api.rpc('live', { p_token: S.token }); if (JSON.stringify(live) !== JSON.stringify(S.live)) { S.live = live; listeners.forEach((f) => f()); } } catch { /* next time */ }
}
export function ribbon(g, w) {
  const grad = g.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, '#8873fd'); grad.addColorStop(0.52, '#f54ad8'); grad.addColorStop(1, '#feb369');
  return grad;
}
