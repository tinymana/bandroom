// Takes: the list, the recorder (manual and hands-free), uploads, and the player with feedback.
import * as api from './api.js';
import { S, h, icon, sheet, toast, fail, errText, confirmSheet, field, select, href, go, reload, save, songById, songOptions,
  fmtTime, fmtDay, fmtBpm, fmtBytes, local, liveView, mark, topBar, ago, shareToBand, seg, put, swap, tellBand } from './core.js';
import { Session, analyzeFile, recordingSupported, micProblem, micSteps } from './audio.js';
import { ALL_KEYS } from './dsp.js';
import { openBandSession } from './session.js';
import { stemsCard, splitCard } from './mixer.js';

const shortDate = () => new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const seenMap = () => local('seen.' + S.token) || {};
const markSeen = (id) => { const m = seenMap(); m[id] = new Date().toISOString(); local('seen.' + S.token, m); };
function isNew(t) {
  const seen = seenMap()[t.id];
  if (!seen) return t.member_id !== S.me.id;
  return t.last_comment_at && t.last_comment_at > seen;
}

export function takeRow(t) {
  const song = songById(t.song_id);
  return h('a', { class: 'item', href: href('take/' + t.id) },
    h('div', { class: 't' }, isNew(t) ? h('span', { class: 'dot', title: 'New' }) : null, t.title),
    h('div', { class: 'meta' },
      h('b', {}, fmtTime(t.duration)),
      t.bpm ? h('span', {}, h('b', {}, fmtBpm(t.bpm)), ' bpm') : null,
      t.key ? h('b', {}, t.key) : null,
      song && song.title !== t.title ? h('span', {}, song.title) : null,
      h('span', {}, t.author || 'Someone'),
      t.comments ? h('span', {}, t.comments + (t.comments === 1 ? ' note' : ' notes')) : null));
}

// ---------- list ----------
export function takesView(root) {
  return liveView(root, () => {
    const takes = S.data.takes.filter((t) => t.kind === 'take');
    const next = nextEvent();
    put(root, 
      h('div', { class: 'top' },
        h('a', { class: 'brand grow', href: href('band'), 'aria-label': 'Band settings' }, h('img', { src: 'img/mark.webp', alt: '' }), h('span', {}, S.data.band.name)),
        h('button', { class: 'icon-btn', 'aria-label': 'Upload a recording', onclick: () => pickFile({}) }, icon('upload')),
        h('a', { class: 'icon-btn', href: href('band'), 'aria-label': 'Band and invite link' }, icon('people'))),
      next ? h('a', { class: 'next-up', href: href('plan') }, h('span', { class: 'muted small' }, 'Next up'), h('br'), h('b', {}, next.title), ` · ${fmtDay(next.at)}, ${new Date(next.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`) : null);
    if (S.live) put(root, h('button', { class: 'join-live', onclick: () => openBandSession({ sessionId: S.live.id }) }, h('img', { src: 'img/mark.webp', alt: '' }),
      h('span', { class: 'grow' }, h('b', {}, S.live.status === 'recording' ? 'The band is recording' : 'Band session is open'), h('span', { class: 'small' }, S.live.people.join(', '))), h('span', { class: 'chip gig' }, 'Join')));
    if (!takes.length) {
      put(root, h('div', { class: 'empty' }, mark(), h('strong', {}, 'No takes yet'),
        'Hit the red button at practice, or upload a recording you already have.'));
      return;
    }
    let day = null;
    const list = h('div', { class: 'list' });
    for (const t of takes) {
      const d = fmtDay(t.recorded_at);
      if (d !== day) { day = d; list.append(h('h2', { class: 'sec' }, d)); }
      list.append(takeRow(t));
    }
    put(root, list);
  });
}

export function nextEvent() {
  const now = Date.now() - 2 * 3600e3;
  let best = null;
  for (const e of S.events) {
    const slot = e.confirmed_slot && e.slots.find((s) => s.id === e.confirmed_slot);
    if (!slot) continue;
    const at = new Date(slot.at).getTime();
    if (at > now && (!best || at < new Date(best.at).getTime())) best = { title: e.title, at: slot.at };
  }
  return best;
}

