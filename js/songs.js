// Songs (status, key, tempo, chord chart, notes) and setlists.
import { S, h, icon, sheet, toast, fail, confirmSheet, field, select, seg, href, go, reload, save, remove, songById,
  fmtBpm, STATUS, local, liveView, mark, topBar, put, swap } from './core.js';
import { ALL_KEYS, transposeChart, transposeKey, parseChart, guessKey } from './dsp.js';
import { Metronome } from './audio.js';
import { takeRow, openRecorder } from './takes.js';
import { openAI, ideaCard } from './ideas.js';

const ORDER = ['learning', 'tight', 'gig', 'idea'];
const GROUP = { learning: 'Learning', tight: 'Tight', gig: 'Gig-ready', idea: 'Ideas to try' };

export function songsView(root) {
  return liveView(root, () => body(root));
}
function body(root) {
  const tab = local('songsTab') || 'songs';
  put(root, topBar('Songs', null), seg([['songs', 'Songs'], ['setlists', 'Setlists']], tab, (v) => { local('songsTab', v); swap(root); body(root); }));
  if (tab === 'songs') {
    put(root, h('div', { style: 'margin-top:14px' }, h('button', { class: 'btn block', onclick: newSong }, icon('plus'), 'Add a song')));
    const songs = S.data.songs;
    if (!songs.length) { put(root, h('div', { class: 'empty' }, mark(), h('strong', {}, 'No songs yet'), 'Add the songs you play. Each one gets a chord chart, a key and tempo, and its own pile of takes.')); return; }
    for (const st of ORDER) {
      const group = songs.filter((s) => s.status === st);
      if (!group.length) continue;
      put(root, h('h2', { class: 'sec' }, GROUP[st]), h('div', { class: 'list' }, group.map((s) => {
        const takes = S.data.takes.filter((t) => t.song_id === s.id && t.kind === 'take').length;
        return h('a', { class: 'item', href: href('song/' + s.id) }, h('div', { class: 't' }, s.title),
          h('div', { class: 'meta' }, s.key ? h('b', {}, s.key) : null, s.bpm ? h('span', {}, h('b', {}, fmtBpm(s.bpm)), ' bpm') : null, takes ? h('span', {}, takes + (takes === 1 ? ' take' : ' takes')) : null));
      })));
    }
  } else {
    put(root, h('div', { style: 'margin-top:14px' }, h('button', { class: 'btn block', onclick: newSetlist }, icon('plus'), 'Start a setlist')));
    if (!S.data.setlists.length) { put(root, h('div', { class: 'empty' }, mark(), h('strong', {}, 'No setlists yet'), 'Line up songs for a gig or for Thursday’s practice.')); return; }
    put(root, h('div', { class: 'list' }, S.data.setlists.map((l) => h('a', { class: 'item', href: href('setlist/' + l.id) }, h('div', { class: 't' }, l.name),
      h('div', { class: 'meta' }, h('span', {}, l.song_ids.length + (l.song_ids.length === 1 ? ' song' : ' songs')))))));
  }
}

function nameSheet(title, label, button, onSave) {
  sheet(title, (close) => {
    const input = h('input', { type: 'text', maxlength: 120, placeholder: label });
    const submit = async (e) => { e.preventDefault(); const v = input.value.trim(); if (!v) { toast('Give it a name first'); return input.focus(); } try { await onSave(v); close(); } catch (err) { fail(err); } };
    setTimeout(() => input.focus(), 50);
    return h('form', { class: 'stack', onsubmit: submit }, input, h('button', { class: 'btn primary block' }, button));
  });
}
const newSong = () => nameSheet('Add a song', 'Song title', 'Add song', async (title) => { const s = await save('song', { title, status: 'learning' }); await reload(); go('song/' + s.id); });
const newSetlist = () => nameSheet('Start a setlist', 'Friday at the Tin Roof', 'Start setlist', async (name) => { const l = await save('setlist', { name, song_ids: [] }); await reload(); go('setlist/' + l.id); });

/** Saves a little after the last keystroke and shows when it has. */
function autosaver(kind, id, statusEl) {
  let timer, pending = {};
  const flush = async () => {
    clearTimeout(timer);
    if (!Object.keys(pending).length) return;
    const data = pending; pending = {};
    try { await save(kind, { id, ...data }); statusEl.textContent = 'Saved'; reload().catch(() => {}); }
    catch (e) { pending = { ...data, ...pending }; statusEl.textContent = 'Not saved yet'; fail(e); }
  };
  const set = (patch, now) => { Object.assign(pending, patch); statusEl.textContent = 'Saving…'; clearTimeout(timer); timer = setTimeout(flush, now ? 0 : 1200); };
  return { set, flush };
}

