// Schedule: propose times for a practice or gig, everyone answers in / maybe / out, lock one in.
import * as api from './api.js';
import { S, h, icon, sheet, toast, fail, confirmSheet, field, select, seg, reload, fmtDay, fmtClock, liveView, mark, topBar, put, swap, tellBand } from './core.js';

const KINDS = [['practice', 'Practice'], ['gig', 'Gig'], ['other', 'Other']];
const LENGTHS = [['60', '1 hour'], ['90', '1½ hours'], ['120', '2 hours'], ['180', '3 hours'], ['240', '4 hours'], ['360', '6 hours']];
// Spelled out, since a text may be read on another day than it was sent
const dated = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const pad = (n) => String(n).padStart(2, '0');
const toLocalInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const endOf = (e, slot) => new Date(new Date(slot.at).getTime() + e.duration_min * 60000);
const lastSlot = (e) => Math.max(...e.slots.map((s) => endOf(e, s).getTime()));
const firstSlot = (e) => { const c = e.confirmed_slot && e.slots.find((s) => s.id === e.confirmed_slot); return new Date((c || e.slots[0]).at).getTime(); };

export function planView(root) {
  return liveView(root, () => {
    put(root, topBar('Schedule', null), h('button', { class: 'btn primary block', onclick: () => eventSheet() }, icon('plus'), 'Plan a practice or gig'));
    const now = Date.now();
    const upcoming = S.events.filter((e) => lastSlot(e) >= now).sort((a, b) => firstSlot(a) - firstSlot(b));
    const past = S.events.filter((e) => lastSlot(e) < now).sort((a, b) => firstSlot(b) - firstSlot(a));
    if (!upcoming.length) put(root, h('div', { class: 'empty' }, mark(), h('strong', {}, 'Nothing on the calendar'), 'Throw out a time or three. Everyone taps in, maybe or out, and you lock in the one that works.'));
    else put(root, h('div', { style: 'margin-top:16px' }, upcoming.map(eventCard)));
    if (past.length) put(root, h('h2', { class: 'sec' }, 'Earlier'), h('div', { class: 'list' }, past.slice(0, 30).map((e) => h('div', { class: 'item' }, h('div', { class: 't' }, e.title), h('div', { class: 'meta' }, h('span', {}, fmtDay(new Date(firstSlot(e)).toISOString())), e.place ? h('span', {}, e.place) : null)))));
  });
}