// ---------- saving a recording ----------
export async function storeTake(result, meta, onProgress) {
  if (!result.path) result.path = await api.uploadRecording(S.token, result.blob, result.ext, result.mime, onProgress); // kept, so a retry doesn't upload twice
  try {
    return await save('take_new', {
      path: result.path, kind: meta.kind || 'take', title: meta.title, song_id: meta.song_id || '', mime: result.mime,
      duration: result.duration ?? '', bpm: meta.bpm ?? '', key: meta.key ?? '', peaks: result.peaks || null,
      recorded_at: meta.recorded_at || new Date().toISOString(),
    });
  } catch (e) {
    if (!/duplicate key/.test(e.code || '')) throw e;
    await reload(); // an earlier try got through after all
    return S.data.takes.find((t) => t.path === result.path);
  }
}

const EXT_MIME = { mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', wav: 'audio/wav', webm: 'audio/webm', weba: 'audio/webm', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', aac: 'audio/aac', flac: 'audio/flac', aif: 'audio/aiff', aiff: 'audio/aiff', caf: 'audio/x-caf', mov: 'video/quicktime', '3gp': 'audio/3gpp' };

/** Pick an audio file from the phone, analyse it, then show the save form. */
export function pickFile(opts) {
  const input = h('input', { type: 'file', accept: 'audio/*,video/mp4,video/quicktime,.m4a,.mp3,.wav,.aac,.flac,.ogg,.webm', hidden: true });
  input.onchange = async () => {
    const file = input.files[0]; input.remove();
    if (!file) return;
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!EXT_MIME[ext]) return toast(errText({ code: 'bad_type' }), true);
    if (file.size > api.CONFIG.maxUploadBytes) return toast(errText({ code: 'too_big' }), true);
    const wait = sheet('Listening to your file…', () => h('p', { class: 'muted' }, 'Finding the tempo and key. Big files take a moment.'), { sticky: true });
    const info = await analyzeFile(file);
    wait.close();
    const mime = (file.type && /^(audio|video)\//.test(file.type) ? file.type.split(';')[0] : EXT_MIME[ext]);
    const title = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 120);
    reviewSheet({ ...info, blob: file, ext, mime }, { ...opts, title, recorded_at: file.lastModified ? new Date(file.lastModified).toISOString() : null });
  };
  document.body.append(input); input.click();
}

/** Name it, tag it, save it. Used after a manual recording and after picking a file. */
function reviewSheet(result, opts) {
  const kind = opts.kind || 'take';
  const song = songById(opts.songId);
  const state = { title: opts.title || (song ? song.title : `${kind === 'memo' ? 'Idea' : 'Practice'} ${shortDate()}`), song_id: opts.songId || '', bpm: result.bpm, key: result.key || '' };
  const url = URL.createObjectURL(result.blob);
  let saved = false;
  sheet(kind === 'memo' ? 'Save this idea' : 'Save this take', (close) => {
    const bpmIn = h('input', { type: 'number', inputmode: 'decimal', min: 20, max: 400, step: 0.5, value: state.bpm ?? '', placeholder: '–', oninput: (e) => { state.bpm = e.target.value; } });
    const scale = (f) => { const v = Number(bpmIn.value); if (v) { bpmIn.value = state.bpm = Math.round(v * f * 2) / 2; } };
    const keys = [['', 'Not sure'], ...(result.key ? [[result.key, result.key + ' (best guess)']] : []), ...(result.keyAlt ? [[result.keyAlt, result.keyAlt + ' (same notes)']] : []), ...ALL_KEYS.filter((k) => k !== result.key && k !== result.keyAlt)];
    const progress = h('div', { class: 'bar', hidden: true }, h('i'));
    const saveBtn = h('button', { class: 'btn primary block', onclick: doSave }, kind === 'memo' ? 'Save to Ideas' : 'Save to the bandroom');
    async function doSave() {
      saveBtn.disabled = true; saveBtn.textContent = 'Uploading…'; progress.hidden = false;
      try {
        const take = await storeTake(result, { ...state, kind, recorded_at: opts.recorded_at }, (p) => { progress.firstChild.style.width = Math.round(p * 100) + '%'; });
        saved = true; markSeen(take.id);
        const idea = kind === 'memo' ? await save('idea', { kind: 'riff', title: take.title, take_id: take.id, song_id: opts.songId || '' }) : null;
        await reload();
        close();
        if (idea) {
          go('ideas');
          tellBand('Saved to Ideas', take.title, 'ideas/' + idea.id, `New idea: ${take.title}. Have a listen:`);
        } else { go('take/' + take.id); tellBand('Saved to the bandroom', take.title, 'take/' + take.id, `New take: ${take.title}. Have a listen:`); }
      } catch (e) { fail(e); saveBtn.disabled = false; saveBtn.textContent = 'Try again'; }
    }
    return h('div', { class: 'stack' },
      h('audio', { controls: true, src: url, preload: 'metadata', style: 'width:100%' }),
      h('p', { class: 'muted small' }, [fmtTime(result.duration), fmtBytes(result.blob.size), result.clipped ? 'It got loud enough to distort. Next time move the phone back from the amps.' : null].filter(Boolean).join(' · ')),
      field('Name', h('input', { type: 'text', value: state.title, maxlength: 120, oninput: (e) => { state.title = e.target.value; } })),
      kind === 'take' ? field('Song', select(songOptions('Whole practice / no song'), state.song_id, (v) => { state.song_id = v; })) : null,
      h('div', { class: 'row', style: 'align-items:flex-end' },
        h('div', { class: 'grow' }, field('Tempo (bpm)', bpmIn)),
        h('button', { class: 'btn sm', type: 'button', onclick: () => scale(0.5), 'aria-label': 'Halve the tempo' }, '½×'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => scale(2), 'aria-label': 'Double the tempo' }, '2×')),
      field('Key', select(keys, state.key, (v) => { state.key = v; })),
      progress, saveBtn);
  }, { sticky: true, beforeClose: async (close) => { if (saved || await confirmSheet('Throw this recording away?', 'Throw away')) close(); }, onClose: () => URL.revokeObjectURL(url) });
}

