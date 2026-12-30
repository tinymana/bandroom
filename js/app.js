// Bandroom: boot, routing, the landing page, joining a band, and the band screen.
import * as api from './api.js';
import { S, h, icon, toast, fail, errText, confirmSheet, field, href, go, reload, save, savedBands, rememberBand, forgetBand,
  fmtBytes, ago, mark, topBar, sheetOpen, pollLive, put, swap, sheet } from './core.js';
import { takesView, takeView, openRecorder } from './takes.js';
import { songsView, songView, setlistView } from './songs.js';
import { ideasView } from './ideas.js';
import { planView } from './plan.js';
import { toolsView } from './tools.js';
import { openBandSession } from './session.js';

const app = document.getElementById('app');
const VIEWS = { takes: takesView, take: takeView, songs: songsView, song: songView, setlist: setlistView, ideas: ideasView, plan: planView, tools: toolsView, band: bandView, jam: jamView };
const TABS = [['takes', 'Takes', 'takes'], ['songs', 'Songs', 'songs'], ['ideas', 'Ideas', 'ideas'], ['plan', 'Schedule', 'plan'], ['tools', 'Tools', 'tools']];
const TAB_OF = { take: 'takes', song: 'songs', setlist: 'songs', band: null, jam: 'takes' };
let cleanup = null;

function parse() {
  const m = /^#\/b\/([A-Za-z0-9_-]{16,64})(?:\/([a-z]+))?(?:\/([0-9a-f-]{36}))?/.exec(location.hash);
  return m ? { token: m[1], view: VIEWS[m[2]] ? m[2] : 'takes', id: m[3] || null } : { token: null };
}

// Someone coming back goes straight to their band. The home page is one tap away on the band screen.
if (!location.hash) { const last = savedBands().find((b) => b.memberId); if (last) history.replaceState(null, '', `#/b/${last.token}/takes`); }

async function route() {
  if (cleanup) { try { cleanup(); } catch (e) { console.error(e); } cleanup = null; }
  document.querySelectorAll('.scrim').forEach((s) => s.remove());
  const r = parse();
  window.scrollTo(0, 0);
  if (!r.token) { S.token = null; S.data = null; document.title = 'Bandroom'; return landing(); }
  if (r.token !== S.token) {
    S.token = r.token; S.data = null; S.events = [];
    const known = savedBands().find((b) => b.token === r.token);
    S.me = known && known.memberId ? { id: known.memberId, name: known.memberName } : null;
  }
  if (!S.me) return join();
  if (!S.data) {
    swap(app, h('p', { class: 'boot' }, 'Opening the bandroom…'));
    try { await reload(); }
    catch (e) {
      if (e.code === 'band_not_found') forgetBand(S.token);
      return problem(e);
    }
    if (!S.data.members.some((m) => m.id === S.me.id)) { S.me = null; rememberBand({ memberId: null }); return join(); }
  } else if (Date.now() - S.loadedAt > 15000) reload().catch(() => {});
  S.route = r;
  document.title = `${S.data.band.name} · Bandroom`;
  const root = h('div', {});
  const tab = r.view in TAB_OF ? TAB_OF[r.view] : r.view;
  const showFab = ['takes', 'songs', 'ideas', 'plan'].includes(r.view);
  swap(app, h('div', { class: 'shell' }, root),
    showFab ? h('div', { class: 'fab-wrap' }, h('div', { class: 'fab-in' }, h('button', { class: 'rec-btn', 'aria-label': 'Record', onclick: () => openRecorder({}) }, h('span')))) : null,
    h('nav', { class: 'nav', 'aria-label': 'Bandroom' }, h('div', { class: 'nav-in' }, TABS.map(([v, label, ic]) => h('a', { href: href(v), 'aria-current': v === tab ? 'page' : null }, icon(ic), label)))));
  try { cleanup = VIEWS[r.view](root, r.id) || null; } catch (e) { console.error(e); put(root, h('p', { class: 'muted' }, 'Something broke on this screen. Pull to refresh.')); }
}