export function songView(root, id) {
  const song = songById(id);
  if (!song) { put(root, topBar('Song', 'songs'), h('div', { class: 'empty' }, h('strong', {}, 'This song is gone'), 'A bandmate may have deleted it.')); return () => {}; }
  const status = h('span', { class: 'muted small' }, song.updated_by ? `Last edit: ${song.updated_by}` : '');
  const auto = autosaver('song', id, status);
  const metro = new Metronome();
  const chart = h('textarea', { class: 'chart', spellcheck: 'false', placeholder: '[Verse]\nAm      F       C       G\nWords go under the chords…', oninput: (e) => { base = null; auto.set({ chart: e.target.value }); } });
  chart.value = song.chart || '';
  let base = null; // the chart as last typed, and how far it has been moved since
  const keySel = select([['', 'Key?'], ...ALL_KEYS], song.key, (v) => auto.set({ key: v }, true));
  const bpmIn = h('input', { type: 'number', inputmode: 'decimal', min: 20, max: 400, step: 0.5, value: song.bpm ?? '', placeholder: 'bpm', oninput: (e) => { auto.set({ bpm: e.target.value }); metro.bpm = Number(e.target.value) || metro.bpm; } });
  const click = h('button', { class: 'btn', type: 'button', 'aria-pressed': 'false', onclick: () => {
    const v = Number(bpmIn.value);
    if (!v) return toast('Set a tempo first');
    if (metro.on) metro.stop(); else { metro.bpm = v; metro.start(); }
    click.setAttribute('aria-pressed', String(metro.on)); click.textContent = metro.on ? 'Stop click' : 'Click';
  } }, 'Click');
  const shift = (n) => {
    const patch = {};
    if (!base) base = { text: chart.value, key: keySel.value, by: 0 };
    base.by = (base.by + n) % 12;
    if (base.key) { keySel.value = base.by ? transposeKey(base.key, base.by) : base.key; patch.key = keySel.value; }
    chart.value = patch.chart = transposeChart(base.text, base.by, keySel.value || transposeChart(guessKey(base.text), base.by, transposeKey(guessKey(base.text), base.by)));
    auto.set(patch, true); drawChart();
  };
  // The chart opens for reading: big, wrapping to the screen, no keyboard. Editing is a tap away.
  let editing = !chart.value.trim(), size = Number(local('chart.size')) || 19;
  const chartBox = h('div', { style: 'margin-top:8px' });
  const editBtn = h('button', { class: 'btn sm', onclick: () => { editing = !editing; drawChart(); if (editing) chart.focus(); } });
  const resize = (d) => { size = Math.max(14, Math.min(34, size + d)); local('chart.size', size); drawChart(); };
  function drawChart() {
    editBtn.textContent = editing ? 'Done' : 'Edit'; 
    if (editing) { swap(chartBox, chart, h('p', { class: 'muted small', style: 'margin-top:6px' }, 'Put chords on their own line or in [brackets] and the transpose buttons will move them.')); return; }
    swap(chartBox, h('div', { class: 'chart-read', style: `font-size:${size}px` }, parseChart(chart.value).map((l) =>
      l.type === 'blank' ? h('div', { class: 'gap' }) : l.type === 'section' ? h('div', { class: 'sect' }, l.text)
        : l.type === 'chords' ? h('div', { class: 'ch' }, l.text) : l.type === 'text' ? h('div', {}, l.text)
          : h('div', { class: 'ly' }, l.words.map((w) => h('span', { class: 'w' }, w.map((g) => h('span', { class: 'g' }, h('b', {}, g.chord || '\u200b'), h('span', {}, g.text || '\u200b')))))))),
      h('div', { class: 'row', style: 'margin-top:8px;justify-content:flex-end' }, h('button', { class: 'btn sm', 'aria-label': 'Smaller chart text', onclick: () => resize(-2) }, 'A−'), h('button', { class: 'btn sm', 'aria-label': 'Bigger chart text', onclick: () => resize(2) }, 'A+')));
  }
  // A YouTube link in the notes plays right here, in YouTube's own player.
  const video = h('div', {}); let shown = '';
  const showVideo = (text) => {
    const vid = /(?:youtube\.com\/(?:watch\?(?:\S*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/.exec(text || '')?.[1] || '';
    if (vid === shown) return; shown = vid;
    swap(video, vid ? h('iframe', { class: 'ytube', src: `https://www.youtube.com/embed/${vid}?playsinline=1&rel=0`, title: 'YouTube video for this song', allow: 'encrypted-media; picture-in-picture; fullscreen', referrerpolicy: 'strict-origin-when-cross-origin', allowfullscreen: true }) : null);
  };
  const notes = h('textarea', { placeholder: 'Who starts, where it drags, what to fix. Paste a YouTube link to play along.', oninput: (e) => { auto.set({ notes: e.target.value }); showVideo(e.target.value); } });
  notes.value = song.notes || ''; showVideo(song.notes);
  const takes = S.data.takes.filter((t) => t.song_id === id && t.kind === 'take');
  const ideas = S.data.ideas.filter((i) => i.song_id === id);

  put(root, 
    topBar('', 'songs', status),
    h('input', { class: 'title-input', type: 'text', value: song.title, maxlength: 120, 'aria-label': 'Song title', oninput: (e) => e.target.value.trim() && auto.set({ title: e.target.value }) }),
    h('div', { class: 'stack', style: 'margin-top:8px' },
      seg(Object.entries(STATUS), song.status, (v) => auto.set({ status: v }, true)),
      h('div', { class: 'row' }, h('div', { class: 'grow' }, keySel), h('div', { style: 'width:104px' }, bpmIn), click)),
    h('div', { class: 'row between', style: 'margin-top:22px' }, h('h2', { class: 'sec', style: 'margin:0' }, 'Chord chart'),
      h('div', { class: 'row' }, editBtn, h('button', { class: 'btn sm', 'aria-label': 'Transpose down a half step', onclick: () => shift(-1) }, '♭ down'), h('button', { class: 'btn sm', 'aria-label': 'Transpose up a half step', onclick: () => shift(1) }, '♯ up'))),
    chartBox,
    h('h2', { class: 'sec' }, 'Notes'),
    notes, video,
    h('h2', { class: 'sec' }, 'Takes of this song'),
    takes.length ? h('div', { class: 'list' }, takes.map(takeRow)) : h('p', { class: 'muted' }, 'None yet.'),
    h('div', { class: 'row wrap', style: 'margin-top:12px' },
      h('button', { class: 'btn', onclick: () => openRecorder({ songId: id }) }, icon('mic'), 'Record a take'),
      S.features.ai ? h('button', { class: 'btn', onclick: () => openAI({ mode: 'arrange', songId: id }) }, icon('spark'), 'Arrangement ideas') : null),
    ideas.length ? [h('h2', { class: 'sec' }, 'Ideas for this song'), ideas.map(ideaCard)] : null,
    h('div', { style: 'margin-top:36px' }, h('button', { class: 'btn danger', onclick: async () => {
      if (!(await confirmSheet(`Delete “${song.title}” for the whole band? Its takes are kept.`, 'Delete song'))) return;
      try { await remove('song', id); await reload(); toast('Song deleted'); go('songs'); } catch (e) { fail(e); }
    } }, 'Delete song')));
  drawChart();
  return () => { metro.stop(); auto.flush(); };
}

export function setlistView(root, id) {
  const list = S.data.setlists.find((l) => l.id === id);
  if (!list) { put(root, topBar('Setlist', 'songs'), h('div', { class: 'empty' }, h('strong', {}, 'This setlist is gone'))); return () => {}; }
  const status = h('span', { class: 'muted small' });
  const auto = autosaver('setlist', id, status);
  let ids = list.song_ids.filter((sid) => songById(sid));
  const box = h('div', { class: 'list' });
  const commit = () => { auto.set({ song_ids: ids }, true); draw(); };
  const move = (i, d) => { const j = i + d; if (j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; commit(); };
  function draw() {
    const rest = S.data.songs.filter((s) => !ids.includes(s.id));
    swap(box, 
      ...ids.map((sid, i) => { const s = songById(sid); return h('div', { class: 'item row' },
        h('b', { class: 'num muted', style: 'width:26px' }, i + 1),
        h('a', { class: 'grow', href: href('song/' + sid), style: 'text-decoration:none' }, h('div', { class: 't' }, s.title),
          h('div', { class: 'meta' }, s.key ? h('b', {}, s.key) : null, s.bpm ? h('span', {}, h('b', {}, fmtBpm(s.bpm)), ' bpm') : null, h('span', { class: 'chip ' + s.status }, STATUS[s.status]))),
        h('button', { class: 'icon-btn', 'aria-label': 'Move up', disabled: i === 0, onclick: () => move(i, -1) }, icon('up')),
        h('button', { class: 'icon-btn', 'aria-label': 'Move down', disabled: i === ids.length - 1, onclick: () => move(i, 1) }, icon('down')),
        h('button', { class: 'icon-btn', 'aria-label': 'Take off the setlist', onclick: () => { ids.splice(i, 1); commit(); } }, icon('close'))); }),
      !ids.length ? h('p', { class: 'muted', style: 'padding:14px 0' }, 'Empty so far. Add your opener.') : null,
      rest.length ? h('div', { style: 'margin-top:14px' }, select([['', 'Add a song…'], ...rest.map((s) => [s.id, s.title])], '', (v) => { if (v) { ids.push(v); commit(); } })) : h('p', { class: 'muted small', style: 'margin-top:12px' }, S.data.songs.length ? 'Every song is on the list.' : 'Add songs in the Songs tab first.'));
  }
  draw();
  const notes = h('textarea', { placeholder: 'Load-in time, who counts in, tunings…', oninput: (e) => auto.set({ notes: e.target.value }) }); notes.value = list.notes || '';
  put(root, topBar('', 'songs', status),
    h('input', { class: 'title-input', type: 'text', value: list.name, maxlength: 120, 'aria-label': 'Setlist name', oninput: (e) => e.target.value.trim() && auto.set({ name: e.target.value }) }),
    box, h('h2', { class: 'sec' }, 'Notes'), notes,
    h('div', { style: 'margin-top:36px' }, h('button', { class: 'btn danger', onclick: async () => {
      if (!(await confirmSheet(`Delete the setlist “${list.name}”?`, 'Delete setlist'))) return;
      try { await remove('setlist', id); await reload(); go('songs'); } catch (e) { fail(e); }
    } }, 'Delete setlist')));
  return () => auto.flush();
}
