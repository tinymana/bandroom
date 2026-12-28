// Bandroom audio analysis: tempo, key, waveform peaks, pitch — no dependencies.
// Works on mono PCM at a low sample rate (about 11–12 kHz) fed in a stream, so an
// hour-long practice costs a few MB of memory instead of a decoded copy of the audio.

const MAJ_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const MIN_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'B♭', 'B'];
const SHARP = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
const KK_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const n2 = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = n2;
      }
    }
  }
}

function hann(n) {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
  return w;
}

class Grow {
  constructor(Type, cap = 4096) { this.a = new Type(cap); this.n = 0; }
  push(v) {
    if (this.n === this.a.length) { const b = new this.a.constructor(this.n * 2); b.set(this.a); this.a = b; }
    this.a[this.n++] = v;
  }
  view(from = 0) { return this.a.subarray(Math.max(0, from), this.n); }
}

/** Averages groups of `factor` samples: a cheap low-pass + downsample. */
export class Decimator {
  constructor(factor) { this.f = Math.max(1, Math.round(factor)); this.acc = 0; this.c = 0; }
  process(input) {
    const f = this.f, out = new Float32Array(Math.floor((this.c + input.length) / f));
    let o = 0, acc = this.acc, c = this.c;
    for (let i = 0; i < input.length; i++) {
      acc += input[i];
      if (++c === f) { out[o++] = acc / f; acc = 0; c = 0; }
    }
    this.acc = acc; this.c = c;
    return out;
  }
}

export class Analyzer {
  constructor(sampleRate) {
    this.sr = sampleRate;
    this.oN = 512; this.oHop = 128; this.cN = 4096; this.cHop = 2048;
    this.fps = this.sr / this.oHop;
    this.ring = new Float32Array(8192); this.w = 0;
    this.oWin = hann(this.oN); this.cWin = hann(this.cN);
    this.oRe = new Float32Array(this.oN); this.oIm = new Float32Array(this.oN);
    this.cRe = new Float32Array(this.cN); this.cIm = new Float32Array(this.cN);
    this.prev = new Float32Array(this.oN / 2);
    this.env = new Grow(Float32Array, 8192);
    this.chroma = new Float64Array(12);
    this.chromaFrames = 0;
    // pitch class for each chroma FFT bin between 60 Hz and 2 kHz (-1 = ignore)
    this.binPc = new Int8Array(this.cN / 2).fill(-1);
    for (let b = 1; b < this.cN / 2; b++) {
      const f = b * this.sr / this.cN;
      if (f < 60 || f > 2000) continue;
      const midi = Math.round(69 + 12 * Math.log2(f / 440));
      this.binPc[b] = ((midi % 12) + 12) % 12;
    }
    // waveform: loudest sample in each 50 ms slice
    this.slice = Math.round(this.sr * 0.05); this.sliceMax = 0; this.sliceN = 0;
    this.slices = new Grow(Uint8Array, 4096);
    this.level = 0; // most recent slice peak, 0..1, for live meters
    this.clipped = 0;
  }

  get duration() { return this.w / this.sr; }