function eventCard(e) {
  const members = S.data.members;
  const locked = e.confirmed_slot && e.slots.find((s) => s.id === e.confirmed_slot);
  const poll = !locked && e.slots.length > 1;
  const answer = (slotId, memberId) => e.rsvps.find((r) => r.slot_id === slotId && r.member_id === memberId)?.answer;
  const names = (slotId, a) => members.filter((m) => answer(slotId, m.id) === a).map((m) => m.name);

  async function rsvp(slot, a) {
    const mine = answer(slot.id, S.me.id), next = mine === a ? '' : a;
    e.rsvps = e.rsvps.filter((r) => !(r.slot_id === slot.id && r.member_id === S.me.id));
    if (next) e.rsvps.push({ slot_id: slot.id, member_id: S.me.id, answer: next });
    card.replaceWith(eventCard(e)); // show it right away
    try { await api.rpc('rsvp', { p_token: S.token, p_member: S.me.id, p_event: e.id, p_slot: slot.id, p_answer: next }); reload().catch(() => {}); } catch (err) { fail(err); reload().catch(() => {}); }
  }
  async function lock(slotId) {
    try { await api.rpc('save_event', { p_token: S.token, p_member: S.me.id, p_data: { id: e.id, confirmed_slot: slotId } }); await reload(); if (slotId) { const s = e.slots.find((x) => x.id === slotId); tellBand('Locked in', e.title, 'plan', `${e.title} is on: ${dated(s.at)}${e.place ? ', ' + e.place : ''}.`); } } catch (err) { fail(err); }
  }

  const slotRow = (slot) => {
    const mine = answer(slot.id, S.me.id), yes = names(slot.id, 'yes'), maybe = names(slot.id, 'maybe'), no = names(slot.id, 'no');
    const waiting = members.filter((m) => !answer(slot.id, m.id)).map((m) => m.name);
    const btn = (a, label) => h('button', { class: a, 'aria-pressed': String(mine === a), onclick: () => rsvp(slot, a) }, label);
    return h('div', { class: 'slot' + (locked ? ' locked' : '') },
      h('div', { class: 'row between' },
        h('div', { class: 'when' }, `${fmtDay(slot.at)} · ${fmtClock(slot.at)}–${fmtClock(endOf(e, slot).toISOString())}`),
        poll ? h('button', { class: 'btn sm', onclick: () => lock(slot.id) }, 'Lock in') : null),
      h('div', { class: 'rsvp' }, btn('yes', 'In'), btn('maybe', 'Maybe'), btn('no', 'Out')),
      h('div', { class: 'who-in' },
        yes.length ? [h('b', {}, 'In: '), yes.join(', ')] : null,
        maybe.length ? [yes.length ? ' · ' : '', h('b', {}, 'Maybe: '), maybe.join(', ')] : null,
        no.length ? [yes.length || maybe.length ? ' · ' : '', h('b', {}, 'Out: '), no.join(', ')] : null,
        waiting.length ? [yes.length || maybe.length || no.length ? ' · ' : '', 'Waiting on ', waiting.join(', ')] : null));
  };

  const card = h('div', { class: 'card' },
    h('div', { class: 'row', style: 'margin-bottom:4px' },
      h('h3', { class: 'grow', style: 'margin:0' }, e.title),
      e.kind !== 'practice' ? h('span', { class: 'chip ' + (e.kind === 'gig' ? 'gig' : '') }, e.kind === 'gig' ? 'Gig' : 'Other') : null,
      h('button', { class: 'icon-btn', style: 'margin:-8px -8px -8px 0', 'aria-label': 'Edit ' + e.title, onclick: () => eventSheet(e) }, icon('edit'))),
    e.place ? h('p', { class: 'muted', style: 'margin:0' }, e.place) : null,
    poll ? h('p', { class: 'small', style: 'margin:6px 0 0;color:var(--amber)' }, 'Which time works? Answer each one.') : null,
    (locked ? [locked] : e.slots).map(slotRow),
    e.notes ? h('p', { class: 'pre muted small', style: 'margin:8px 0 0' }, e.notes) : null,
    locked ? h('div', { class: 'row wrap', style: 'margin-top:12px' },
      h('a', { class: 'btn sm', href: icsUrl(e, locked), download: e.title.replace(/[^\w ]+/g, '').trim().replace(/\s+/g, '-') + '.ics' }, 'Add to calendar'),
      h('a', { class: 'btn sm', href: googleUrl(e, locked), target: '_blank', rel: 'noopener' }, 'Google Calendar'),
      e.slots.length > 1 ? h('button', { class: 'btn sm quiet', onclick: () => lock('') }, 'Reopen the vote') : null) : null);
  return card;
}

const stampUtc = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
function icsUrl(e, slot) {
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Bandroom//EN', 'BEGIN:VEVENT', `UID:${e.id}-${slot.id}@bandroom`, `DTSTAMP:${stampUtc(new Date())}`,
    `DTSTART:${stampUtc(new Date(slot.at))}`, `DTEND:${stampUtc(endOf(e, slot))}`, `SUMMARY:${esc(e.title + ' · ' + S.data.band.name)}`,
    e.place ? `LOCATION:${esc(e.place)}` : null, e.notes ? `DESCRIPTION:${esc(e.notes)}` : null, 'END:VEVENT', 'END:VCALENDAR'].filter(Boolean).join('\r\n');
  return 'data:text/calendar;charset=utf-8,' + encodeURIComponent(ics);
}
function googleUrl(e, slot) {
  const q = new URLSearchParams({ action: 'TEMPLATE', text: `${e.title} · ${S.data.band.name}`, dates: `${stampUtc(new Date(slot.at))}/${stampUtc(endOf(e, slot))}`, location: e.place || '', details: e.notes || '' });
  return 'https://calendar.google.com/calendar/render?' + q;
}

