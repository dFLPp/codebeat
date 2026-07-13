# CodeBeat

A browser rhythm-typing game where the music generates the beatmap and a code
snippet becomes the key sequence. You type the song's rhythm using the code as
input, playing inside a VSCode-look Monaco editor. The design contract: the
music decides _when_, the code decides _what_.

![CodeBeat gameplay](docs/demo.gif)

Everything runs client-side — no backend, no accounts, no network calls during
play.

## Features

### Play

- **Flow mode (the default).** Your filtered problems become a set list: each
  one is a phase, paired with its best-fitting music, and finishing it earns a
  grade stamp before the next starts behind it. The run *ends* when the list
  does, and Results scores every phase. **Endless** is one toggle away and is
  the opposite bargain: one unbroken session, problems arriving in a shuffled
  stream that repeats, a new track each time the last runs out, and it stops
  only when you quit.
- **The coverage contract.** A phase ends when the LAST character is typed —
  never when the music happens to stop. The music never loops: each problem
  is paired only with music whose chart covers every key, and music longer
  than the code fades under the finish. If a track is too short for every
  problem at a difficulty, the game says so instead of forcing the pairing.
- **The timing ball.** A single ball rides the beatmap across your code —
  sing-along style — striking each character's top exactly on its note. Its
  dotted trajectory and per-note landing dots are the lookahead; the final
  350 ms of every hop is an identical accelerating dive, so each strike
  carries the same kinematic "press NOW" signature. Colors carry the note
  type (blue tap, gold downbeat, purple Shift-chord; ␣ ⇥ ↵ mark invisible
  keys), and grades — PERFECT…MISS, plus TOO EARLY — pop inside the beat
  circle, a metronome guide pulsing with the track's grid.
- **Charts that follow the pulse.** Generated beatmaps are phase-locked to
  the beat a human taps (kick-anchored, per-band onset analysis): easy is
  every 2nd beat, normal the full pulse, hard adds bar-end fills into rises
  and sustains into breakdowns — validated against hand-tapped reference
  charts.
- **Practice mode.** A synthesized metronome + one key per line (cycling the
  home row): learn the ball, feel the judgment windows, sanity-check your
  calibration.
- **Readable at any length.** Short problems auto-fit whole at a large font;
  long ones render big and page-turn as you advance (one smooth hop when the
  active line crosses 70% of the view — never continuous scrolling).
- **Pause** with Esc or the HUD button (3-2-1 countdown on resume);
  auto-pauses when the tab hides.
- **Vibe combo.** Clean streaks light the screen edges — beat-locked neon in
  the note colors, orbiting light streaks at the track's tempo. Toggleable
  in Settings.

### Library

- **Your music, Spotify-style.** Add any audio file — analysis (onset
  detection, BPM, groove measurement, per-difficulty beatmaps) runs entirely in
  your browser and caches in IndexedDB. Cards carry generated artwork,
  duration/BPM/confidence badges, inline rename, and Play / Edit chart /
  Delete. **Your audio never leaves your device.**
- **A run is a pairing, from either end.** One track plus one problem — and you
  can arrive from whichever half you care about. Play a *track* and it offers the
  problems its chart can cover; play a *problem* and it offers the music long
  enough to cover it, best fit first, with a one-click "best fit — play now".
  Both pickers carry the difficulty, because the tier is what decides which chart
  exists and therefore what fits: change it and the list re-sorts in place.
- **Your problems.** Paste any code as a custom problem (validated for
  typeability); it joins the corpus in Learn and queues first in flow mode.
  The bundled 30-snippet corpus covers Python / JavaScript / Java / C++
  across topics and difficulty bands.
- **The Inspector.** Listen to any track while watching its chart against
  the beat grid and energy curve; drop calibration-compensated markers with
  M and copy their timecodes — the chart-feedback tool this game was tuned
  with.

### Everything else

- **Calibration.** Tap along to a metronome to measure your input latency;
  the offset applies to every judgment so hits align with what you hear.
- **Themes.** Dark+ (default), Light, Monokai — syntax, game colors, and
  chrome switch together, persisted.
- **Personal bests** per track/difficulty with a NEW BEST callout, and a
  shareable 1200×630 PNG result card.
- **Bundled library.** 33 instrumental tracks by Kevin MacLeod — electronic,
  chiptune, piano, rags and waltzes
  ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); see
  [CREDITS.md](CREDITS.md), and the in-app Credits screen). Quick Play picks one
  at random; all of them feed Learn's flow and endless soundtracks.

## Quickstart

Requires [pnpm](https://pnpm.io/).

```bash
pnpm install     # install dependencies
pnpm dev         # start the dev server
pnpm test        # unit + integration tests (Vitest)
pnpm test:e2e    # end-to-end tests (Playwright)
```

`pnpm typecheck` runs the TypeScript compiler with no emit, and `pnpm build`
produces the static `dist/` bundle.

> Note: `pnpm dev` (port 5173) and `pnpm preview` (port 4173) are different
> browser origins — each has its own IndexedDB/localStorage, so libraries,
> settings, and personal bests do not carry between them.

## Deploy your own

CodeBeat builds to a fully static, client-side site, so it runs anywhere static
hosting is available.

### GitHub Pages (built in)

Fork or push this repository, then **Settings → Pages → Build and deployment →
Source: GitHub Actions**. That is the whole setup. Every push to `main` runs
[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml), which builds the
site and publishes it.

The one thing a static host gets wrong by default is the **base path**: Pages
serves a project site from `/<repo>/`, not from `/`, so every asset URL needs
that prefix. The workflow derives it from the repository name and passes it in as
`VITE_BASE` — so a fork, a rename, or a move to a user site (`<you>.github.io`)
or a custom domain all work with no source change.

### Anywhere else

```bash
pnpm build                       # → dist/, served from /
VITE_BASE=/subpath/ pnpm build   # → dist/, served from /subpath/
```

Serve `dist/` as a static site. There is no router and no backend, but an SPA
fallback to `index.html` is still worth setting so a stray deep link boots the
app instead of the host's 404.

## Regenerating the demo GIF

`docs/demo.gif` is produced by a scripted Playwright run converted with ffmpeg
(requires `ffmpeg` on your PATH):

```bash
pnpm build
node scripts/demo-gif.mjs
```

## Tech

React 19, Monaco Editor, the Web Audio API for playback and analysis, IndexedDB
for caching and scores, built with Vite and TypeScript.

## Licence

Two licences, covering different things — **this matters if you fork it**:

| What | Licence |
|---|---|
| Source code (everything outside `public/tracks/`) | [MIT](LICENSE) |
| Bundled music (`public/tracks/*.mp3`) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) — **not** MIT |

All 33 bundled tracks are by **Kevin MacLeod** ([incompetech.com](https://incompetech.com/)),
licensed CC BY 4.0. Redistributing them — which is what a fork does — is exactly
what that licence permits, *provided the attribution travels with them*. It
already does: it ships inside the app (Home → **credits**), not only in this
repo, because a README does not travel with a deployed page. Keep the Credits
screen and you are compliant.

32 of the files are unmodified originals; **"EDM Detection Mode"** was trimmed to
105 seconds, faded and re-encoded, and CC BY requires that to be declared — it is,
in [CREDITS.md](CREDITS.md) and on the Credits screen.

Music **you** add is never uploaded, never redistributed, and is not part of this
repository — it is decoded in your browser and cached in your own IndexedDB.