  push(samples) {
    const ring = this.ring, mask = ring.length - 1;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      ring[this.w & mask] = s; this.w++;
      const a = s < 0 ? -s : s;
      if (a > this.sliceMax) this.sliceMax = a;
      if (++this.sliceN === this.slice) {
        this.level = this.sliceMax;
        if (this.sliceMax > 0.985) this.clipped++;
        this.slices.push(Math.min(255, Math.round(Math.sqrt(this.sliceMax) * 255)));
        this.sliceMax = 0; this.sliceN = 0;
      }
      if (this.w % this.oHop === 0 && this.w >= this.oN) this._onset();
      if (this.w % this.cHop === 0 && this.w >= this.cN) this._chroma();
    }
  }

  _frame(n, win, re, im) {
    const ring = this.ring, mask = ring.length - 1, start = this.w - n;
    for (let i = 0; i < n; i++) { re[i] = ring[(start + i) & mask] * win[i]; im[i] = 0; }
    fft(re, im);
  }

  _onset() {
    const re = this.oRe, im = this.oIm, prev = this.prev;
    this._frame(this.oN, this.oWin, re, im);
    let flux = 0;
    for (let b = 1; b < this.oN / 2; b++) {
      const m = Math.log(1 + 100 * Math.hypot(re[b], im[b]));
      const d = m - prev[b];
      if (d > 0) flux += d;
      prev[b] = m;
    }
    this.env.push(flux);
  }

  _chroma() {
    const re = this.cRe, im = this.cIm, half = this.cN / 2;
    this._frame(this.cN, this.cWin, re, im);
    const mag = re; // reuse
    let energy = 0;
    for (let b = 0; b < half; b++) { mag[b] = Math.hypot(re[b], im[b]); energy += mag[b]; }
    if (energy / half < 0.02) return; // near silence
    const frame = new Float64Array(12);
    let sum = 0;
    for (let b = 2; b < half - 1; b++) {
      const pc = this.binPc[b];
      if (pc < 0) continue;
      const m = mag[b];
      if (m > mag[b - 1] && m >= mag[b + 1]) { const v = Math.sqrt(m); frame[pc] += v; sum += v; }
    }
    if (sum <= 0) return;
    for (let i = 0; i < 12; i++) this.chroma[i] += frame[i] / sum;
    this.chromaFrames++;
  }

  /** Estimated tempo over the last `seconds` (or everything). → {bpm, confidence} or null. */
  tempo(seconds) {
    const fps = this.fps;
    const raw = this.env.view(seconds ? this.env.n - Math.round(seconds * fps) : 0);
    const n = raw.length;
    if (n < fps * 5) return null;
    // remove the slow-moving average so only attacks remain
    const e = new Float32Array(n), halfWin = Math.round(fps * 0.5);
    let run = 0, cnt = 0, total = 0;
    for (let i = 0; i < Math.min(n, halfWin); i++) { run += raw[i]; cnt++; }
    for (let i = 0; i < n; i++) {
      const add = i + halfWin, drop = i - halfWin - 1;
      if (add < n && i > 0) { run += raw[add]; cnt++; }
      if (drop >= 0) { run -= raw[drop]; cnt--; }
      const v = raw[i] - run / cnt;
      e[i] = v > 0 ? v : 0; total += e[i];
    }
    if (total / n < 1e-4) return null;
    const maxLag = Math.min(n >> 1, Math.ceil(fps * 4.9));
    const acf = new Float32Array(maxLag + 2);
    for (let l = 0; l <= maxLag; l++) {
      let s = 0;
      const lim = n - l;
      for (let i = 0; i < lim; i++) s += e[i] * e[i + l];
      acf[l] = s / lim;
    }
    const a0 = acf[0] || 1;
    const at = (p) => { // interpolated autocorrelation at fractional lag
      if (p >= maxLag) return null;
      const i = Math.floor(p), f = p - i;
      return (acf[i] * (1 - f) + acf[i + 1] * f) / a0;
    };
    const score = (bpm) => {
      const p = fps * 60 / bpm;
      let s = 0, wsum = 0;
      for (let k = 1; k <= 4; k++) {
        const v = at(k * p);
        if (v === null) break;
        const w = 1 / k; s += w * v; wsum += w;
      }
      if (!wsum) return 0;
      const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 118) / 0.85, 2));
      return (s / wsum) * prior;
    };
    let best = 0, bestBpm = 0, sum = 0, count = 0;
    for (let bpm = 52; bpm <= 208; bpm += 0.5) {
      const s = score(bpm); sum += s; count++;
      if (s > best) { best = s; bestBpm = bpm; }
    }
    if (!bestBpm) return null;
    for (let bpm = bestBpm - 0.5; bpm <= bestBpm + 0.5; bpm += 0.05) {
      const s = score(bpm);
      if (s > best) { best = s; bestBpm = bpm; }
    }
    const confidence = Math.max(0, Math.min(1, (best / (sum / count) - 1) / 4));
    return { bpm: Math.round(bestBpm), confidence };
  }

  /** Estimated key from everything heard so far. → {key, tonic, mode, confidence} or null. */
  key() {
    if (this.chromaFrames < 4) return null;
    const c = this.chroma;
    const corr = (profile, shift) => {
      let mx = 0, my = 0;
      for (let i = 0; i < 12; i++) { mx += c[(i + shift) % 12]; my += profile[i]; }
      mx /= 12; my /= 12;
      let num = 0, dx = 0, dy = 0;
      for (let i = 0; i < 12; i++) {
        const x = c[(i + shift) % 12] - mx, y = profile[i] - my;
        num += x * y; dx += x * x; dy += y * y;
      }
      return num / Math.sqrt(dx * dy || 1);
    };
    const all = [];
    for (let t = 0; t < 12; t++) {
      all.push({ tonic: t, mode: 'major', r: corr(KK_MAJ, t) });
      all.push({ tonic: t, mode: 'minor', r: corr(KK_MIN, t) });
    }
    all.sort((a, b) => b.r - a.r);
    let top = all[0];
    // A major key and its relative minor share all their notes and often score alike;
    // when it is close, go with whichever home note is actually played more.
    const second = all[1];
    const relative = top.mode !== second.mode && (top.mode === 'minor' ? (top.tonic + 3) % 12 : (top.tonic + 9) % 12) === second.tonic;
    if (relative && top.r - second.r < 0.1 && c[second.tonic] > c[top.tonic]) { all[0] = second; all[1] = top; top = second; }
    return {
      key: keyName(top.tonic, top.mode), tonic: top.tonic, mode: top.mode,
      confidence: Math.max(0, Math.min(1, (top.r - all[1].r) * 4 + (top.r > 0.6 ? 0.3 : 0))),
      runnerUp: keyName(all[1].tonic, all[1].mode),
      relative: keyName(top.mode === 'minor' ? (top.tonic + 3) % 12 : (top.tonic + 9) % 12, top.mode === 'minor' ? 'major' : 'minor'),
    };
  }

  /** Waveform outline: `count` integers 0..100. */
  peaks(count = 400) {
    const s = this.slices.view(), n = s.length;
    if (!n) return [];
    count = Math.min(count, n);
    const out = new Array(count);
    for (let i = 0; i < count; i++) {
      const a = Math.floor(i * n / count), b = Math.max(a + 1, Math.floor((i + 1) * n / count));
      let m = 0;
      for (let j = a; j < b; j++) if (s[j] > m) m = s[j];
      out[i] = Math.round(m / 255 * 100);
    }
    return out;
  }

  result() {
    const t = this.tempo(), k = this.key();
    return {
      duration: Math.round(this.duration * 10) / 10,
      bpm: t && t.confidence > 0.2 ? t.bpm : null,
      key: k && k.confidence > 0.1 ? k.key : null,
      keyAlt: k && k.confidence > 0.1 ? k.relative : null, // same notes, other home chord
      peaks: this.peaks(400),
      clipped: this.clipped > 5,
    };
  }
}

