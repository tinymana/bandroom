// Band session: everyone's phone records the same performance, and each one becomes a stem.
import * as api from './api.js';
import { S, h, icon, sheet, toast, fail, errText, confirmSheet, field, select, songOptions, go, reload, shareToBand, fmtTime, put, swap, ribbon } from './core.js';
import { Capture, Take, recordingSupported, micProblem, micSteps } from './audio.js';
import { storeTake } from './takes.js';

const PARTS = ['Vocals', 'Guitar', 'Bass', 'Drums', 'Keys', 'Room'];
const STATE = { ready: 'Ready', recording: 'Recording', uploading: 'Sending stem…', saved: 'Stem in ✓', failed: 'Didn’t send' };

export function openBandSession(opts = {}) {
  if (!recordingSupported()) { toast(micProblem() || 'This browser can’t record. Open Bandroom in Safari or Chrome.', true); return; }
  const mine = S.data.members.find((m) => m.id === S.me.id);
  const capture = new Capture(), levels = [];
  let ses = null, take = null, result = null, phase = 'opening', part = mine?.instrument || '', mainTake = null, closed = false;
  let offset = 0, bestRtt = Infinity; // this phone's clock vs the server's
  let pollTimer = null, paintTimer = null, stage = null, live = {}, sending = 0;
  const serverNow = () => Date.now() + offset;

  const box = sheet(null, () => {
    stage = h('div', { class: 'rec-stage' });
    return [h('div', { class: 'sheet-head' }, h('h3', {}, 'Band session'), h('button', { class: 'icon-btn', 'aria-label': 'Leave the session', onclick: leave }, icon('close'))), stage];
  }, { full: true, sticky: true, onClose: () => { closed = true; clearTimeout(pollTimer); clearInterval(paintTimer); take?.discard(); capture.close(); } });

  async function leave() {
    if (phase === 'recording' && !(await confirmSheet('Leave and throw away your stem?', 'Leave'))) return;
    if ((phase === 'sending' || phase === 'failed') && !(await confirmSheet('Your stem hasn’t been sent yet. Leave anyway?', 'Leave'))) return;
    if (ses && phase === 'lobby') call('leave').catch(() => {});
    box.close(); reload().catch(() => {});
  }

  async function call(action, data = {}) {
    const t0 = Date.now();
    const s = await api.rpc('session', { p_token: S.token, p_member: S.me.id, p_action: action, p_session: ses?.id || opts.sessionId || null, p_data: data });
    const t1 = Date.now(), rtt = t1 - t0;
    if (rtt < bestRtt) { bestRtt = rtt; offset = new Date(s.server_now).getTime() - (t0 + t1) / 2; }
    return s;
  }

  async function sync(action = 'beat', data = {}) {
    clearTimeout(pollTimer);
    try {
      const s = await call(action, data);
      if (closed) return;
      ses = s; react();
    } catch (e) {
      if (closed) return;
      if (action !== 'beat' || e.code === 'not_found') fail(e); // a missed beat is fine: keep recording
    }
    clearTimeout(pollTimer);
    if (!closed) pollTimer = setTimeout(sync, phase === 'lobby' ? 900 : phase === 'recording' ? 1200 : 2500);
  }

  function react() {
    if (phase === 'lobby' && ses.status === 'recording') return begin();
    if (phase === 'recording' && ses.status === 'done') return finish();
    if (phase === 'lobby' && ses.status === 'done') { phase = 'missed'; draw(); return; }
    if (phase === 'lobby' || phase === 'sending' || phase === 'sent' || phase === 'failed') drawPeople();
  }

  function begin() {
    take = new Take(capture); phase = 'recording';
    call('beat', { state: 'recording' }).catch(() => {});
    draw();
  }

  async function finish() {
    if (phase !== 'recording') return;
    phase = 'sending'; draw();
    const t = take; take = null;
    const startOffset = (t.startedAt + offset - new Date(ses.started_at).getTime()) / 1000;
    result = { ...(await t.finish()), startOffset };
    capture.close(); send();
  }

  async function send() {
    phase = 'sending'; sending = 0; draw(); sync('beat', { state: 'uploading' });
    try {
      const saved = await storeTake(result, { title: ses.song_id ? ses.title : `${ses.title}, ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`, song_id: ses.song_id, bpm: result.bpm, key: result.key, kind: 'take' }, (p) => { sending = p; if (live.bar) live.bar.style.width = Math.round(p * 100) + '%'; });
      const res = await api.rpc('attach_stem', { p_token: S.token, p_member: S.me.id, p_session: ses.id, p_take: saved.id, p_part: part, p_offset: Math.round(result.startOffset * 1000) / 1000 });
      mainTake = res.main_take; result = null; phase = 'sent'; draw(); sync();
    } catch (e) { toast(errText(e), true); phase = 'failed'; draw(); sync('beat', { state: 'failed' }); }
  }

  // ---------- screens ----------
  function meter() {
    const c = h('canvas', { class: 'meter', width: 840, height: 120 }), g = c.getContext('2d'), grad = ribbon(g, c.width);
    c._draw = () => { g.clearRect(0, 0, c.width, c.height); g.fillStyle = grad; const bw = c.width / 140; levels.forEach((v, i) => { const hgt = Math.max(0.03, Math.sqrt(v)) * c.height; g.fillRect((140 - levels.length + i) * bw + 1, (c.height - hgt) / 2, bw - 2, hgt); }); };
    return c;
  }

  function drawPeople() {
    if (!live.people) return;
    swap(live.people, ses.members.filter((m) => m.here || m.state !== 'ready').map((m) => h('div', { class: 'person' },
      h('div', { class: 'grow' }, h('b', { class: 'num' }, m.name), m.part ? h('span', { class: 'muted' }, '  ' + m.part) : null), h('span', { class: 'muted small' }, STATE[m.state] || ''))));
  }

  function draw() {
    clearInterval(paintTimer); live = {};
    const people = (live.people = h('div', { class: 'card jam' }));
    if (phase === 'lobby') {
      const m = meter();
      const partIn = h('input', { type: 'text', value: part, maxlength: 40, placeholder: 'Snare side of the kit', list: 'parts', onchange: (e) => { part = e.target.value.trim(); sync('beat', { part }); } });
      swap(stage, h('p', { style: 'max-width:23em;margin:0' }, 'Everyone opens Bandroom and joins. Put each phone right next to its own amp, kit or singer.'), people,
        h('div', { class: 'jam stack' }, field('What’s your phone next to?', partIn), h('datalist', { id: 'parts' }, PARTS.map((p) => h('option', { value: p }))),
          S.data.songs.length ? field('Song', select(songOptions('Just jamming'), ses.song_id || '', (v) => sync('song', { song_id: v }))) : null),
        m,
        h('button', { class: 'btn primary', style: 'width:min(92vw,460px);min-height:58px;font-size:19px', onclick: (e) => { e.currentTarget.disabled = true; sync('start'); } }, 'Record on every phone'),
        h('button', { class: 'btn quiet', onclick: () => shareToBand('Join our band session', 'jam/' + ses.id) }, icon('share'), 'Text the band to join'));
      paintTimer = setInterval(m._draw, 60);
    } else if (phase === 'recording') {
      const m = meter(), startAt = new Date(ses.started_at).getTime();
      const big = h('div', { class: 'countdown' }), time = h('div', { class: 'rec-time' }), label = h('p', { class: 'muted', style: 'margin:0' });
      const stop = h('button', { class: 'stop-btn', 'aria-label': 'Stop on every phone', onclick: () => { sync('stop').then(() => { if (phase === 'recording') finish(); }); } }, h('span'));
      swap(stage, h('div', { class: 'onair' }, h('i'), 'Recording on every phone'), big, time, label, m, stop, h('p', { class: 'muted small' }, 'Anyone can stop it. It stops for everyone.'));
      paintTimer = setInterval(() => {
        const left = (startAt - serverNow()) / 1000;
        big.hidden = left <= 0; time.hidden = left > 0; stop.disabled = left > 0; stop.style.opacity = left > 0 ? 0.35 : 1;
        if (left > 0) { big.textContent = Math.ceil(left); label.textContent = 'Get ready'; } else { time.textContent = fmtTime(-left); label.textContent = part ? 'This phone: ' + part : ''; }
        m._draw();
      }, 80);
    } else if (phase === 'sending' || phase === 'failed') {
      live.bar = h('i', { style: `width:${Math.round(sending * 100)}%` });
      swap(stage, h('div', { class: 'mark-stage' }, h('img', { src: 'img/mark.webp', alt: '' })), h('h2', { style: 'font-size:26px' }, phase === 'failed' ? 'Your stem didn’t send' : 'Sending your stem'),
        phase === 'failed' ? h('button', { class: 'btn primary', onclick: send }, 'Try again') : h('div', { class: 'jam' }, h('div', { class: 'bar' }, live.bar)),
        h('p', { class: 'muted small' }, 'Keep Bandroom open until it’s done.'), people);
    } else if (phase === 'sent') {
      swap(stage, h('div', { class: 'mark-stage' }, h('img', { src: 'img/mark.webp', alt: '' })), h('h2', { style: 'font-size:26px' }, 'Your stem is in'), people,
        h('button', { class: 'btn primary', onclick: async () => { box.close(); try { await reload(); } catch (e) { return fail(e); } go('take/' + mainTake); } }, 'Open the mix'),
        h('button', { class: 'btn', onclick: () => { const songId = ses.song_id; box.close(); openBandSession({ songId }); } }, 'Record another one'));
    } else if (phase === 'missed') {
      swap(stage, h('h2', {}, 'This session is over'), h('button', { class: 'btn primary', onclick: () => { box.close(); openBandSession({}); } }, 'Start a new one'));
    } else swap(stage, h('p', { class: 'muted' }, 'Opening the session…'));
    if (ses) drawPeople();
  }

  draw();
  (async () => {
    try { await capture.open(1); } catch { swap(stage, h('h2', {}, 'Bandroom can’t hear you'), h('p', { class: 'muted', style: 'max-width:22em' }, micSteps()), h('button', { class: 'btn primary', onclick: () => { box.close(); openBandSession(opts); } }, 'Try again')); return; }
    if (closed) { capture.close(); return; }
    capture.onPcm = (pcm, peak) => { levels.push(peak); if (levels.length > 140) levels.shift(); take?.push(pcm); };
    try {
      ses = await call(opts.sessionId ? 'beat' : 'open', { part, state: 'ready', song_id: opts.songId || '', title: S.data.songs.find((x) => x.id === opts.songId)?.title || '' });
      phase = 'lobby'; if (ses.status === 'lobby') draw(); react(); sync();
    } catch (e) { fail(e); box.close(); }
  })();
}
