// Ideas: notes, lyrics, riff memos and AI suggestions the band decided to keep.
import * as api from './api.js';
import { S, h, icon, sheet, toast, fail, errText, confirmSheet, field, select, href, reload, save, remove, songById, songOptions,
  liveView, mark, topBar, ago, shareToBand, put, swap } from './core.js';
import { ALL_KEYS } from './dsp.js';
import { openRecorder } from './takes.js';

const KIND = { note: 'Note', lyric: 'Lyrics', riff: 'Riff', ai: 'AI idea' };

function riffPlayer(take) {
  const a = h('audio', { controls: true, preload: 'none', style: 'width:100%;margin-bottom:8px' });
  api.fileUrl(S.token, take.path).then((u) => { a.src = u; }).catch(() => {});
  return a;
}

export function ideaCard(i) {
  const take = i.take_id && S.data.takes.find((t) => t.id === i.take_id);
  const song = songById(i.song_id);
  return h('div', { class: 'card', id: 'idea-' + i.id },
    h('div', { class: 'row', style: 'margin-bottom:8px;gap:4px' },
      h('span', { class: 'chip ' + i.kind }, KIND[i.kind] || 'Note'),
      h('span', { class: 'grow muted small' }, `${i.author || 'Someone'} · ${ago(i.created_at)}`),
      h('button', { class: 'icon-btn', style: 'margin:-10px 0', 'aria-label': 'Send this idea to the band', onclick: () => shareToBand(i.title || KIND[i.kind] || 'New idea', 'ideas/' + i.id) }, icon('share')),
      h('button', { class: 'icon-btn', style: 'margin:-10px -8px -10px 0', 'aria-label': 'Edit this idea', onclick: () => ideaSheet(i.kind, i) }, icon('edit'))),
    i.title ? h('h3', {}, i.title) : null,
    take ? riffPlayer(take) : null,
    i.body ? h('div', { class: 'pre' }, i.body) : null,
    (song || take) ? h('div', { class: 'row wrap small', style: 'margin-top:10px' },
      song ? h('a', { href: href('song/' + song.id) }, 'For ' + song.title) : null,
      take ? h('a', { href: href('take/' + take.id) }, take.comments ? `${take.comments} notes on this riff` : 'Leave a note on this riff') : null) : null);
}

export function ideasView(root, id) {
  if (id) setTimeout(() => { const el = document.getElementById('idea-' + id); if (el) { el.scrollIntoView({ block: 'center' }); el.style.outline = '2px solid var(--pink)'; } }, 60);
  return liveView(root, () => {
    put(root, topBar('Ideas', null),
      h('div', { class: 'grid2' },
        h('button', { class: 'btn grow', onclick: () => ideaSheet('note') }, 'Note'),
        h('button', { class: 'btn grow', onclick: () => ideaSheet('lyric') }, 'Lyrics'),
        h('button', { class: 'btn grow', onclick: () => recordRiff() }, icon('mic'), 'Riff'),
        S.features.ai ? h('button', { class: 'btn primary grow', onclick: () => openAI({}) }, icon('spark'), 'Ask AI') : null));
    const ideas = S.data.ideas;
    if (!ideas.length) { put(root, h('div', { class: 'empty' }, mark(), h('strong', {}, 'Nothing here yet'), 'Hum a riff before you lose it, or drop in a lyric.')); return; }
    put(root, h('div', { style: 'margin-top:16px' }, ideas.map(ideaCard)));
  });
}

export function recordRiff(songId) {
  openRecorder({ kind: 'memo', songId });
}

export function ideaSheet(kind, existing, preset = {}) {
  const st = { title: existing?.title || preset.title || '', body: existing?.body || preset.body || '', song_id: existing?.song_id || preset.songId || '' };
  sheet(existing ? 'Edit ' + (KIND[kind] || 'idea').toLowerCase() : kind === 'lyric' ? 'New lyrics' : kind === 'ai' ? 'Keep this idea' : 'New note', (close) => {
    const body = h('textarea', { style: 'min-height:170px', placeholder: kind === 'lyric' ? 'First line…' : 'What’s the idea?', maxlength: 8000, oninput: (e) => { st.body = e.target.value; } });
    body.value = st.body;
    return h('div', { class: 'stack' },
      field('Title (optional)', h('input', { type: 'text', value: st.title, maxlength: 120, oninput: (e) => { st.title = e.target.value; } })),
      existing?.kind === 'riff' ? null : body,
      field('Goes with', select(songOptions('No song in particular'), st.song_id, (v) => { st.song_id = v; })),
      h('button', { class: 'btn primary block', onclick: async () => {
        if (!st.title.trim() && !st.body.trim()) return toast('Write something first');
        try { await save('idea', { ...(existing ? { id: existing.id } : { kind }), ...st }); await reload(); close(); toast('Saved'); } catch (e) { fail(e); }
      } }, existing ? 'Save changes' : 'Save'),
      existing ? h('button', { class: 'btn danger block', onclick: async () => {
        if (!(await confirmSheet('Delete this idea for the whole band?', 'Delete'))) return;
        try { await remove('idea', existing.id); await reload(); close(); } catch (e) { fail(e); }
      } }, 'Delete') : null);
  });
}