/** Fundamental frequency of a mono buffer (YIN-style), or null if no clear pitch. */
export function detectPitch(buf, sr, fmin = 55, fmax = 1400) {
  const n = buf.length;
  let rms = 0;
  for (let i = 0; i < n; i++) rms += buf[i] * buf[i];
  if (Math.sqrt(rms / n) < 0.008) return null;
  const tauMin = Math.max(2, Math.floor(sr / fmax)), tauMax = Math.min(Math.floor(sr / fmin), (n >> 1) - 1);
  const W = n - tauMax, d = new Float32Array(tauMax + 2);
  let cum = 0, found = -1;
  for (let tau = 1; tau <= tauMax; tau++) {
    let s = 0;
    for (let i = 0; i < W; i++) { const x = buf[i] - buf[i + tau]; s += x * x; }
    cum += s;
    d[tau] = cum ? s * tau / cum : 1;
    if (tau > tauMin + 1 && found < 0 && d[tau - 1] < 0.12 && d[tau - 1] <= d[tau]) { found = tau - 1; break; }
  }
  if (found < 0) return null;
  const a = d[found - 1], b = d[found], c = d[found + 1];
  const shift = (a - 2 * b + c) ? 0.5 * (a - c) / (a - 2 * b + c) : 0;
  return sr / (found + shift);
}

export function freqToNote(freq, a4 = 440) {
  const midi = 69 + 12 * Math.log2(freq / a4), near = Math.round(midi);
  return { name: SHARP[((near % 12) + 12) % 12], octave: Math.floor(near / 12) - 1, cents: Math.round((midi - near) * 100) };
}

// ---------- music theory helpers ----------

