// Stems: loads every phone's recording of a session, lines them up, and mixes them.
import * as api from './api.js';
import { S, h, icon, toast, errText, confirmSheet, fmtTime, go, reload, swap, ribbon, local } from './core.js';
import { audioCtx } from './audio.js';
import { storeTake } from './takes.js';
import { Analyzer, Decimator, attackEnvelope, alignEnvelopes } from './dsp.js';

const RATE = 32000; // plenty for phone mics, and light enough to hold several stems in memory

async function decode(path) {
  const res = await fetch(api.fileUrl(path)); if (!res.ok) throw new Error('fetch');
  const data = await res.arrayBuffer(), Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new Off(1, 1, RATE);
  return new Promise((ok, no) => { const p = ctx.decodeAudioData(data, ok, no); if (p && p.then) p.then(ok, no); });
}

/** Works out where each stem sits against the first one. Sets start (≥ 0 on a shared timeline) and rate. */
export function lineUp(stems) {
  const env = stems.map((s) => { const f = Math.round(RATE / 11025); return attackEnvelope(new Decimator(f).process(s.buffer.getChannelData(0)), RATE / f); });
  stems.forEach((s, i) => {
    if (!i) { s.offset = 0; s.rate = 1; s.sure = true; return; }
    const expected = s.start_offset != null && stems[0].start_offset != null ? s.start_offset - stems[0].start_offset : 0;
    let r = alignEnvelopes(env[0], env[i], expected, 0.8);
    if (!r.sure) r = alignEnvelopes(env[0], env[i], expected, 3);
    s.offset = r.offset; s.rate = r.rate; s.sure = r.sure;
  });
  const first = Math.min(...stems.map((s) => s.offset));
  stems.forEach((s) => { s.start = s.offset - first; });
  return Math.max(...stems.map((s) => s.start + s.buffer.duration / s.rate));
}

/** Connects all stems to a context and starts them at timeline position `from`. */
function schedule(ctx, stems, dest, when, from) {
  return stems.map((s) => {
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = s.buffer; src.playbackRate.value = s.rate; g.gain.value = s.level(); src.connect(g).connect(dest);
    const into = from - s.start;
    if (into >= 0) { if (into * s.rate < s.buffer.duration) src.start(when, into * s.rate); } else src.start(when - into);
    return { src, g };
  });
}
function limiter(ctx) { const c = ctx.createDynamicsCompressor(); c.threshold.value = -6; c.knee.value = 4; c.ratio.value = 12; c.attack.value = 0.003; c.release.value = 0.15; return c; }

function toWav(buf) {
  const ch = buf.numberOfChannels, n = buf.length, out = new DataView(new ArrayBuffer(44 + n * ch * 2)), str = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); out.setUint32(4, 36 + n * ch * 2, true); str(8, 'WAVEfmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
  out.setUint32(24, buf.sampleRate, true); out.setUint32(28, buf.sampleRate * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); str(36, 'data'); out.setUint32(40, n * ch * 2, true);
  const data = Array.from({ length: ch }, (_, c) => buf.getChannelData(c));
  for (let i = 0, o = 44; i < n; i++) for (let c = 0; c < ch; c++, o += 2) out.setInt16(o, Math.max(-1, Math.min(1, data[c][i])) * 32767, true);
  return new Blob([out], { type: 'audio/wav' });
}

