# Bandroom

Live at https://recordmy.band

A phone-first web app for band practice, by Tiny Mana Studios.

- **Takes**: record (manually or hands-free), upload, share, loop, slow down, and leave notes at the exact second
- **Band sessions**: everyone's phone records at once, then line up and mix a stem per phone
- **Songs**: chord charts with transpose, key, tempo, status, setlists
- **Ideas**: notes, lyrics, riff memos, AI suggestions
- **Schedule**: propose times, vote in / maybe / out, lock one in, add to a calendar
- **Tools**: guitar and bass tuner, metronome, tempo and key finder, chords in a key

## How it's built

Plain HTML, CSS and JavaScript modules with no build step. GitHub Pages serves the repo root.

| Where | What |
| --- | --- |
| `js/dsp.js` | Tempo, key, waveform, pitch and music theory. No dependencies |
| `js/audio.js` | Microphone, recording, hands-free detection, metronome, tuner |
| `js/api.js` | Backend calls and uploads |
| `js/*.js` | One file per screen |
| `supabase/` | Database migrations and edge functions (project `tiny-mana-jams`) |

There are no accounts. A band is reached with the secret token in its invite link, so treat that link like a password.

## Turning on AI ideas

Add an `ANTHROPIC_API_KEY` secret to the Supabase project's edge functions. Each band gets 40 requests a day.
`BANDROOM_AI_MODEL` optionally picks the model.

## Turning on song splitting

Add an `ELEVENLABS_API_KEY` secret to the edge functions. Splits spend that account's credits, capped at 5 per band
per 30 days and 20 a day in total (`bandroom_split_claim`).