const MODES = [['progression', 'Chord progressions'], ['arrange', 'Arrange a song'], ['practice', 'Plan our next practice'], ['lyrics', 'Help with lyrics'], ['free', 'Ask anything']];

export function openAI(opts) {
  const st = { mode: opts.mode || 'progression', songId: opts.songId || '', key: '', minutes: '120', ask: '', lyrics: '' };
  sheet('Ask for ideas', (close) => {
    const form = h('div', { class: 'stack' }), out = h('div', { class: 'stack' });
    const text = (prop, placeholder, tall) => { const t = h('textarea', { placeholder, maxlength: 1500, style: tall ? 'min-height:150px' : 'min-height:84px', oninput: (e) => { st[prop] = e.target.value; } }); t.value = st[prop]; return t; };
    function draw() {
      const m = st.mode;
      swap(form, 
        field('What do you need?', select(MODES, m, (v) => { st.mode = v; draw(); })),
        m === 'progression' ? field('Key', select([['', 'Any key'], ...ALL_KEYS], st.key, (v) => { st.key = v; })) : null,
        m === 'progression' ? text('ask', 'The vibe: moody verse, big singalong chorus, surf, doom…') : null,
        m === 'arrange' ? field('Song', select(songOptions('Pick a song'), st.songId, (v) => { st.songId = v; })) : null,
        m === 'arrange' ? text('ask', 'Anything bugging you about it? (optional)') : null,
        m === 'practice' ? field('How long have you got?', select([['60', '1 hour'], ['90', '1½ hours'], ['120', '2 hours'], ['180', '3 hours']], st.minutes, (v) => { st.minutes = v; })) : null,
        m === 'practice' ? text('ask', 'Anything coming up? A gig, a new song… (optional)') : null,
        m === 'lyrics' ? text('lyrics', 'Paste what you have so far', true) : null,
        m === 'free' ? text('ask', 'How do we end this song? What’s a good cover for a three-piece?') : null,
        h('button', { class: 'btn primary block', onclick: run }, icon('spark'), 'Get ideas'));
    }
    async function run() {
      const m = st.mode, song = songById(st.songId);
      if (m === 'arrange' && !song) return toast('Pick a song first');
      if (m === 'lyrics' && !st.lyrics.trim()) return toast('Paste some lyrics first');
      if (m === 'free' && !st.ask.trim()) return toast('Ask a question first');
      let context = '', ask = st.ask.trim();
      if (m === 'progression') ask = [st.key && 'Key: ' + st.key, ask && 'Vibe: ' + ask].filter(Boolean).join('. ') || 'Surprise us.';
      if (m === 'arrange') context = [`Song: ${song.title}`, song.key && `Key: ${song.key}`, song.bpm && `Tempo: ${song.bpm} bpm`, `Status: ${song.status}`, song.chart && `Chart:\n${song.chart.slice(0, 3000)}`, song.notes && `Our notes:\n${song.notes.slice(0, 1200)}`].filter(Boolean).join('\n');
      if (m === 'practice') ask = `We have ${st.minutes} minutes. ${ask}`;
      if (m === 'lyrics') context = st.lyrics.slice(0, 5000);
      swap(out, h('p', { class: 'muted' }, 'Thinking…'));
      try {
        const res = await api.fn('spark', { token: S.token, mode: m, ask, context });
        const title = m === 'arrange' ? `Arrangement ideas: ${song.title}` : MODES.find((x) => x[0] === m)[1];
        swap(out, h('div', { class: 'card pre', style: 'background:#06051f' }, res.text),
          h('div', { class: 'row' },
            h('button', { class: 'btn grow', onclick: run }, 'Try again'),
            h('button', { class: 'btn primary grow', onclick: async () => { try { await save('idea', { kind: 'ai', title, body: res.text, song_id: m === 'arrange' ? song.id : '' }); await reload(); close(); toast('Kept in Ideas'); } catch (e) { fail(e); } } }, 'Keep in Ideas')));
        out.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch (e) {
        swap(out, h('p', { style: 'color:#ffb3c8' }, errText(e)),
          e.code === 'ai_not_set_up' ? h('p', { class: 'muted small' }, 'Whoever runs Bandroom needs to add an Anthropic API key to its backend. Everything else works without it.') : null);
      }
    }
    draw();
    return [form, h('div', { style: 'margin-top:14px' }, out)];
  });
}