export function stemsCard(root, take, pauseMain) {
  let stems = [], voices = [], playing = false, pos = 0, t0 = 0, total = 0, raf = 0, dead = false, loaded = false, master = null;
  const card = h('div', { class: 'card', style: 'margin-top:20px' }); let ui = {};
  const label = (s) => s.part || s.author || 'Stem';

  async function list() {
    try { stems = await api.rpc('stems', { p_token: S.token, p_session: take.session_id }); } catch { return; }
    if (dead || !stems.length) return;
    swap(root, card); intro();
  }
  function intro() {
    const minutes = stems.reduce((a, s) => a + (Number(s.duration) || 0), 0) / 60;
    swap(card, h('h3', {}, stems.length === 1 ? '1 stem so far' : `${stems.length} stems`),
      h('p', { class: 'muted' }, stems.map((s) => `${label(s)}${s.part && s.author ? ` (${s.author})` : ''}`).join(', ')),
      stems.length === 1 ? h('p', { class: 'muted small' }, 'The rest show up here as each phone finishes sending.') : null,
      h('div', { class: 'row' }, stems.length > 1 ? h('button', { class: 'btn primary grow', onclick: async (e) => { const b = e.currentTarget; if (minutes > 45 && !(await confirmSheet('These stems are long and may be too much for a phone. Open them anyway?', 'Open', false))) return; b.disabled = true; load(b); } }, 'Open the mixer') : null,
        h('button', { class: 'btn', onclick: list }, 'Check for more')));
  }

  async function load(btn) {
    try {
      const saved = local('mix.' + take.session_id) || {};
      for (let i = 0; i < stems.length; i++) { btn.textContent = `Loading ${i + 1} of ${stems.length}…`; const s = stems[i]; s.buffer = await decode(s.path); s.vol = saved[s.id] ?? 0.8; s.mute = false; s.solo = false; if (dead) return; }
      btn.textContent = 'Lining them up…'; await new Promise((r) => setTimeout(r, 30));
      total = lineUp(stems);
      stems.forEach((s) => { s.level = () => (s.mute || (!s.solo && stems.some((x) => x.solo)) ? 0 : s.vol * s.vol * 1.25); });
      loaded = true; mixer();
    } catch (e) { console.error(e); toast('Couldn’t open the stems on this device. Try again, or on a computer.', true); intro(); }
  }

  const now = () => (playing ? Math.min(total, Math.max(0, pos + audioCtx().currentTime - t0)) : pos);
  function halt() { voices.forEach((v) => { try { v.src.stop(); } catch { /* never started */ } v.g.disconnect(); }); voices = []; }
  function play(from = pos) {
    const ctx = audioCtx(); halt(); pauseMain();
    if (from >= total - 0.05) from = 0;
    if (!master || master.context !== ctx) { master = limiter(ctx); master.connect(ctx.destination); }
    pos = from; t0 = ctx.currentTime + 0.06; voices = schedule(ctx, stems, master, t0, from); playing = true; button(); tick();
  }
  function pause() { if (!playing) return; pos = now(); playing = false; halt(); button(); cancelAnimationFrame(raf); }
  function seek(t) { const was = playing; pause(); pos = Math.max(0, Math.min(total, t)); if (was) play(pos); else paint(); }
  const levels = () => voices.forEach((v, i) => v.g.gain.setTargetAtTime(stems[i].level(), audioCtx().currentTime, 0.02));
  const button = () => { swap(ui.play, icon(playing ? 'pause' : 'play')); ui.play.setAttribute('aria-label', playing ? 'Pause the stems' : 'Play the stems'); };
  const tick = () => { paint(); if (playing && now() >= total) { pause(); pos = 0; paint(); return; } if (playing) raf = requestAnimationFrame(tick); };

  function paint() {
    const p = now(); ui.time.textContent = `${fmtTime(p)} / ${fmtTime(total)}`; ui.seek.value = total ? p / total * 1000 : 0;
    stems.forEach((s) => {
      const c = s.canvas, w = c.clientWidth, dpr = Math.min(2, window.devicePixelRatio || 1); if (!w) return;
      if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(40 * dpr); }
      const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, 40);
      const grad = ribbon(g, w), pk = s.peaks || [], len = s.buffer.duration / s.rate, on = s.level() > 0;
      for (let x = 0; x < w; x += 3) { const t = x / w * total, i = Math.floor((t - s.start) / len * pk.length); if (i < 0 || i >= pk.length) continue; const bh = Math.max(2, Math.sqrt(pk[i] / 100) * 38); g.fillStyle = !on ? '#24234f' : t <= p ? grad : '#4a478c'; g.fillRect(x, 20 - bh / 2, 2, bh); }
    });
  }

  async function saveMix(btn) {
    btn.disabled = true; btn.textContent = 'Mixing…'; pause();
    try {
      const Off = window.OfflineAudioContext || window.webkitOfflineAudioContext, off = new Off(1, Math.ceil(total * RATE), RATE), lim = limiter(off); lim.connect(off.destination);
      schedule(off, stems, lim, 0, 0);
      const mix = await new Promise((ok, no) => { off.oncomplete = (e) => ok(e.renderedBuffer); const p = off.startRendering(); if (p && p.catch) p.catch(no); });
      const f = Math.round(RATE / 11025), an = new Analyzer(RATE / f); an.push(new Decimator(f).process(mix.getChannelData(0)));
      const info = an.result(), blob = toWav(mix);
      const saved = await storeTake({ ...info, blob, ext: 'wav', mime: 'audio/wav' }, { title: `${take.title} (mix)`.slice(0, 120), song_id: take.song_id, bpm: info.bpm, key: info.key, kind: 'take' }, (p) => { btn.textContent = `Saving ${Math.round(p * 100)}%`; });
      await reload(); toast('Mix saved for the band'); go('take/' + saved.id);
    } catch (e) { toast(errText(e), true); btn.disabled = false; btn.textContent = 'Save this mix'; }
  }

  /** One stem as a WAV that starts at the shared zero point, so stems drop into any DAW already lined up. */
  async function download(s) {
    const Off = window.OfflineAudioContext || window.webkitOfflineAudioContext, off = new Off(1, Math.ceil(total * RATE), RATE);
    schedule(off, [{ ...s, level: () => 1 }], off.destination, 0, 0);
    const buf = await new Promise((ok, no) => { off.oncomplete = (e) => ok(e.renderedBuffer); const p = off.startRendering(); if (p && p.catch) p.catch(no); });
    const url = URL.createObjectURL(toWav(buf)), a = h('a', { href: url, download: `${take.title} - ${label(s)}.wav`.replace(/[^\w .()-]+/g, '') });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function mixer() {
    ui.play = h('button', { class: 'play', onclick: () => (playing ? pause() : play()) }); ui.time = h('span', { class: 'num' });
    ui.seek = h('input', { type: 'range', min: 0, max: 1000, value: 0, 'aria-label': 'Position in the mix', oninput: (e) => seek(e.target.value / 1000 * total) });
    const unsure = stems.filter((s) => !s.sure);
    swap(card, h('h3', {}, 'Mixer'),
      h('div', { class: 'row' }, ui.play, h('div', { class: 'grow' }, ui.seek, ui.time)),
      unsure.length ? h('p', { class: 'small', style: 'color:var(--amber);margin:10px 0 0' }, `Couldn’t match ${unsure.map(label).join(' and ')} by ear, so the timing there may be a little off.`) : null,
      h('div', { style: 'margin-top:12px' }, stems.map((s) => {
        s.canvas = h('canvas', {});
        const tog = (key, letter, word) => { const b = h('button', { class: `btn sm ms ${key}`, 'aria-pressed': String(s[key]), 'aria-label': `${word} ${label(s)}`, onclick: () => { s[key] = !s[key]; b.setAttribute('aria-pressed', String(s[key])); levels(); paint(); } }, letter); return b; };
        return h('div', { class: 'stem' },
          h('div', { class: 'row', style: 'gap:6px' }, h('div', { class: 'grow' }, h('b', { class: 'num' }, label(s)), s.part && s.author ? h('span', { class: 'muted small' }, '  ' + s.author) : null),
            tog('mute', 'M', 'Mute'), tog('solo', 'S', 'Solo'), h('button', { class: 'icon-btn', 'aria-label': 'Download ' + label(s), onclick: () => download(s).catch(() => toast('Couldn’t make that file here', true)) }, icon('download'))),
          s.canvas, h('input', { type: 'range', min: 0, max: 1, step: 0.01, value: s.vol, 'aria-label': 'Volume for ' + label(s), oninput: (e) => { s.vol = Number(e.target.value); levels(); local('mix.' + take.session_id, Object.fromEntries(stems.map((x) => [x.id, x.vol]))); } }));
      })),
      h('button', { class: 'btn block', style: 'margin-top:12px', onclick: (e) => saveMix(e.currentTarget) }, 'Save this mix'),
      h('p', { class: 'muted small', style: 'margin:10px 0 0' }, 'Every phone hears the whole room a little, so muting a stem turns that player down rather than off.'));
    button(); requestAnimationFrame(paint);
  }

  list();
  return { close: () => { dead = true; playing = false; halt(); cancelAnimationFrame(raf); if (loaded) stems.forEach((s) => { s.buffer = null; }); } };
}