export function keyName(tonic, mode) { return (mode === 'minor' ? MIN_NAMES : MAJ_NAMES)[tonic] + ' ' + mode; }
export const ALL_KEYS = [];
for (let t = 0; t < 12; t++) ALL_KEYS.push(keyName(t, 'major'));
for (let t = 0; t < 12; t++) ALL_KEYS.push(keyName(t, 'minor'));

const LETTER = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export function parseKey(str) {
  const m = /^\s*([A-Ga-g])\s*([#♯b♭]?)\s*(m(?!aj)|min|minor)?/.exec(str || '');
  if (!m) return null;
  let t = LETTER[m[1].toUpperCase()];
  if (m[2] === '#' || m[2] === '♯') t++; else if (m[2] === 'b' || m[2] === '♭') t--;
  t = (t + 12) % 12;
  const mode = m[3] || /minor/i.test(str) ? 'minor' : 'major';
  return { tonic: t, mode, key: keyName(t, mode) };
}

const FLAT_MAJ = new Set([5, 10, 3, 8, 1]), FLAT_MIN = new Set([2, 7, 0, 5, 10, 3]);
function spell(tonic, mode) { return (mode === 'minor' ? FLAT_MIN : FLAT_MAJ).has(tonic) ? FLAT : SHARP; }

/** Scale notes, the seven chords of the key, and a few progressions that work in it. */
export function keyInfo(keyStr) {
  const k = parseKey(keyStr);
  if (!k) return null;
  const names = spell(k.tonic, k.mode);
  const steps = k.mode === 'minor' ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  const quality = k.mode === 'minor' ? ['m', '°', '', 'm', 'm', '', ''] : ['', 'm', 'm', '', '', 'm', '°'];
  const roman = k.mode === 'minor' ? ['i', 'ii°', 'III', 'iv', 'v', 'VI', 'VII'] : ['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°'];
  const scale = steps.map((s) => names[(k.tonic + s) % 12]);
  const chords = scale.map((n, i) => ({ name: n + quality[i], roman: roman[i] }));
  const sets = k.mode === 'minor'
    ? [[0, 5, 2, 6], [0, 3, 4, 0], [0, 6, 5, 6], [0, 3, 6, 2], [0, 5, 6, 0]]
    : [[0, 4, 5, 3], [0, 3, 4, 0], [1, 4, 0, 0], [5, 3, 0, 4], [0, 5, 3, 4], [0, 2, 3, 4]];
  const progressions = sets.map((p) => ({ roman: p.map((i) => roman[i]).join(' – '), chords: p.map((i) => chords[i].name).join('  ') }));
  const rel = k.mode === 'minor' ? keyName((k.tonic + 3) % 12, 'major') : keyName((k.tonic + 9) % 12, 'minor');
  return { ...k, scale, chords, progressions, relative: rel };
}

const CHORD_RE = /^([A-G])([#♯b♭]?)((?:maj|min|dim|aug|sus|add|m|M|\+|°|ø)?[0-9]*(?:(?:sus|add|maj|b|#|♭|♯|\+|-)[0-9]*)*)(?:\/([A-G])([#♯b♭]?))?$/;
const FILLER_RE = /^(\||\|\||%|-|–|x\d+|\(?N\.?C\.?\)?|[:.]+)$/i;

function shiftNote(letter, acc, semis, useFlat) {
  let t = LETTER[letter] + (acc === '#' || acc === '♯' ? 1 : acc === 'b' || acc === '♭' ? -1 : 0);
  t = ((t + semis) % 12 + 12) % 12;
  return (useFlat ? FLAT : SHARP)[t];
}
function shiftChord(tok, semis, useFlat) {
  const m = CHORD_RE.exec(tok);
  if (!m) return tok;
  return shiftNote(m[1], m[2], semis, useFlat) + (m[3] || '') + (m[4] ? '/' + shiftNote(m[4], m[5], semis, useFlat) : '');
}

/** Transposes a chord chart. Chords are recognised in [brackets] and on lines made only of chords. */
export function transposeChart(text, semis, newKey) {
  if (!text || !semis) return text;
  const k = parseKey(newKey);
  const useFlat = k ? spell(k.tonic, k.mode) === FLAT : semis < 0;
  return text.split('\n').map((line) => {
    const toks = line.trim().split(/\s+/).filter(Boolean);
    const chordLine = toks.length > 0 && toks.every((t) => CHORD_RE.test(t) || FILLER_RE.test(t)) && toks.some((t) => CHORD_RE.test(t));
    if (chordLine) return line.replace(/\S+/g, (t) => (CHORD_RE.test(t) ? shiftChord(t, semis, useFlat) : t));
    return line.replace(/\[([^\]\s]+)\]/g, (all, c) => (CHORD_RE.test(c) ? '[' + shiftChord(c, semis, useFlat) + ']' : all));
  }).join('\n');
}

export function transposeKey(keyStr, semis) {
  const k = parseKey(keyStr);
  return k ? keyName(((k.tonic + semis) % 12 + 12) % 12, k.mode) : keyStr;
}

// ---------- guitar and bass tunings (MIDI note numbers, lowest string first) ----------
export const TUNINGS = {
  guitar: [['Standard', [40, 45, 50, 55, 59, 64]], ['Drop D', [38, 45, 50, 55, 59, 64]], ['Half step down', [39, 44, 49, 54, 58, 63]], ['DADGAD', [38, 45, 50, 55, 57, 62]], ['Open G', [38, 43, 50, 55, 59, 62]]],
  bass: [['4-string standard', [28, 33, 38, 43]], ['5-string (low B)', [23, 28, 33, 38, 43]], ['Drop D', [26, 33, 38, 43]], ['Half step down', [27, 32, 37, 42]]],
};
export const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
export const midiName = (m, flat) => (flat ? FLAT : SHARP)[((m % 12) + 12) % 12];

/** Which string is being played, and how far off it is. Forgives hearing a string an octave out. */
export function nearestString(freq, strings) {
  let best = null;
  strings.forEach((m, index) => {
    for (const oct of [0, -1, 1]) {
      const cents = 1200 * Math.log2(freq * Math.pow(2, oct) / midiHz(m));
      const cost = Math.abs(cents) + (oct ? 90 : 0);
      if (!best || cost < best.cost) best = { index, midi: m, cents: Math.round(cents), cost };
    }
  });
  return best;
}

// ---------- lining up recordings of the same performance from different phones ----------
const ENV_RATE = 200; // envelope frames per second

/** Attack envelope (200 values a second) of mono PCM. Phones in different spots agree on attacks, not on tone. */
export function attackEnvelope(pcm, sr) {
  const hop = sr / ENV_RATE, n = Math.floor(pcm.length / hop), out = new Float32Array(n);
  let prev = 0, last = 0;
  for (let f = 0; f < n; f++) {
    const a = Math.floor(f * hop), b = Math.floor((f + 1) * hop);
    let e = 0;
    for (let i = a; i < b; i++) { const d = pcm[i] - last; last = pcm[i]; e += d * d; } // the difference favours highs, where attacks live
    const l = Math.log(1e-7 + e / (b - a));
    out[f] = f ? Math.max(0, l - prev) : 0;
    prev = prev * 0.6 + l * 0.4;
  }
  return out;
}

function bestLag(ref, x, x0, len, expected, range) {
  const lo = Math.round((expected - range) * ENV_RATE), hi = Math.round((expected + range) * ENV_RATE), scores = new Float32Array(hi - lo + 1);
  const mid = expected * ENV_RATE, half = range * ENV_RATE;
  let best = -1, bestRaw = -1, at = lo;
  for (let L = lo; L <= hi; L++) {
    const a = Math.max(x0, -L), b = Math.min(x0 + len, x.length, ref.length - L), n = b - a;
    if (n < ENV_RATE * 3) continue;
    let sr = 0, sx = 0, rr = 0, xx = 0, rx = 0;
    for (let t = a; t < b; t++) { const r = ref[t + L], v = x[t]; sr += r; sx += v; rr += r * r; xx += v * v; rx += r * v; }
    const c = (rx - sr * sx / n) / Math.sqrt(Math.max(1e-9, (rr - sr * sr / n) * (xx - sx * sx / n)));
    scores[L - lo] = c;
    // Repetitive music matches a beat or a bar away almost as well, so lean towards what the clocks say.
    const w = c > 0 ? c * (1 - 0.12 * Math.abs(L - mid) / half) : c;
    if (w > best) { best = w; bestRaw = c; at = L; }
  }
  const i = at - lo, y0 = scores[i - 1] || 0, y1 = scores[i], y2 = scores[i + 1] || 0, den = y0 - 2 * y1 + y2;
  return { lag: (at + (den ? 0.5 * (y0 - y2) / den : 0)) / ENV_RATE, score: bestRaw };
}

/**
 * How far after `ref` recording `x` started, in seconds, starting from the phones' own clocks (`expected`).
 * Also returns the playback rate that cancels clock drift between the two phones on long takes.
 */
export function alignEnvelopes(ref, x, expected = 0, range = 2) {
  const minute = 60 * ENV_RATE, whole = bestLag(ref, x, 0, Math.min(x.length, 90 * ENV_RATE), expected, range);
  if (whole.score < 0.12) return { offset: expected, rate: 1, score: whole.score, sure: false };
  let rate = 1, offset = whole.lag;
  if (x.length > 3 * minute) {
    const a = bestLag(ref, x, 0, minute, whole.lag, 0.15), z0 = x.length - minute, z = bestLag(ref, x, z0, minute, whole.lag, 0.4);
    const slope = (z.lag - a.lag) / (z0 / ENV_RATE);
    if (a.score > 0.12 && z.score > 0.12 && Math.abs(slope) < 0.0005) { rate = 1 / (1 + slope); offset = a.lag - slope * 30; }
  }
  return { offset, rate, score: whole.score, sure: true };
}

const isChord = (t) => CHORD_RE.test(t);
/** The chart's first chord, as a stand-in when the song has no key set. */
export function guessKey(text) {
  for (const t of (text || '').split(/[\s[\]]+/)) if (isChord(t)) return t.split('/')[0];
  return '';
}

/**
 * Reads a chord chart for display. Each line becomes one of:
 * {type:'section'|'text'|'chords', text}, {type:'blank'}, or {type:'pair', words:[[{chord,text}…]…]} with
 * each chord tied to the letters it sits over, so lines can wrap on a phone without losing their place.
 */
export function parseChart(text) {
  const lines = (text || '').replace(/\t/g, '    ').split('\n'), out = [];
  const chordLine = (l) => { const t = l.trim().split(/\s+/).filter(Boolean); return t.length > 0 && t.every((x) => isChord(x) || FILLER_RE.test(x)) && t.some(isChord); };
  const section = (l) => { const m = /^\s*\[([^\]]+)\]\s*$/.exec(l); return m && !isChord(m[1].trim()) ? m[1].trim() : null; };
  const pair = (lyric, chords) => { // chords: [{at, name}]
    const end = Math.max(lyric.length, ...chords.map((c) => c.at + 1)); lyric = lyric.padEnd(end);
    const words = [], re = /\S+\s*|^\s+/g; let m;
    const spans = []; while ((m = re.exec(lyric))) spans.push([m.index, m.index + m[0].length]);
    // stretches of spaces that hold chords of their own (intros, held chords) become words too
    if (!spans.length) spans.push([0, end]);
    for (const [s, e] of spans) {
      const cuts = [s, ...chords.map((c) => c.at).filter((p) => p > s && p < e)];
      words.push(cuts.map((p, i) => ({ chord: chords.find((c) => c.at === p)?.name || '', text: lyric.slice(p, cuts[i + 1] ?? e) })));
    }
    return { type: 'pair', words };
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], sec = section(l);
    if (!l.trim()) out.push({ type: 'blank' });
    else if (sec) out.push({ type: 'section', text: sec });
    else if (chordLine(l)) {
      const next = lines[i + 1];
      if (next && next.trim() && !chordLine(next) && !section(next) && !/\[[^\]\s]+\]/.test(next)) {
        out.push(pair(next, [...l.matchAll(/\S+/g)].map((m) => ({ at: m.index, name: m[0] })))); i++;
      } else out.push({ type: 'chords', text: l.trimEnd() });
    } else {
      const chords = []; let plain = '', last = 0;
      for (const m of l.matchAll(/\[([^\]\s]+)\]/g)) if (isChord(m[1])) { plain += l.slice(last, m.index); chords.push({ at: plain.length, name: m[1] }); last = m.index + m[0].length; }
      plain += l.slice(last);
      out.push(chords.length ? pair(plain, chords) : { type: 'text', text: l });
    }
  }
  return out;
}