function eventSheet(existing) {
  const first = new Date(); first.setDate(first.getDate() + 1); first.setHours(19, 0, 0, 0);
  const st = existing
    ? { kind: existing.kind, title: existing.title, place: existing.place || '', notes: existing.notes || '', duration_min: String(existing.duration_min), slots: existing.slots.map((s) => ({ id: s.id, at: toLocalInput(new Date(s.at)) })) }
    : { kind: 'practice', title: 'Practice', place: '', notes: '', duration_min: '120', slots: [{ at: toLocalInput(first) }] };
  sheet(existing ? 'Edit' : 'Plan a practice or gig', (close) => {
    const title = h('input', { type: 'text', value: st.title, maxlength: 120, oninput: (e) => { st.title = e.target.value; } });
    const times = h('div', { class: 'stack' });
    const go = h('button', { class: 'btn primary block', onclick: async () => {
        const slots = st.slots.filter((s) => s.at && !isNaN(new Date(s.at))).map((s) => ({ id: s.id || '', at: new Date(s.at).toISOString() }));
        if (!st.title.trim()) return toast('Give it a name first');
        if (!slots.length) return toast('Pick at least one time');
        try { await api.rpc('save_event', { p_token: S.token, p_member: S.me.id, p_data: { ...(existing ? { id: existing.id } : {}), kind: st.kind, title: st.title, place: st.place, notes: st.notes, duration_min: st.duration_min, slots } }); await reload(); close();
          if (existing) toast('Saved');
          else if (slots.length > 1) tellBand('The vote is open', st.title, 'plan', `Which time works for ${st.title}? Vote here:`);
          else tellBand('It’s on the schedule', st.title, 'plan', `${st.title}: ${dated(slots[0].at)}${st.place ? ', ' + st.place : ''}. Are you in?`); } catch (e) { fail(e); }
      } }, existing ? 'Save changes' : 'Put it on the calendar');

    const drawTimes = () => { if (!existing) go.textContent = st.slots.length > 1 ? 'Open the vote' : 'Put it on the calendar'; swap(times, 
      ...st.slots.map((s, i) => h('div', { class: 'row' },
        h('input', { class: 'grow', type: 'datetime-local', value: s.at, 'aria-label': 'Time option ' + (i + 1), onchange: (e) => { s.at = e.target.value; } }),
        st.slots.length > 1 ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove this time', onclick: () => { st.slots.splice(i, 1); drawTimes(); } }, icon('close')) : null)),
      st.slots.length < 8 ? h('button', { class: 'btn sm', type: 'button', onclick: () => { const last = new Date(st.slots[st.slots.length - 1].at || first); last.setDate(last.getDate() + 1); st.slots.push({ at: toLocalInput(last) }); drawTimes(); } }, icon('plus'), 'Offer another time') : null,
      h('p', { class: 'muted small' }, st.slots.length > 1 ? 'The band votes, then anyone can lock one in.' : 'One time means it’s set. Add more to let the band vote.')); };
    drawTimes();
    const notes = h('textarea', { style: 'min-height:80px', maxlength: 2000, placeholder: 'What to bring, what to run…', oninput: (e) => { st.notes = e.target.value; } }); notes.value = st.notes;
    return h('div', { class: 'stack' },
      seg(KINDS, st.kind, (v) => { if (!existing && (title.value === 'Practice' || title.value === 'Gig' || !title.value)) { title.value = st.title = v === 'gig' ? 'Gig' : v === 'practice' ? 'Practice' : ''; } st.kind = v; }),
      field('What', title),
      field('Where', h('input', { type: 'text', value: st.place, maxlength: 200, placeholder: 'Sam’s garage', oninput: (e) => { st.place = e.target.value; } })),
      h('div', { class: 'field', style: 'font-size:14.5px;color:var(--muted)' }, 'When'), times,
      field('How long', select(LENGTHS, st.duration_min, (v) => { st.duration_min = v; })),
      field('Notes', notes),
      go,
      existing ? h('button', { class: 'btn danger block', onclick: async () => {
        if (!(await confirmSheet(`Delete “${existing.title}” for the whole band?`, 'Delete'))) return;
        try { await api.rpc('delete_event', { p_token: S.token, p_id: existing.id }); await reload(); close(); } catch (e) { fail(e); }
      } }, 'Delete') : null);
  });
}