let retryTimer = null;
function problem(e) {
  clearTimeout(retryTimer);
  const waiting = e.code === 'server_down' || e.code === 'offline';
  if (waiting) retryTimer = setTimeout(() => { if (app.querySelector('.problem')) { S.data = null; route(); } }, 15000);
  swap(app, h('div', { class: 'shell' }, h('div', { class: 'empty problem', style: 'padding-top:18vh' }, mark(), h('strong', {}, e.code === 'band_not_found' ? 'That link doesn’t open a bandroom' : 'Can’t get in right now'), errText(e),
    waiting ? h('p', { style: 'margin:8px 0 0' }, 'Your recordings are safe. This page keeps trying by itself.') : null,
    h('div', { class: 'row', style: 'margin-top:16px' }, h('button', { class: 'btn', onclick: () => { S.data = null; route(); } }, 'Try again'), h('a', { class: 'btn quiet', href: '#/' }, 'Bandroom home')))));
}

// ---------- landing page ----------
function landing() {
  const bands = savedBands().filter((b) => b.memberId);
  const st = { band: '', name: '', plays: '' };
  const feature = (img, title, text, flip) => h('section', { class: 'feature' + (flip ? ' flip' : '') }, h('img', { src: `img/${img}.jpg`, alt: '', loading: 'lazy', width: 1280, height: 720 }), h('div', {}, h('h2', {}, title), h('p', {}, text)));
  const submit = async (e) => {
    e.preventDefault();
    if (!st.band.trim() || !st.name.trim()) return toast('Add a band name and your name');
    const btn = e.target.querySelector('button'); btn.disabled = true;
    try {
      const res = await api.rpc('create_band', { p_name: st.band, p_member: st.name, p_instrument: st.plays });
      S.token = res.token; S.me = { id: res.member.id, name: res.member.name }; S.data = null;
      rememberBand({ name: st.band.trim(), memberId: res.member.id, memberName: res.member.name });
      location.hash = `#/b/${res.token}/band`;
    } catch (err) { fail(err); btn.disabled = false; }
  };
  const input = (prop, placeholder, max) => h('input', { type: 'text', maxlength: max, placeholder, autocomplete: 'off', oninput: (e) => { st[prop] = e.target.value; } });
  swap(app, h('div', { class: 'land' },
    h('header', { class: 'land-top' }, h('img', { class: 'm', src: 'img/mark.webp', alt: '' }), h('img', { class: 'w', src: 'img/wordmark.webp', alt: 'Bandroom' })),
    bands.length ? h('div', { class: 'card', style: 'margin-bottom:18px' }, h('h3', {}, 'Your bands on this device'),
      bands.map((b) => h('a', { class: 'item row', href: `#/b/${b.token}/takes`, style: 'padding:10px 0' }, h('span', { class: 't grow' }, b.name || 'Your band'), h('span', { class: 'muted small' }, 'as ' + (b.memberName || 'you')), icon('down', 'r90')))) : null,
    h('section', { class: 'hero', style: 'background-image:url(img/hero.jpg)' },
      h('div', { class: 'hero-in' },
        h('h1', {}, 'Hit record. Play. Hear it back together.'),
        h('p', {}, 'Bandroom records your practice, shares every take with the band, and keeps your songs, ideas and next rehearsal in one place. No accounts. One link for everyone.'),
        h('a', { class: 'btn primary', href: '#start', onclick: (e) => { e.preventDefault(); document.getElementById('start').scrollIntoView({ behavior: 'smooth' }); } }, 'Open your bandroom'))),
    feature('recording', 'Set the phone down and play', 'Tap once. Bandroom starts recording when the band comes in and stops when you stop, so every song lands as its own take. It works out the tempo and key while you play.'),
    feature('basement', 'Every phone is a mic', 'Open a band session and everyone’s phone records at once, one by the drums, one by the amp, one by the singer. Bandroom lines them up and gives you a stem for each, ready to mix.', true),
    feature('couch', 'Everyone hears it on the ride home', 'Takes show up for the whole band the moment they’re saved. One invite link gets a bandmate in. No sign-ups, no passwords.'),
    feature('feedback', 'Say it at the exact second', 'Tap the spot where the chorus rushes and leave a note right there. Loop the tricky bar, slow it to half speed, and work it out.', true),
    feature('table', 'Songs, setlists and half-finished ideas', 'Hum a riff and send it to the band in seconds. Keep chord charts that transpose in a tap, lyrics, and a setlist for Friday.'),
    feature('stage', 'Find a night that works', 'Throw out a few times. Everyone taps in, maybe or out, and you lock one in. Practices and gigs go straight into your calendar.', true),
    feature('listening', 'A tuner and a click, always in reach', 'Tune your guitar or bass, tap in a tempo, look up the chords for any key, and find out the tempo and key of whatever’s playing.'),
    h('section', { class: 'start', id: 'start' },
      h('h2', {}, 'Open your bandroom'), h('p', { class: 'muted' }, 'Takes ten seconds. Then send the invite link to the band.'),
      h('form', { class: 'stack', onsubmit: submit, style: 'clear:both' },
        field('Band name', input('band', 'The Night Shift', 60)), field('Your name', input('name', 'Ian', 40)), field('What you play (optional)', input('plays', 'Guitar', 40)),
        h('button', { class: 'btn primary block' }, 'Open the bandroom')),
      h('p', { class: 'muted small', style: 'margin-top:16px' }, 'Got an invite link from a bandmate? Just open it on this phone.')),
    h('footer', {}, 'Bandroom is made by Tiny Mana Studios.')));
}