// ---------- recorder ----------
export function openRecorder(opts = {}) {
  let kind = opts.kind || 'take';
  if (!recordingSupported()) {
    sheet('Can’t record here yet', () => h('div', { class: 'stack' },
      h('p', {}, (micProblem() || 'This browser can’t record. Open Bandroom in Safari or Chrome.') + ' You can still upload a recording you made with another app.'),
      h('button', { class: 'btn primary block', onclick: () => pickFile(opts) }, 'Upload a recording')));
    return;
  }
  const levels = [];
  let ui = {}, timer = null, closeSheet = null, liveAt = 0, count = 0;
  const session = new Session({
    onState: (st) => draw(st),
    onLevel: (p) => { levels.push(p); if (levels.length > 140) levels.shift(); if (ui.mark) ui.mark.style.transform = `scale(${1 + Math.min(0.22, p * 0.5)}) rotate(${(p > 0.05 ? (levels.length % 2 ? -1 : 1) : 0) * Math.min(5, p * 14)}deg)`; },
    onTake: (take, played) => autoSave(take, played),
  });
  const saved = []; // hands-free takes this session

  const s = sheet(null, (close) => {
    closeSheet = close;
    ui.stage = h('div', { class: 'rec-stage' });
    return [h('div', { class: 'sheet-head' }, h('h3', {}, 'Record'),
      h('button', { class: 'icon-btn', 'aria-label': 'Close recorder', onclick: tryClose }, icon('close'))), ui.stage];
  }, { full: true, sticky: true, onClose: () => { clearInterval(timer); session.close(); ui.stage = null; if (saved.length) reload().catch(() => {}); } });

  const unsaved = () => saved.filter((r) => !r.done).length;
  const okToLeave = async () => !unsaved() || confirmSheet(`${unsaved() === 1 ? 'One take hasn’t' : unsaved() + ' takes haven’t'} been saved yet. Leave and lose ${unsaved() === 1 ? 'it' : 'them'}?`, 'Leave');
  async function tryClose() {
    if (session.state === 'recording' && !(await confirmSheet('Stop and throw away what you’re recording?', 'Throw away'))) return;
    if (!(await okToLeave())) return;
    closeSheet();
  }

  function meterCanvas() {
    const c = h('canvas', { class: 'meter', width: 840, height: 160 });
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, c.width, 0);
    grad.addColorStop(0, '#8873fd'); grad.addColorStop(0.52, '#f54ad8'); grad.addColorStop(1, '#feb369');
    c._draw = () => {
      g.clearRect(0, 0, c.width, c.height); g.fillStyle = grad;
      const n = 140, bw = c.width / n;
      for (let i = 0; i < levels.length; i++) {
        const v = Math.max(0.02, Math.sqrt(levels[i])), hgt = v * c.height;
        g.fillRect((n - levels.length + i) * bw + 1, (c.height - hgt) / 2, bw - 2, hgt);
      }
    };
    return c;
  }

  function draw(st) {
    clearInterval(timer);
    const stage = ui.stage; if (!stage) return;
    const markImg = (ui.mark = h('img', { src: 'img/mark.webp', alt: '' }));
    const markBox = h('div', { class: 'mark-stage' }, markImg);
    const meter = meterCanvas();
    timer = setInterval(() => meter._draw(), 60);
    if (st === 'standby') {
      const hands = h('input', { type: 'checkbox', checked: kind === 'take' && local('handsfree') === true, onchange: (e) => { local('handsfree', e.target.checked); draw('standby'); } });
      const on = hands.checked;
      swap(stage, 
        opts.kind || opts.songId ? '' : h('div', { style: 'width:min(92vw,420px)' }, seg([['take', 'Practice take'], ['memo', 'Quick idea']], kind, (v) => { kind = v; draw('standby'); })),
        markBox, meter,
        h('button', { class: 'rec-btn', style: 'width:96px;height:96px', 'aria-label': on ? 'Start listening' : 'Start recording', onclick: () => (on ? session.arm() : session.start()) }, h('span', { style: 'width:32px;height:32px' })),
        h('p', { class: 'muted', style: 'max-width:20em' }, on ? 'Tap once, then set the phone down. It starts recording when you play.' : kind === 'memo' ? 'Hum it, strum it, say it. It goes to the band’s Ideas.' : 'Tap to start recording.'),
        kind === 'take' ? h('label', { class: 'switch' }, hands, h('span', {}, h('b', {}, 'Hands-free'), h('span', { class: 'muted small' }, 'Starts when you play, stops when you stop, and saves every song as its own take.'))) : null,
        kind === 'take' ? h('button', { class: 'btn', style: 'width:min(92vw,420px)', onclick: () => { closeSheet(); openBandSession({ songId: opts.songId }); } }, icon('people'), 'Record together, one stem per phone') : null,
        sessionList());
    } else if (st === 'armed') {
      swap(stage, markBox, h('h2', { style: 'font-size:28px' }, 'Ready when you are'), h('p', { class: 'muted' }, 'Start playing. Recording starts by itself.'), meter,
        (ui.done = h('button', { class: 'btn', onclick: finishSession }, saved.length ? 'Done for now' : 'Cancel')), sessionList());
    } else if (st === 'recording') {
      const time = h('div', { class: 'rec-time' }, '0:00'), bpm = h('b', {}, '–'), key = h('b', {}, '–'), warn = h('p', { class: 'small', style: 'color:#ffb3c8', hidden: true }, 'Very loud. Move the phone back from the amps.');
      swap(stage, h('div', { class: 'onair' }, h('i'), session.handsFree ? 'Recording · stops when you stop' : 'Recording'), time, meter,
        h('div', { class: 'rec-live' }, h('div', {}, bpm, h('span', {}, 'bpm')), h('div', {}, key, h('span', {}, 'key'))), warn,
        h('button', { class: 'stop-btn', 'aria-label': 'Stop recording', onclick: stopNow }, h('span')), sessionList());
      const tick = () => {
        meter._draw(); time.textContent = fmtTime(session.elapsed);
        const an = session.analyzer;
        if (an && Date.now() - liveAt > 3000 && session.elapsed > 6) {
          liveAt = Date.now();
          const t = an.tempo(25), k = an.key();
          bpm.textContent = t && t.confidence > 0.2 ? fmtBpm(t.bpm) : '–'; key.textContent = k && k.confidence > 0.1 ? k.key : '–';
          warn.hidden = an.clipped < 6;
        }
        if (an && an.duration > 3 * 3600) stopNow(); // three hours is plenty
      };
      clearInterval(timer); timer = setInterval(tick, 100);
    }
  }

  function sessionList() {
    ui.list = h('div', { class: 'session-list' }, saved.map((t) => h('div', {}, h('span', {}, t.title), h('span', { class: 'muted' }, t.status))));
    return ui.list;
  }
  const redrawList = () => { if (ui.done && saved.length) ui.done.textContent = 'Done for now'; if (ui.list) { const fresh = sessionList(); ui.list.replaceWith(fresh); } };

  async function stopNow() {
    const hands = session.handsFree;
    const result = await session.stop();
    if (!result) return;
    if (hands) { autoSave(result); session.arm(); return; }
    closeSheet();
    reviewSheet(result, { ...opts, kind });
  }
  async function finishSession() { await session.stop(); if (!(await okToLeave())) return; closeSheet(); if (saved.length) toast(`${saved.length} ${saved.length === 1 ? 'take' : 'takes'} saved`); }

  async function autoSave(result, played) {
    if (!result) { if (played > 2) toast('Skipped a short noise'); return; }
    const todays = S.data.takes.filter((t) => t.kind === 'take' && fmtDay(t.recorded_at) === 'Today').length;
    const song = songById(opts.songId);
    const row = { title: song ? `${song.title}, take ${++count}` : `Take ${todays + ++count}, ${shortDate()}`, status: 'saving…' };
    saved.push(row); redrawList();
    const recorded_at = new Date().toISOString();
    for (let tries = 0; ui.stage; tries++) { // nobody is watching the phone, so keep trying until it is safe
      try {
        const take = await storeTake(result, { title: row.title, song_id: opts.songId, bpm: result.bpm, key: result.key, kind: 'take', recorded_at }, (p) => { row.status = Math.round(p * 100) + '%'; redrawList(); });
        row.done = true; if (take) markSeen(take.id); row.status = `${fmtTime(result.duration)} ✓`; redrawList(); return;
      } catch (e) {
        row.status = 'waiting to save'; redrawList(); console.warn('take not saved yet', e);
        await new Promise((r) => setTimeout(r, Math.min(60000, 5000 * 2 ** tries)));
      }
    }
  }

  session.open().catch((e) => {
    const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    if (!ui.stage) return;
    swap(ui.stage, mark(), h('h2', {}, denied ? 'Bandroom can’t hear you' : 'No microphone found'),
      h('p', { class: 'muted', style: 'max-width:22em' }, denied ? micSteps() : 'Plug in or switch on a microphone and try again.'),
      h('button', { class: 'btn primary', onclick: () => { closeSheet(); openRecorder(opts); } }, 'Try again'),
      h('button', { class: 'btn', onclick: () => { closeSheet(); pickFile(opts); } }, 'Upload a recording instead'));
  });
  return s;
}

