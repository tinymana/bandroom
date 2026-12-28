// Tools: metronome with tap tempo, tuner, a listener that finds tempo and key, and a key helper.
import { h, toast, select, seg, local, topBar, fmtBpm, put, swap } from './core.js';
import { Metronome, Tuner, Listener, micProblem, playTone, micSteps } from './audio.js';
import { ALL_KEYS, keyInfo, TUNINGS, midiHz, midiName, nearestString } from './dsp.js';

export function toolsView(root) {
  const metro = new Metronome(), noMic = micProblem();
  metro.bpm = Number(local('metro.bpm')) || 100; metro.beats = Number(local('metro.beats')) || 4;
  let tuner = null, listener = null;
  const tunerHelp = h('p', { class: 'small mic-help', role: 'alert', hidden: true }), finderHelp = h('p', { class: 'small mic-help', role: 'alert', hidden: true });
  const blocked = (el) => { el.textContent = 'Bandroom can’t hear you. ' + micSteps(); el.hidden = false; };

  // ----- metronome -----
  const bpmEl = h('div', { class: 'bignum', 'aria-live': 'off' }, metro.bpm);
  const dots = h('div', { class: 'beats' });
  const drawDots = (on = -1) => swap(dots, ...Array.from({ length: metro.beats }, (_, i) => h('i', { class: (i === on ? 'on ' : '') + (i === 0 ? 'first' : '') })));
  const slider = h('input', { type: 'range', min: 40, max: 220, step: 1, value: metro.bpm, 'aria-label': 'Tempo', oninput: (e) => setBpm(Number(e.target.value)) });
  const setBpm = (v) => { metro.bpm = Math.max(30, Math.min(260, Math.round(v))); bpmEl.textContent = metro.bpm; slider.value = metro.bpm; local('metro.bpm', metro.bpm); };
  const startBtn = h('button', { class: 'btn primary grow', onclick: () => { if (metro.on) metro.stop(); else metro.start(); startBtn.textContent = metro.on ? 'Stop' : 'Start'; if (!metro.on) drawDots(); } }, 'Start');
  metro.onBeat = (n) => drawDots(n);
  let taps = [];
  const tap = () => {
    const now = performance.now();
    taps = taps.filter((t) => now - t < 2500); taps.push(now);
    if (taps.length >= 2) { const gaps = taps.slice(1).map((t, i) => t - taps[i]); setBpm(60000 / (gaps.reduce((a, b) => a + b, 0) / gaps.length)); }
  };
  drawDots();

  // ----- tuner -----
  let inst = local('tuner.inst') || 'guitar', tuningIdx = 0, target = null, quietUntil = 0;
  const strings = () => (inst === 'any' ? [] : TUNINGS[inst][tuningIdx][1]);
  const flatNames = () => inst !== 'any' && TUNINGS[inst][tuningIdx][0] === 'Half step down';
  const note = h('div', { class: 'bignum' }, '–'), hint = h('div', { class: 'num', style: 'min-height:26px;font-size:18px' }), hz = h('div', { class: 'muted small', style: 'min-height:22px' }), needle = h('i');
  const tuningBox = h('div', { style: 'margin-top:10px' }), stringBox = h('div', { class: 'strings' });
  const resetTuner = () => { note.textContent = '–'; note.style.color = ''; hint.textContent = ''; hz.textContent = inst === 'any' ? 'Play one note' : 'Pluck a string'; needle.style.left = '50%'; needle.className = ''; };
  const drawStrings = (active = -1, good = false) => swap(stringBox, ...strings().map((m, i) => h('button', {
    class: i === active ? (good ? 'on good' : 'on') : '', 'aria-pressed': String(target === i), 'aria-label': `String ${strings().length - i}, ${midiName(m, flatNames())}. Hear it and tune to it`,
    onclick: () => { target = target === i ? null : i; if (target != null) { quietUntil = Date.now() + 1900; playTone(midiHz(m), 1.8); } drawStrings(); },
  }, h('b', {}, midiName(m, flatNames())), h('span', {}, strings().length - i))));
  const drawTuning = () => {
    swap(tuningBox, ...(inst === 'any' ? [] : [select(TUNINGS[inst].map((t, i) => [i, t[0]]), tuningIdx, (v) => { tuningIdx = Number(v); target = null; drawStrings(); resetTuner(); }, { 'aria-label': 'Tuning' })]));
    drawStrings(); resetTuner();
  };
  const onNote = (n) => {
    if (!n || Date.now() < quietUntil) return;
    let name = n.name, cents = n.cents, idx = -1;
    if (inst !== 'any') {
      const s = nearestString(n.freq, target != null ? [strings()[target]] : strings());
      idx = target ?? s.index; name = midiName(s.midi, flatNames()); cents = s.cents;
    }
    const good = Math.abs(cents) <= 5;
    note.textContent = name; note.style.color = good ? 'var(--good)' : '';
    hint.textContent = good ? 'In tune' : inst === 'any' ? `${Math.abs(cents)} cents ${cents > 0 ? 'sharp' : 'flat'}` : cents > 0 ? 'Too high, loosen it' : 'Too low, tighten it';
    hz.textContent = `${n.freq.toFixed(1)} Hz${inst === 'any' || good ? '' : ` · ${Math.abs(cents)} cents ${cents > 0 ? 'sharp' : 'flat'}`}`;
    needle.style.left = 50 + Math.max(-50, Math.min(50, cents)) + '%'; needle.className = good ? 'in' : '';
    if (idx >= 0) drawStrings(idx, good);
  };
  const stopTuner = () => { if (tuner) { tuner.stop(); tuner = null; } tunerBtn.textContent = 'Start tuner'; drawStrings(); resetTuner(); };
  const tunerBtn = h('button', { class: 'btn primary block', onclick: async () => {
    if (tuner) return stopTuner();
    stopListener();
    try { tuner = new Tuner(onNote, inst === 'bass'); await tuner.start(); tunerHelp.hidden = true; tunerBtn.textContent = 'Stop tuner'; }
    catch { tuner = null; blocked(tunerHelp); }
  } }, 'Start tuner');
  const instSeg = seg([['guitar', 'Guitar'], ['bass', 'Bass'], ['any', 'Any note']], inst, (v) => { inst = v; tuningIdx = 0; target = null; local('tuner.inst', v); if (tuner) tuner.bass = v === 'bass'; drawTuning(); });

  // ----- tempo & key finder -----
  const fBpm = h('b', {}, '–'), fKey = h('b', {}, '–'), fNote = h('p', { class: 'muted small', style: 'margin:8px 0 0' }, 'Play a song, or play along to one, for about 15 seconds.');
  const stopListener = () => { if (listener) { listener.stop(); listener = null; listenBtn.textContent = 'Listen'; } };
  const listenBtn = h('button', { class: 'btn block', disabled: !!noMic, onclick: async () => {
    if (listener) return stopListener();
    if (tuner) stopTuner();
    try {
      listener = new Listener(({ tempo, key, seconds }) => {
        fBpm.textContent = tempo && tempo.confidence > 0.2 ? fmtBpm(tempo.bpm) : '–';
        fKey.textContent = key && key.confidence > 0.1 ? key.key : '–';
        fNote.textContent = seconds < 8 ? 'Listening…' : key && key.confidence > 0.1 ? `Could also be ${key.relative} (same notes). Tap the metronome to try the tempo.` : 'Keep playing…';
        if (tempo && tempo.confidence > 0.2) useBtn.hidden = false, (useBtn._bpm = tempo.bpm);
      });
      await listener.start(); finderHelp.hidden = true; listenBtn.textContent = 'Stop listening';
    } catch { listener = null; blocked(finderHelp); }
  } }, 'Listen');
  const useBtn = h('button', { class: 'btn sm', hidden: true, onclick: () => { setBpm(useBtn._bpm); toast('Metronome set to ' + metro.bpm); } }, 'Use this tempo');

  // ----- key helper -----
  const keyBox = h('div', {});
  const drawKey = (k) => {
    local('tools.key', k);
    const info = keyInfo(k);
    swap(keyBox, 
      h('p', { style: 'margin:12px 0 8px' }, h('span', { class: 'muted' }, 'Notes: '), h('b', { class: 'num' }, info.scale.join('  '))),
      h('div', { class: 'chords' }, info.chords.map((c) => h('div', {}, h('b', {}, c.name), h('span', {}, c.roman)))),
      h('p', { class: 'muted small', style: 'margin:14px 0 2px' }, 'Progressions that work in this key'),
      info.progressions.map((p) => h('div', { class: 'prog' }, h('b', {}, p.chords), h('span', { class: 'muted small' }, p.roman))),
      h('p', { class: 'muted small', style: 'margin:10px 0 0' }, `Shares its notes with ${info.relative}.`));
  };
  const startKey = local('tools.key') || 'A minor';

  put(root, topBar('Tools', null),
    h('div', { class: 'card', id: 'tuner' }, h('h3', {}, 'Tuner'), instSeg, tuningBox,
      h('div', { style: 'text-align:center;margin-top:14px' }, note, hint, hz), h('div', { class: 'cents' }, needle), h('div', { class: 'row between muted small' }, h('span', {}, 'flat'), h('span', {}, 'sharp')),
      stringBox, noMic ? h('p', { class: 'small', style: 'color:var(--amber);margin:0' }, noMic + (inst === 'any' ? '' : ' You can still tap a string to hear its note and tune by ear.')) : tunerBtn, tunerHelp),
    h('div', { class: 'card', id: 'metronome' }, h('h3', {}, 'Metronome'),
      h('div', { style: 'text-align:center' }, bpmEl, h('div', { class: 'muted small' }, 'beats per minute'), dots),
      h('div', { class: 'row' }, h('button', { class: 'btn', 'aria-label': 'Slower', onclick: () => setBpm(metro.bpm - 1) }, '−'), h('div', { class: 'grow' }, slider), h('button', { class: 'btn', 'aria-label': 'Faster', onclick: () => setBpm(metro.bpm + 1) }, '+')),
      h('div', { class: 'row', style: 'margin-top:10px' }, startBtn, h('button', { class: 'btn grow', onclick: tap }, 'Tap tempo')),
      h('div', { style: 'margin-top:12px' }, seg([[2, '2/4'], [3, '3/4'], [4, '4/4'], [6, '6/8']], metro.beats, (v) => { metro.beats = v; local('metro.beats', v); drawDots(); }))),
    h('div', { class: 'card', id: 'finder' }, h('h3', {}, 'What tempo and key is this?'),
      h('div', { class: 'stats', style: 'margin-top:0' }, h('div', {}, h('span', {}, 'Tempo'), fBpm), h('div', {}, h('span', {}, 'Key'), fKey)),
      h('div', { class: 'row' }, h('div', { class: 'grow' }, listenBtn), useBtn), noMic ? h('p', { class: 'small', style: 'color:var(--amber);margin:8px 0 0' }, noMic) : fNote, finderHelp),
    h('div', { class: 'card' }, h('h3', {}, 'Chords in a key'), select(ALL_KEYS, startKey, drawKey, { 'aria-label': 'Key' }), keyBox));
  drawKey(startKey); drawTuning();
  return () => { metro.stop(); tuner?.stop(); listener?.stop(); };
}