// ---------- joining through an invite link ----------
async function join() {
  swap(app, h('p', { class: 'boot' }, 'Knocking…'));
  let peek;
  try { peek = await api.rpc('peek', { p_token: S.token }); } catch (e) { return problem(e); }
  const st = { name: '', plays: '' };
  const enter = async (name, plays) => {
    try {
      const m = await api.rpc('join', { p_token: S.token, p_name: name, p_instrument: plays || null });
      S.me = { id: m.id, name: m.name }; S.data = null;
      rememberBand({ name: peek.name, memberId: m.id, memberName: m.name });
      route();
    } catch (e) { fail(e); }
  };
  swap(app, h('div', { class: 'shell', style: 'padding-top:8vh' },
    mark(),
    h('p', { class: 'muted', style: 'margin:0' }, 'You’re invited to'), h('h1', { style: 'font-size:38px;line-height:1.05;margin-bottom:22px;overflow-wrap:anywhere' }, peek.name),
    peek.members.length ? h('div', { class: 'card' }, h('h3', {}, 'Already in the band? Tap your name'),
      h('div', { class: 'row wrap' }, peek.members.map((m) => h('button', { class: 'btn', onclick: () => enter(m.name) }, m.name)))) : null,
    h('form', { class: 'card stack', onsubmit: (e) => { e.preventDefault(); if (!st.name.trim()) return toast('Add your name'); enter(st.name, st.plays); } },
      h('h3', {}, 'New here?'),
      field('Your name', h('input', { type: 'text', maxlength: 40, autocomplete: 'off', oninput: (e) => { st.name = e.target.value; } })),
      field('What you play (optional)', h('input', { type: 'text', maxlength: 40, placeholder: 'Drums', autocomplete: 'off', oninput: (e) => { st.plays = e.target.value; } })),
      h('button', { class: 'btn primary block' }, 'Come in'))));
}