// ---------- one take: player + feedback ----------
export function takeView(root, id) {
  let cleanup = () => {};
  const base = S.data.takes.find((t) => t.id === id);
  if (!base) { put(root, topBar('Take', 'takes'), h('div', { class: 'empty' }, h('strong', {}, 'This take is gone'), 'A bandmate may have deleted it.')); return cleanup; }
  put(root, topBar('', base.kind === 'memo' ? 'ideas' : 'takes'), h('p', { class: 'muted' }, 'Loading…'));
  let dead = false;
  Promise.all([api.rpc('take', { p_token: S.token, p_take: id }), api.fileUrl(S.token, base.path)]).then(([take, url]) => { if (!dead) cleanup = build(root, take, url); }).catch((e) => { put(root, h('p', { class: 'muted' }, errText(e))); });
  return () => { dead = true; cleanup(); };
}

function build(root, take, url) {
  markSeen(take.id);
  const audio = new Audio();
  audio.preload = 'metadata'; audio.src = url;
  let comments = take.comment_list || [], loop = null, pinTime = true, speedIdx = 0;
  const SPEEDS = [1, 0.75, 0.5, 1.25];
  const dur = () => (isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Number(take.duration) || 0);
  const peaks = Array.isArray(take.peaks) && take.peaks.length ? take.peaks : null;

  const canvas = h('canvas', { class: 'wave', role: 'slider', 'aria-label': 'Position in the take', tabindex: 0 });
  const cur = h('span', {}, '0:00'), total = h('span', {}, fmtTime(dur()));
  const playBtn = h('button', { class: 'play', 'aria-label': 'Play', onclick: toggle }, icon('play'));
  const speedBtn = h('button', { class: 'btn sm', 'aria-label': 'Playback speed', onclick: () => { speedIdx = (speedIdx + 1) % SPEEDS.length; audio.playbackRate = SPEEDS[speedIdx]; speedBtn.textContent = SPEEDS[speedIdx] + '×'; } }, '1×');
  const loopBtn = h('button', { class: 'btn sm loop', onclick: cycleLoop }, icon('loop'), h('span', {}, 'Loop')), loopNote = h('p', { class: 'muted small loop-note', 'aria-live': 'polite', hidden: true });
  const commentBox = h('div', {});
  const stamp = h('button', { class: 'btn sm', type: 'button', 'aria-pressed': 'true', onclick: () => { pinTime = !pinTime; drawStamp(); } });
  const text = h('textarea', { placeholder: 'What do you hear?', rows: 1, maxlength: 2000, onfocus: () => { stampAt = audio.currentTime; drawStamp(); }, oninput: () => { text.style.height = '46px'; text.style.height = Math.min(140, text.scrollHeight) + 'px'; } });
  let stampAt = 0;
  const drawStamp = () => { stamp.setAttribute('aria-pressed', String(pinTime)); stamp.textContent = pinTime ? 'At ' + fmtTime(document.activeElement === text ? stampAt : audio.currentTime) : 'Whole take'; };

  function toggle() { if (audio.paused) audio.play().catch(() => toast("Can't play this recording here. Try downloading it.", true)); else audio.pause(); }
  function seek(t) { const d = dur(); audio.currentTime = Math.max(0, d ? Math.min(d - 0.05, t) : t); paint(); }
  function cycleLoop() {
    const t = audio.currentTime;
    if (!loop) loop = { a: t, b: null };
    else if (loop.b == null) { if (t - loop.a > 0.4) loop.b = t; else loop = null; if (loop) seek(loop.a); }
    else loop = null;
    loopBtn.lastChild.textContent = !loop ? 'Loop' : loop.b == null ? 'Set end' : 'Clear';
    loopNote.hidden = !loop; loopNote.textContent = !loop ? '' : loop.b == null ? `Loop starts at ${fmtTime(loop.a)}. Tap Set end where it should stop.` : `Looping ${fmtTime(loop.a)} to ${fmtTime(loop.b)}`;
    loopBtn.setAttribute('aria-pressed', String(!!loop)); paint();
  }

  function paint() {
    const dpr = Math.min(3, window.devicePixelRatio || 1), w = canvas.clientWidth, hgt = canvas.clientHeight;
    if (!w) return;
    if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(hgt * dpr); }
    const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, hgt);
    const d = dur(), pos = d ? Math.min(1, audio.currentTime / d) : 0, mid = hgt / 2 + 4;
    const grad = g.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, '#8873fd'); grad.addColorStop(0.52, '#f54ad8'); grad.addColorStop(1, '#feb369');
    if (loop && d) { const a = loop.a / d * w, b = (loop.b ?? audio.currentTime) / d * w; g.fillStyle = '#f54ad82e'; g.fillRect(a, 0, Math.max(2, b - a), hgt); g.fillStyle = '#f54ad8'; g.fillRect(a, 0, 2, hgt); if (loop.b != null) g.fillRect(b - 2, 0, 2, hgt); }
    const bars = Math.floor(w / 3);
    for (let i = 0; i < bars; i++) {
      const v = peaks ? Math.max(0.04, Math.sqrt(peaks[Math.floor(i / bars * peaks.length)] / 100)) : 0.1;
      const bh = v * (hgt - 22);
      g.fillStyle = i / bars <= pos ? grad : '#35336e';
      g.fillRect(i * 3, mid - bh / 2, 2, bh);
    }
    g.fillStyle = '#fdeedd';
    for (const c of comments) if (c.t != null && d) { g.beginPath(); g.arc(Math.min(w - 5, Math.max(5, c.t / d * w)), 6, 4, 0, 7); g.fill(); }
    g.fillRect(Math.max(0, pos * w - 1), 12, 2, hgt - 12);
    cur.textContent = fmtTime(audio.currentTime); total.textContent = fmtTime(d);
    canvas.setAttribute('aria-valuetext', `${fmtTime(audio.currentTime)} of ${fmtTime(d)}`);
    if (document.activeElement !== text) drawStamp();
  }

  let dragging = false;
  const at = (e) => { const r = canvas.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * dur(); };
  canvas.addEventListener('pointerdown', (e) => { dragging = true; canvas.setPointerCapture(e.pointerId); seek(at(e)); });
  canvas.addEventListener('pointermove', (e) => { if (dragging) seek(at(e)); });
  canvas.addEventListener('pointerup', () => { dragging = false; });
  canvas.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') seek(audio.currentTime - 5); else if (e.key === 'ArrowRight') seek(audio.currentTime + 5); else if (e.key === ' ') { e.preventDefault(); toggle(); } });

  let raf = 0;
  const frame = () => { if (loop && loop.b != null && audio.currentTime >= loop.b) audio.currentTime = loop.a; paint(); raf = audio.paused ? 0 : requestAnimationFrame(frame); };
  audio.addEventListener('play', () => { swap(playBtn, icon('pause')); playBtn.setAttribute('aria-label', 'Pause'); if (!raf) raf = requestAnimationFrame(frame); });
  audio.addEventListener('pause', () => { swap(playBtn, icon('play')); playBtn.setAttribute('aria-label', 'Play'); paint(); });
  audio.addEventListener('loadedmetadata', paint); audio.addEventListener('seeked', paint); audio.addEventListener('ended', paint);
  const onResize = () => paint(); window.addEventListener('resize', onResize);

  function drawComments() {
    if (!comments.length) { swap(commentBox, h('p', { class: 'muted', style: 'padding:14px 0' }, 'No notes yet. Play it, stop where something stands out, and say what you hear.')); return; }
    swap(commentBox, ...comments.map((c) => h('div', { class: 'comment' },
      h('div', { class: 'who' },
        c.t != null ? h('button', { class: 'stamp', 'aria-label': 'Jump to ' + fmtTime(c.t), onclick: () => { seek(Number(c.t)); if (audio.paused) toggle(); } }, fmtTime(c.t)) : h('span', { class: 'chip' }, 'Whole take'),
        h('span', { class: 'grow' }, `${c.author || 'Someone'} · ${ago(c.created_at)}`),
        c.member_id === S.me.id ? h('button', { class: 'btn quiet sm', 'aria-label': 'Delete your note', onclick: async () => { try { await api.rpc('delete', { p_token: S.token, p_kind: 'comment', p_id: c.id }); comments = comments.filter((x) => x.id !== c.id); drawComments(); paint(); } catch (e) { fail(e); } } }, icon('trash')) : null),
      h('div', { class: 'pre' }, c.body))));
  }
  async function send() {
    const body = text.value.trim(); if (!body) return;
    sendBtn.disabled = true;
    try {
      const c = await save('comment', { take_id: take.id, t: pinTime ? Math.round(stampAt * 10) / 10 : '', body });
      comments.push(c); comments.sort((a, b) => (a.t ?? -1) - (b.t ?? -1));
      text.value = ''; text.style.height = '46px'; text.blur(); drawComments(); paint(); markSeen(take.id);
    } catch (e) { fail(e); }
    sendBtn.disabled = false;
  }
  const sendBtn = h('button', { class: 'btn primary', onclick: send }, 'Send');

  const poll = setInterval(async () => {
    if (document.hidden || document.activeElement === text) return;
    try { const fresh = await api.rpc('take', { p_token: S.token, p_take: take.id }); if (JSON.stringify(fresh.comment_list) !== JSON.stringify(comments)) { comments = fresh.comment_list; drawComments(); paint(); markSeen(take.id); } } catch { /* next time */ }
  }, 20000);

  // A band session's mixer sits by the player. The offer to split a song waits below the notes.
  const mixFirst = !!take.session_id && (!take.split || take.split === 'done');
  const stems = h('div', {}), mix = take.kind !== 'take' ? null : (take.session_id && !take.split ? stemsCard : splitCard)(stems, take, () => audio.pause());
  const stats = h('div', { class: 'stats' });
  const drawStats = () => swap(stats, 
    h('button', { onclick: edit }, h('span', {}, 'Tempo'), h('b', {}, take.bpm ? fmtBpm(take.bpm) : '–')),
    h('button', { onclick: edit }, h('span', {}, 'Key'), h('b', {}, take.key || '–')));
  const byline = h('p', { class: 'muted small', style: 'margin-top:4px' });
  const drawByline = () => { const sg = songById(take.song_id); swap(byline, `${take.author || 'Someone'} · ${fmtDay(take.recorded_at)}`, sg ? [' · ', h('a', { href: href('song/' + sg.id) }, sg.title)] : take.kind === 'take' ? [' · ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); edit(); } }, 'Add to a song')] : null); };
  const titleEl = h('h1', { style: 'font-size:27px;line-height:1.15;overflow-wrap:anywhere' }, take.title);

  function edit() {
    const st = { title: take.title, song_id: take.song_id || '', bpm: take.bpm ?? '', key: take.key || '' };
    sheet('Take details', (close) => h('div', { class: 'stack' },
      field('Name', h('input', { type: 'text', value: st.title, maxlength: 120, oninput: (e) => { st.title = e.target.value; } })),
      take.kind === 'take' ? field('Song', select(songOptions(), st.song_id, (v) => { st.song_id = v; })) : null,
      field('Tempo (bpm)', h('input', { type: 'number', inputmode: 'decimal', min: 20, max: 400, step: 0.5, value: st.bpm, oninput: (e) => { st.bpm = e.target.value; } })),
      field('Key', select([['', 'Not sure'], ...ALL_KEYS], st.key, (v) => { st.key = v; })),
      h('button', { class: 'btn primary block', onclick: async () => { try { const r = await save('take', { id: take.id, ...st }); Object.assign(take, r); titleEl.textContent = take.title; drawStats(); drawByline(); close(); reload().catch(() => {}); } catch (e) { fail(e); } } }, 'Save changes'),
      h('button', { class: 'btn block', onclick: async () => { try { window.location.assign(await api.downloadUrl(S.token, take.path, take.title)); } catch (e) { fail(e); } } }, 'Download the audio'),
      take.member_id && take.member_id !== S.me.id ? h('p', { class: 'muted small' }, `Only ${take.author || 'the person who recorded it'} can delete this take.`) : h('button', { class: 'btn danger block', onclick: async () => {
        if (!(await confirmSheet(`Delete this take${take.session_id ? ', its stems' : ''} and its notes for the whole band? This can’t be undone.`, 'Delete take'))) return;
        try { await api.fn('files', { action: 'delete', token: S.token, take_id: take.id, member_id: S.me.id }); close(); await reload(); toast('Take deleted'); go(take.kind === 'memo' ? 'ideas' : 'takes'); } catch (e) { fail(e); }
      } }, 'Delete take')));
  }

  swap(root, 
    topBar('', take.kind === 'memo' ? 'ideas' : 'takes', h('button', { class: 'icon-btn', 'aria-label': 'Send this take to the band', onclick: () => shareToBand(take.title, 'take/' + take.id) }, icon('share')), h('button', { class: 'icon-btn', 'aria-label': 'Edit take details', onclick: edit }, icon('edit'))),
    titleEl,
    byline,
    stats, canvas, h('div', { class: 'times' }, cur, total),
    h('div', { class: 'transport' }, speedBtn,
      h('button', { class: 'icon-btn', 'aria-label': 'Back 10 seconds', onclick: () => seek(audio.currentTime - 10) }, icon('back10')),
      playBtn,
      h('button', { class: 'icon-btn', 'aria-label': 'Forward 10 seconds', onclick: () => seek(audio.currentTime + 10) }, icon('fwd10')),
      loopBtn),
    loopNote, mixFirst ? stems : null,
    h('h2', { class: 'sec' }, 'Notes from the band'), commentBox,
    h('div', { class: 'composer' }, h('div', { class: 'row', style: 'align-items:flex-end' }, h('div', { class: 'grow' }, text), sendBtn), h('div', { style: 'margin-top:8px' }, stamp)),
    mixFirst ? null : stems);
  drawStats(); drawByline(); drawComments(); drawStamp(); requestAnimationFrame(paint);

  return () => { mix?.close(); audio.pause(); audio.src = ''; cancelAnimationFrame(raf); clearInterval(poll); window.removeEventListener('resize', onResize); };
}
