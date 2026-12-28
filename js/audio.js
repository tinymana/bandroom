// Microphone capture, recording (manual and hands-free), file analysis, metronome and tuner.
import { Analyzer, Decimator, detectPitch, freqToNote } from './dsp.js';

const TAP_WORKLET = `class BandroomTap extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(2048);this.n=0}
process(i){const c=i[0];if(c&&c[0]){const l=c[0],r=c[1]||l;for(let k=0;k<l.length;k++){this.b[this.n++]=(l[k]+r[k])*0.5;if(this.n===2048){this.port.postMessage(this.b.slice());this.n=0}}}return true}}
registerProcessor('bandroom-tap',BandroomTap)`;

let sharedCtx = null;
export function audioCtx() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!sharedCtx || sharedCtx.state === 'closed') sharedCtx = new Ctx();
  if (sharedCtx.state === 'suspended') sharedCtx.resume();
  return sharedCtx;
}

let activeMic = null; // only one thing listens at a time
export function micSupported() { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia); }
/** Why the microphone can't be used here, in plain words. Empty when it can. */
export function micProblem() {
  if (micSupported()) return '';
  return window.isSecureContext === false ? 'The microphone only works on the secure version of this site, the one that starts with https.' : 'This browser can’t use the microphone. Open Bandroom in Safari or Chrome.';
}
/** Steps to allow the microphone again in the browser this is running in. */
export function micSteps() {
  const ua = navigator.userAgent, ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (ios && /CriOS/.test(ua)) return 'Open the iPhone Settings app, find Chrome in the list of apps, and turn on Microphone. Then come back here.';
  if (ios) return 'Tap the page menu button in Safari’s address bar, then Website Settings, and set Microphone to Allow.';
  if (/Android/.test(ua)) return 'Tap the icon to the left of the web address, then Permissions, and turn on Microphone.';
  return 'Click the icon to the left of the web address and allow the microphone for this site.';
}
export function recordingSupported() { return micSupported() && typeof window.MediaRecorder !== 'undefined'; }

/** Opens the microphone for music (no voice processing) and hands low-rate mono PCM to listeners. */
export class Capture {
  constructor() { this.onPcm = null; this.level = 0; this.sr = 11025; this.stream = null; }
  async open(channels = 2) {
    if (activeMic) activeMic.close();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: channels } },
    });
    activeMic = this;
    const ctx = (this.ctx = audioCtx());
    const factor = Math.max(1, Math.round(ctx.sampleRate / 11025));
    this.sr = ctx.sampleRate / factor;
    const dec = new Decimator(factor);
    const feed = (block) => {
      const pcm = dec.process(block);
      let peak = 0;
      for (let i = 0; i < pcm.length; i++) { const a = pcm[i] < 0 ? -pcm[i] : pcm[i]; if (a > peak) peak = a; }
      this.level = peak;
      if (this.onPcm) this.onPcm(pcm, peak);
    };
    this.src = ctx.createMediaStreamSource(this.stream);
    this.mute = ctx.createGain(); this.mute.gain.value = 0; this.mute.connect(ctx.destination);
    try {
      const url = URL.createObjectURL(new Blob([TAP_WORKLET], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url); URL.revokeObjectURL(url);
      this.tap = new AudioWorkletNode(ctx, 'bandroom-tap');
      this.tap.port.onmessage = (e) => feed(e.data);
    } catch {
      this.tap = ctx.createScriptProcessor(2048, 2, 1);
      this.tap.onaudioprocess = (e) => {
        const l = e.inputBuffer.getChannelData(0), r = e.inputBuffer.numberOfChannels > 1 ? e.inputBuffer.getChannelData(1) : l;
        const m = new Float32Array(l.length);
        for (let i = 0; i < l.length; i++) m[i] = (l[i] + r[i]) * 0.5;
        feed(m);
      };
    }
    this.src.connect(this.tap); this.tap.connect(this.mute);
    try { this.wake = await navigator.wakeLock?.request('screen'); } catch { /* screen may sleep */ }
    this._vis = async () => { if (document.visibilityState === 'visible' && this.stream) { try { this.wake = await navigator.wakeLock?.request('screen'); } catch { /* ignore */ } } };
    document.addEventListener('visibilitychange', this._vis);
    return this;
  }
  close() {
    if (activeMic === this) activeMic = null;
    document.removeEventListener('visibilitychange', this._vis);
    try { this.wake?.release(); } catch { /* ignore */ }
    try { this.src?.disconnect(); this.tap?.disconnect(); this.mute?.disconnect(); } catch { /* ignore */ }
    if (this.tap?.port) this.tap.port.onmessage = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null; this.onPcm = null;
  }
}