// ---------- band: invite link, members, settings ----------
function bandView(root) {
  const b = S.data.band, link = `${location.origin}${location.pathname}#/b/${S.token}`;
  const me = S.data.members.find((m) => m.id === S.me.id) || {};
  const copy = async () => { try { await navigator.clipboard.writeText(link); toast('Invite link copied'); } catch { toast('Press and hold the link to copy it'); } };
  const share = async () => { if (navigator.share) { try { await navigator.share({ title: `${b.name} on Bandroom`, text: `Join ${b.name}’s bandroom to hear our takes:`, url: link }); } catch { /* cancelled */ } } else copy(); };
  const owner = S.data.members[0], mine = owner && owner.id === S.me.id; // whoever opened the band looks after it
  const nameIn = h('input', { type: 'text', value: me.name || S.me.name, maxlength: 40 }), playsIn = h('input', { type: 'text', value: me.instrument || '', maxlength: 40, placeholder: 'Bass' }), bandIn = h('input', { type: 'text', value: b.name, maxlength: 60 });
  const saveMe = async (e) => { e.preventDefault(); if (!nameIn.value.trim()) return toast('Add your name first'); document.activeElement?.blur(); try { const r = await save('member', { name: nameIn.value, instrument: playsIn.value }); S.me.name = r.name; rememberBand({ memberName: r.name }); await reload(); toast('Saved'); } catch (err) { fail(err); } };
  const saveBand = async (e) => { e.preventDefault(); if (!bandIn.value.trim()) return toast('Give the band a name first'); document.activeElement?.blur(); try { await save('band', { name: bandIn.value }); await reload(); toast('Saved'); } catch (err) { fail(err); } };
  const removeMember = async (m) => {
    if (!(await confirmSheet(`Remove ${m.name} from ${b.name}? Their recordings and notes stay.`, 'Remove'))) return;
    try { await api.rpc('remove_member', { p_token: S.token, p_member: S.me.id, p_target: m.id }); await reload(); route(); setTimeout(() => sheet(`${m.name} is out`, (close) => h('div', { class: 'stack' }, h('p', { style: 'margin:0' }, 'They can still come back with the old invite link. To keep them out, make a new link and send it to everyone else.'), h('div', { class: 'row' }, h('button', { class: 'btn grow', onclick: () => close() }, 'Keep the link'), h('button', { class: 'btn primary grow', onclick: () => { close(); newLink(); } }, 'Make a new link')))), 90); } catch (err) { fail(err); }
  };
  const newLink = async () => {
    if (!(await confirmSheet('Make a new invite link? The old one stops working right away, so everyone else will need the new one to get back in.', 'Make a new link', false))) return;
    try { const token = await api.rpc('new_link', { p_token: S.token, p_member: S.me.id }), old = S.token; S.token = token; rememberBand({ name: b.name, memberId: S.me.id, memberName: S.me.name }); forgetBand(old); location.hash = `#/b/${token}/band`; setTimeout(() => toast('New link ready. Send it to the band.'), 120); } catch (err) { fail(err); }
  };
  const deleteBand = () => sheet(`Delete ${b.name}?`, (close) => {
    const typed = h('input', { type: 'text', autocomplete: 'off', placeholder: b.name, oninput: () => { btn.disabled = typed.value.trim().toLowerCase() !== b.name.trim().toLowerCase(); } });
    const btn = h('button', { class: 'btn danger block', disabled: true, onclick: async () => {
      btn.disabled = true; btn.textContent = 'Deleting…';
      try { await api.fn('files', { action: 'delete_band', token: S.token, member_id: S.me.id }); forgetBand(S.token); close(); location.hash = '#/'; setTimeout(() => toast('Band deleted'), 120); } catch (err) { fail(err); btn.disabled = false; btn.textContent = 'Delete everything'; }
    } }, 'Delete everything');
    return h('div', { class: 'stack' }, h('p', { style: 'margin:0' }, `Every recording, song, idea and date is deleted for all ${S.data.members.length} ${S.data.members.length === 1 ? 'member' : 'members'}. This can’t be undone.`), field('Type the band name to confirm', typed), btn);
  });
  const pct = Math.min(100, Math.round(b.used_bytes / b.quota_bytes * 100));
  put(root, topBar(b.name, 'takes'),
    h('div', { class: 'card' }, h('h3', {}, 'Invite the band'),
      h('p', { class: 'muted small' }, 'Anyone with this link can hear your recordings and add to the bandroom, so only send it to the band.'),
      h('input', { type: 'text', readonly: true, value: link, 'aria-label': 'Invite link', onfocus: (e) => e.target.select() }),
      h('div', { class: 'row', style: 'margin-top:12px' }, h('button', { class: 'btn primary grow', onclick: share }, icon('share'), 'Send invite'), h('button', { class: 'btn grow', onclick: copy }, 'Copy link'))),
    h('div', { class: 'card' }, h('h3', {}, 'Who’s in'),
      h('div', { class: 'list' }, S.data.members.map((m) => h('div', { class: 'item row', style: 'padding:9px 0' }, h('div', { class: 'grow' }, h('div', { class: 't', style: 'font-size:17px' }, m.name, m.id === S.me.id ? h('span', { class: 'muted', style: 'font-weight:400' }, ' (you)') : null),
        h('div', { class: 'meta' }, m.instrument ? h('span', {}, m.instrument) : null, h('span', {}, 'here ' + ago(m.last_seen)))),
        mine && m.id !== S.me.id ? h('button', { class: 'btn quiet sm', 'aria-label': 'Remove ' + m.name, onclick: () => removeMember(m) }, 'Remove') : null)))),
    h('form', { class: 'card stack', onsubmit: saveMe }, h('h3', {}, 'You'), field('Your name', nameIn), field('What you play', playsIn), h('button', { class: 'btn block' }, 'Save')),
    h('div', { class: 'card stack' }, h('h3', {}, 'The band'), h('form', { class: 'row', style: 'align-items:flex-end', onsubmit: saveBand }, h('div', { class: 'grow' }, field('Band name', bandIn)), h('button', { class: 'btn' }, 'Save')),
      h('div', {}, h('div', { class: 'row between small muted', style: 'margin-bottom:6px' }, h('span', {}, 'Recording space'), h('span', {}, `${fmtBytes(b.used_bytes)} of ${fmtBytes(b.quota_bytes)}`)), h('div', { class: 'bar' }, h('i', { style: `width:${pct}%` })))),
    h('div', { class: 'row wrap', style: 'margin-top:18px' },
      h('a', { class: 'btn quiet', href: '#/' }, 'Bandroom home'),
      h('button', { class: 'btn quiet', onclick: async () => { if (await confirmSheet('Forget this band on this device? Nothing is deleted, and the invite link gets you back in.', 'Forget', false)) { forgetBand(S.token); location.hash = '#/'; } } }, 'Leave on this device')),
    mine ? h('div', { class: 'row wrap', style: 'margin-top:10px' }, h('button', { class: 'btn quiet', onclick: newLink }, 'Make a new invite link'), h('button', { class: 'btn danger', onclick: deleteBand }, 'Delete this band')) : null);
}

// A link to #/b/…/jam/<session> opens the takes list with the band session on top.
function jamView(root, id) { const stop = takesView(root); setTimeout(() => openBandSession(id ? { sessionId: id } : {}), 0); return stop; }

// ---------- go ----------
window.addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.token && S.me && S.data && Date.now() - S.loadedAt > 20000) reload().catch(() => {}); });
setInterval(() => { if (!document.hidden && S.token && S.me && S.data && !sheetOpen() && Date.now() - S.loadedAt > 40000) reload().catch(() => {}); }, 15000);
setInterval(() => { if (!document.hidden && S.token && S.me && S.data && S.route.view === 'takes' && !sheetOpen()) pollLive(); }, 10000);
route();