function pickMime() {
  const order = ['audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
  return order.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}
const extFor = (mime) => (mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm');

/** One recording in progress: the encoded audio plus its analysis. */
export class Take {
  constructor(capture) {
    this.startedAt = Date.now();
    this.mime = pickMime();
    this.rec = new MediaRecorder(capture.stream, { ...(this.mime ? { mimeType: this.mime } : {}), audioBitsPerSecond: 128000 });
    this.chunks = []; this.bytes = 0;
    this.rec.ondataavailable = (e) => { if (e.data && e.data.size) { this.chunks.push(e.data); this.bytes += e.data.size; } };
    this.analyzer = new Analyzer(capture.sr);
    this.rec.onstart = () => { this.startedAt = Date.now(); };
    this.rec.start(1000);
  }
  push(pcm) { this.analyzer.push(pcm); }
  discard() { try { this.rec.ondataavailable = null; this.rec.stop(); } catch { /* already stopped */ } this.chunks = []; }
  finish() {
    return new Promise((resolve) => {
      const done = () => {
        const type = (this.rec.mimeType || this.mime || 'audio/webm').split(';')[0];
        resolve({ blob: new Blob(this.chunks, { type }), mime: type, ext: extFor(type), ...this.analyzer.result() });
      };
      this.rec.onstop = done;
      try { this.rec.stop(); } catch { done(); }
    });
  }
}

/**
 * A recording session. Manual: start() / stop(). Hands-free: arm() and it starts when the band
 * plays and stops when they stop, handing each take to onTake, then listens for the next one.
 * While armed it keeps a short rolling recording going so the first notes are never cut off.
 */
export class Session {
  constructor({ onState, onTake, onLevel }) {
    this.onState = onState || (() => {}); this.onTake = onTake || (() => {}); this.onLevel = onLevel || (() => {});
    this.state = 'closed'; this.capture = new Capture(); this.take = null; this.handsFree = false;
    this.threshold = 0.08; this.minTake = 12; this.quietToStop = 8; this.preRoll = 5;
  }
  set(state) { this.state = state; this.onState(state); }
  async open() {
    await this.capture.open();
    this.capture.onPcm = (pcm, peak) => this._pcm(pcm, peak);
    this.set('standby');
  }
  /** Seconds recorded in the current take (not counting lead-in while armed). */
  get elapsed() { return this.state === 'recording' && this.take ? this.take.analyzer.duration - this.lead : 0; }
  get analyzer() { return this.take?.analyzer; }

  start() { // manual
    this.handsFree = false; this.take?.discard();
    this.take = new Take(this.capture); this.lead = 0; this.set('recording');
  }
  arm() { // hands-free
    this.handsFree = true; this.take?.discard();
    this.take = new Take(this.capture); this.floor = []; this.hot = 0; this.set('armed');
  }
  async stop() { // manual stop, or "done" in hands-free
    const take = this.take; this.take = null;
    const wasRecording = this.state === 'recording';
    this.set('standby');
    if (!take) return null;
    if (!wasRecording) { take.discard(); return null; }
    return take.finish();
  }
  close() { this.take?.discard(); this.take = null; this.capture.close(); this.state = 'closed'; }

  _pcm(pcm, peak) {
    this.onLevel(peak);
    const take = this.take;
    if (!take) return;
    take.push(pcm);
    const chunkSec = pcm.length / this.capture.sr;
    if (this.state === 'armed') {
      if (this.floor.length < 24) { // first second or so: learn how loud the quiet room is
        this.floor.push(peak);
        if (this.floor.length === 24) {
          const sorted = [...this.floor].sort((a, b) => a - b);
          this.threshold = Math.min(0.5, Math.max(0.05, sorted[18] * 3));
        }
        return;
      }
      this.hot = peak > this.threshold ? this.hot + 1 : Math.max(0, this.hot - 1);
      if (this.hot >= 6) { // about a third of a second of real sound
        this.lead = Math.max(0, take.analyzer.duration - 0.6); this.quiet = 0; this.set('recording');
      } else if (take.analyzer.duration > this.preRoll && this.hot === 0) {
        take.discard(); this.take = new Take(this.capture); // roll the lead-in forward
      }
    } else if (this.state === 'recording' && this.handsFree) {
      this.quiet = peak > this.threshold * 0.6 ? 0 : this.quiet + chunkSec;
      if (this.quiet >= this.quietToStop) {
        const played = take.analyzer.duration - this.lead - this.quiet;
        this.take = new Take(this.capture); this.floor = new Array(24).fill(0); this.hot = 0; // keep the learned threshold
        this.set('armed');
        if (played >= this.minTake) take.finish().then((t) => this.onTake(t));
        else { take.discard(); this.onTake(null, played); }
      }
    }
  }
}

/** Listens without recording, for the tempo/key finder. */
export class Listener {
  constructor(onUpdate) { this.onUpdate = onUpdate; this.capture = new Capture(); }
  async start() {
    await this.capture.open();
    this.analyzer = new Analyzer(this.capture.sr);
    let since = 0;
    this.capture.onPcm = (pcm, peak) => {
      this.analyzer.push(pcm); since += pcm.length;
      if (since > this.capture.sr * 1.5) { since = 0; this.onUpdate({ tempo: this.analyzer.tempo(20), key: this.analyzer.key(), level: peak, seconds: this.analyzer.duration }); }
    };
  }
  stop() { this.capture.close(); }
}

/** Analyses an uploaded audio file. Always resolves; fields are null when it can't tell. */
export async function analyzeFile(file) {
  const out = { duration: null, bpm: null, key: null, keyAlt: null, peaks: null };
  try { out.duration = await probeDuration(file); } catch { /* unknown */ }
  if (file.size > 80e6 || (out.duration && out.duration > 45 * 60)) return out; // too big to decode on a phone
  try {
    const Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    let ctx;
    for (const sr of [11025, 22050, 44100]) { try { ctx = new Off(1, 1, sr); break; } catch { /* try a higher rate */ } }
    const buf = await file.arrayBuffer();
    const audio = await new Promise((res, rej) => { const p = ctx.decodeAudioData(buf, res, rej); if (p && p.then) p.then(res, rej); });
    const factor = Math.max(1, Math.round(audio.sampleRate / 11025)), dec = new Decimator(factor), an = new Analyzer(audio.sampleRate / factor);
    const l = audio.getChannelData(0), r = audio.numberOfChannels > 1 ? audio.getChannelData(1) : null;
    const step = 1 << 16, mix = new Float32Array(step);
    for (let i = 0, n = 0; i < l.length; i += step, n++) {
      const end = Math.min(l.length, i + step), m = mix.subarray(0, end - i);
      for (let j = i; j < end; j++) m[j - i] = r ? (l[j] + r[j]) * 0.5 : l[j];
      an.push(dec.process(m));
      if (n % 8 === 7) await new Promise((res) => setTimeout(res)); // let the screen breathe
    }
    Object.assign(out, an.result());
    out.duration = Math.round(audio.duration * 10) / 10;
  } catch (e) { console.warn('analysis skipped', e); }
  return out;
}

function probeDuration(file) {
  return new Promise((resolve, reject) => {
    const a = new Audio(), url = URL.createObjectURL(file);
    const done = (v) => { URL.revokeObjectURL(url); a.src = ''; v ? resolve(v) : reject(new Error('no duration')); };
    a.preload = 'metadata';
    a.onloadedmetadata = () => {
      if (isFinite(a.duration)) return done(a.duration);
      a.currentTime = 1e7; // recordings without a length header: seek to the end to find it
      a.ontimeupdate = () => { a.ontimeupdate = null; done(isFinite(a.duration) ? a.duration : a.currentTime); };
    };
    a.onerror = () => done(null);
    setTimeout(() => done(null), 8000);
    a.src = url;
  });
}

export class Metronome {
  constructor() { this.bpm = 100; this.beats = 4; this.on = false; this.onBeat = null; }
  start() {
    if (this.on) return;
    const ctx = audioCtx();
    this.on = true; this.beat = 0; this.next = ctx.currentTime + 0.08;
    this.timer = setInterval(() => {
      while (this.next < ctx.currentTime + 0.15) {
        const n = this.beat % this.beats, t = this.next;
        const osc = ctx.createOscillator(), g = ctx.createGain();
        osc.frequency.value = n === 0 ? 1760 : 1175; osc.type = 'triangle';
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(n === 0 ? 0.7 : 0.45, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
        osc.connect(g).connect(ctx.destination); osc.start(t); osc.stop(t + 0.08);
        setTimeout(() => this.on && this.onBeat && this.onBeat(n), Math.max(0, (t - ctx.currentTime) * 1000));
        this.next += 60 / this.bpm; this.beat++;
      }
    }, 25);
  }
  stop() { this.on = false; clearInterval(this.timer); }
}

export class Tuner {
  constructor(onNote, bass) { this.onNote = onNote; this.bass = !!bass; }
  async start() {
    if (activeMic) activeMic.close();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    activeMic = this;
    const ctx = audioCtx();
    this.src = ctx.createMediaStreamSource(this.stream);
    this.node = ctx.createAnalyser(); this.node.fftSize = 8192;
    this.src.connect(this.node);
    const buf = new Float32Array(this.node.fftSize), recent = [];
    this.timer = setInterval(() => {
      this.node.getFloatTimeDomainData(buf);
      // Bass needs a longer look (low B is 31 Hz), so it runs at half rate over the whole buffer.
      const f = this.bass ? detectPitch(new Decimator(2).process(buf), ctx.sampleRate / 2, 27, 500) : detectPitch(buf.subarray(buf.length - 4096), ctx.sampleRate);
      if (!f) { recent.length = 0; return this.onNote(null); }
      recent.push(f); if (recent.length > 5) recent.shift();
      const mid = [...recent].sort((a, b) => a - b)[recent.length >> 1];
      this.onNote({ freq: mid, ...freqToNote(mid) });
    }, 70);
  }
  close() { this.stop(); }
  stop() {
    clearInterval(this.timer);
    if (activeMic === this) activeMic = null;
    try { this.src?.disconnect(); } catch { /* ignore */ }
    this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null;
  }
}

/** Plays a plucked reference note. Harmonics keep bass notes audible on a phone speaker. */
export function playTone(freq, seconds = 2) {
  const ctx = audioCtx(), t = ctx.currentTime, osc = ctx.createOscillator(), lp = ctx.createBiquadFilter(), g = ctx.createGain();
  osc.type = 'sawtooth'; osc.frequency.value = freq; lp.type = 'lowpass'; lp.frequency.value = Math.max(900, freq * 6);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
  osc.connect(lp).connect(g).connect(ctx.destination); osc.start(t); osc.stop(t + seconds + 0.05);
}
