# CodeBeat (working title) — Implementation Plan

A browser rhythm-typing game: the music generates an osu!mania-style beatmap; a code snippet is a character queue consumed one char per note. The player types the song's rhythm using the code as the key sequence, inside a VSCode-look editor.

**Deployment target:** fully static SPA (GitHub Pages / Vercel). No backend, no accounts, no leaderboard. All persistence local.

---

## 1. Core design contract (do not violate)

Two independent streams, merged only at note time:

- **Stream A — timing.** Beatmap is generated 100% from the audio (beats, onsets, subdivisions, rests), like a human osu! mapper would chart it. Density is controlled by difficulty preset, never by the code.
- **Stream B — content.** The snippet is an ordered character queue with zero timing information.
- **Merge rule.** When note *n* reaches the hit bar, the required key is the character at the front of the queue. Hit → char is written in the editor, queue advances. The music decides *when*; the code decides *what*.

Note primitives:

| Primitive | Music trigger | Player action |
|---|---|---|
| Tap | normal onset/beat | press the char |
| Hold | sustained note in audio | keydown char at note start, keyup scored at note end (char written on press) |
| Shift-chord | inherent to char (`{`, `(`, `:`, capitals…) | physical two-key press; visually marked in the lane |
| Accent | downbeat | any char, but space/Enter naturally shine here; stronger visual/audio feedback |

Miss policy (Sync mode, v1's only mode): a missed or wrong-keyed note **consumes the char anyway**, renders it red in the editor, breaks combo. The block always completes in sync with the music, "with errors" — matching the original game fantasy. Wrong key inside a note window = MISS. Keys pressed with no active note window = ignored (small "ghost tap" penalty optional, off by default).

Whitespace rules: leading indentation collapses to a single Tab note per indent level (ghost `⇥` indicator). Interior single spaces and Enters are real notes (spacebar = percussion). Never require typing runs of alignment spaces.

---

## 2. Stack

- **Vite + TypeScript + React.** React only for chrome (menus, settings, results). The game loop, clock, input, and lane rendering live in plain TS modules — no React in the hot path.
- **monaco-editor** (npm, MIT) in `readOnly` mode as the code renderer. Never as input.
- **Web Audio API** for playback and offline analysis. No audio libraries in v1; hand-rolled spectral flux + autocorrelation (see §4). Escape hatch if quality disappoints: Essentia.js (WASM).
- **Canvas 2D** only as a transparent overlay on top of the editor for 60fps approach/hit animations (DOM/SVG can't animate dozens of concurrent indicators smoothly). The editor itself is the playfield — see §3.5.
- **IndexedDB** (via `idb`) for audio blobs, cached beatmaps, scores. `localStorage` for settings + calibration offset.
- Deploy: Vercel static. CI: GitHub Actions (typecheck, unit tests, build).

---

## 3. Module architecture

```
src/
  core/
    clock.ts        // game time = AudioContext-based, single source of truth
    input.ts        // window keydown/keyup capture, normalization, event bus
    types.ts        // Note, Beatmap, Judgment, Snippet, Score
  analysis/
    decode.ts       // File -> AudioBuffer (OfflineAudioContext)
    onsets.ts       // spectral flux onset envelope + peak picking
    tempo.ts        // BPM + beat phase via autocorrelation of onset envelope
    generate.ts     // (onsets, grid, difficulty) -> Beatmap
  game/
    queue.ts        // snippet -> char queue (indent collapsing, metadata per char)
    scheduler.ts    // beatmap playback, active-window tracking, hold state machine
    judge.ts        // timing windows, hit/miss resolution
    scoring.ts      // combo, multiplier, accuracy, grade
    session.ts      // orchestrates a run: song + snippet queue + infinite chaining
  ui/
    editor.ts       // Monaco wrapper: ghost text, reveal, error marks, cursor, typewriter scroll
    overlay.ts      // transparent canvas OVER the editor: approach indicators on chars, hit FX
    screens/        // React: Menu, Upload, Calibration, Settings, Results
  persistence/
    db.ts           // IndexedDB: audio (key = SHA-256 of file), beatmaps, scores
  data/
    snippets/       // corpus JSON (see §6)
    tracks/         // 1-3 bundled CC0/royalty-free EDM tracks + hand-made beatmaps
```

### 3.1 clock.ts — the most important 50 lines in the project

- All gameplay time is `audioCtx.currentTime - songStartTime + userOffsetMs/1000`. Never `Date.now()`, never `requestAnimationFrame` timestamps for judgment.
- Input events arrive on the `performance.now()` timeline (`event.timeStamp`). Maintain a mapping between the two clocks: sample `audioCtx.getOutputTimestamp()` (fallback: paired reads of `performance.now()` and `audioCtx.currentTime`) at song start and re-sync every ~5s; drift between the clocks is real.
- `userOffsetMs` comes from the calibration wizard and is persisted.

### 3.2 input.ts

- Listen on `window`, `keydown` + `keyup`. Ignore `event.repeat` (critical for holds).
- Match on `event.key` (the produced character), NOT `event.code`. This makes shift-chords work for free and — important — keeps the game playable on **ABNT2** (Brazilian) and other layouts where symbol positions differ from US ANSI. Keep the snippet corpus ASCII-only to dodge dead-key issues (`~`, `´` are dead keys on ABNT2 — see risk table §9).
- Emit `{ key, tPerf, isDown }` to the judge; no game logic here.

### 3.3 scheduler.ts + judge.ts

- Judgment windows (initial values, tune in playtests): PERFECT ±40ms, GREAT ±80ms, OK ±120ms, MISS beyond. Hold release window: ±120ms around note end; early release past 50% of hold duration = partial credit.
- Hold state machine: `idle → waitingPress → held → released(judged)`. Char is committed to the editor at press time regardless of release quality.
- Lookahead: the overlay animates approach indicators for notes up to ~2.5s ahead ("approach rate" setting changes how early indicators appear — visual only, never timing).

### 3.4 editor.ts (Monaco)

- One Monaco instance, `readOnly: true`, `domReadOnly: true`, VSCode Dark+ theme, minimap off, ligatures off (ligatures hide char boundaries — bad for the game).
- Full snippet rendered upfront as **ghost text** (low-opacity via decoration class). On hit: swap decoration on that char range to full-color (Monaco's own tokenization colors). On miss: red decoration + squiggly. Cursor = a decoration advanced per note, not Monaco's real cursor.
- Batch decoration updates per animation frame (one `deltaDecorations`/`createDecorationsCollection` call per frame, not per keystroke).

### 3.5 overlay.ts — THE EDITOR IS THE PLAYFIELD (core design constraint, immutable)

There is NO separate note highway, hit bar, or lane. All timing information is rendered on the characters themselves, inside the editor — the correct osu! analogy is **standard mode** (approach circle converges on a stationary hitcircle), not mania. The characters are the hitcircles; they never move. But the implement should be flexible enought so later changes for the UI dont require a lot of changes on the core logic.

> **Post-release UI revision (2026-07-11):** the converging-ring indicator described below was replaced by the **timing ball** system (see README + `src/ui/ball.ts`): one ball rides the beatmap timeline, striking each char's top exactly at its note time; a faint dotted trajectory + per-note landing dots provide the lookahead; grades render in a fixed HUD slot; play auto-fits the whole snippet (no scrolling, no typewriter lerp). The constraint above still holds — no separate lane; all cues on the characters — and the swap required no core-logic changes beyond one additive scheduler accessor (`hopAt`), proving the flexibility requirement. The bullet list below is retained as the historical Phase 1 design.

- **Approach indicator:** each upcoming ghost character gets a ring/rounded-box drawn around its glyph that shrinks + brightens as its note time approaches, snapping tight to the glyph ("locked") at the exact hit instant, then judged on the keypress. Indicators for the next ~2.5s of notes are visible simultaneously, so the player reads timing by watching a sequence of converging animations across the text — same skill as reading approach circles in osu! standard.
- **Note-type visuals, all on the char:** holds = indicator stays locked and a small drain meter empties over the hold duration (keyup judged at empty); shift-chords = distinct indicator color/double ring; downbeat accents = larger, brighter indicator + the active line pulses.
- **Rhythm ambience:** play cursor pulses on every beat; subtle background pulse on downbeats. These give the "feel the grid" signal between notes.
- **Hit FX at the char position:** burst on the glyph + floating judgment text (PERFECT/GREAT/OK/MISS). Optional quantized hit-tick sound, off by default (can fight the music).
- **Implementation:** a transparent `<canvas>` absolutely positioned over the Monaco DOM, pointer-events none, drawing at 60fps via rAF. Char → pixel mapping is trivial with a monospace font: `x = gutterWidth + column × charWidth`, `y = line × lineHeight − scrollTop`, using Monaco's measured font info and scroll state (`getScrolledVisiblePosition` as reference impl). Re-measure on resize/zoom. Canvas is the overlay's paintbrush only — it is not a separate playfield surface.
- **Scroll:** user scrolling disabled during play; editor auto-scrolls typewriter-style (smoothly keeps the active line vertically centered) so the "action zone" is stable and overlay math stays simple.

---

## 4. Audio analysis (Phase 3 — hand-made beatmaps come first)

All offline, client-side, on upload; result cached in IndexedDB keyed by file hash.

1. **Decode** file via `OfflineAudioContext` → mono PCM, downsample to ~22kHz.
2. **Onset envelope:** STFT (2048 window, 512 hop) → per-frame spectral flux (half-wave rectified magnitude increase) → light smoothing.
3. **Tempo + phase:** autocorrelation of the onset envelope over 60–200 BPM range → BPM; phase by maximizing envelope energy at grid points. v1 assumes **fixed tempo** (constrain to electronic/high-BPM music — stated product decision, same implicit constraint every rhythm game makes). Tempo drift/rubato is explicitly out of scope until v3.
4. **Peak picking:** local maxima above adaptive threshold → onset list; snap each onset to nearest grid subdivision (1/1, 1/2, 1/4 beat).
5. **Generator** (`generate.ts`): from (grid, snapped onsets, energy curve, difficulty preset) produce notes:
   - Density caps: Easy ≤ 2.5 notes/sec (mostly beats), Normal ≤ 3.5 (beats + some 8ths), Hard ≤ 6 (8ths, bursts ≤ 6 notes, holds).
   - Rests: low-energy stretches (breakdowns) get sparse or zero notes.
   - Holds: sustained-energy segments without strong internal onsets → hold notes (min length 1 beat).
   - Accent flag on downbeats.
   - Deterministic given (file hash, difficulty) → cacheable, replayable, shareable later.

**Quality gate:** validate the detector against the bundled tracks' hand-made beatmaps (grid alignment error < 30ms median) before trusting it on user uploads.

---

## 5. Calibration wizard (Phase 2, non-negotiable before public sharing)

osu!-style: metronome at 120 BPM (scheduled via `AudioContext`, sample-accurate), user taps any key 16 times, offset = median(tapTime − beatTime), discard first 4 taps and outliers. Store in `localStorage`. Surface a "feels off? recalibrate" link on the results screen. Keyboard+audio chain latency is 20–120ms across machines; without this the game is unplayable on half of them.

---

## 6. Snippet corpus

`data/snippets/*.json`:

```json
{
  "id": "cpp-linked-list-init",
  "lang": "cpp",
  "topics": ["linked-list", "data-structures"],
  "difficulty": 3,
  "title": "Singly linked list node + init",
  "code": "struct Node {\n    int data;\n    Node* next;\n};\n..."
}
```

- v1: ~30 snippets is enough (10 easy Python, 10 medium JS/Java, 10 hard C++). Grow to 150+ later. ASCII only. Prefer canonical algorithm implementations (the "memorize linked list init" use case).
- `queue.ts` preprocessing: collapse leading indentation to Tab tokens, tag each char with `{needsShift, isSpace, isEnter, isTab}`, normalize line endings.
- Difficulty score per snippet = f(symbol density, shift ratio, nesting depth) — used by song-select to suggest pairings.
- "Learning mode" = topic/lang filter over the corpus feeding the session's snippet queue. No LLM in v1 (a curated corpus is better for memorization anyway); an optional Vercel `/api` LLM generator is a v5 add-on, not architecture.

---

## 7. Screens / flow

1. **Menu** → Play (bundled tracks) / Upload track / Learn mode (filter) / Settings / Calibrate.
2. **Upload** → analyze (progress bar, ~1–3s) → difficulty select → play. Cached tracks listed for instant replay ("your audio never leaves your device" — say it in the UI, it's a feature).
3. **Gameplay** → the editor (playfield, with overlay) full-screen + minimal combo/score HUD in a corner + song progress bar. Nothing competes with the text for attention.
4. **Results** → grade (S/A/B/C/D), accuracy %, max combo, per-judgment counts, effective WPM, beat-sync %. "Share card" (canvas → PNG download) in Phase 4.
5. Infinite mode: song ends → next track (bundled playlist or re-shuffle) + next snippet from the active filter; session persists until quit.

---

## 8. Build phases (each ends deployed; do not start phase N+1 before shipping N)

**Phase 0 — Skeleton (1 weekend).** Vite+TS+React scaffold, Monaco showing a hardcoded snippet as ghost text, keydown reveals chars sequentially, no timing, deployed to Vercel. *Accept: you can "type through" a snippet in the browser at a URL.*

**Phase 1 — The fun gate (1–2 weekends).** clock.ts, input.ts, judge, scoring, the in-editor overlay (approach indicators + hit FX + typewriter scroll). One bundled CC0 EDM track with a **hand-made beatmap JSON** (make it in a spreadsheet against the waveform; ~2h). Full loop: menu → play → results. *Accept: a friend plays it and wants a second run. If the core loop isn't fun with a perfect hand-made map, STOP and redesign — no detector will save it.*

**Phase 2 — Feel (1 weekend).** Calibration wizard, holds, shift-chord visuals, settings (scroll speed, volume), IndexedDB scores, 2 more difficulties of the same track (hand-made). *Accept: plays well on a second machine/keyboard after calibration.*

**Phase 3 — Any music (2 weekends).** decode/onsets/tempo/generate pipeline, upload flow, beatmap caching, validation against hand-made maps. *Accept: drop in 5 random electronic tracks; ≥4 produce playable, musical-feeling maps.*

**Phase 4 — Content & shine (1–2 weekends).** 30-snippet corpus + learn-mode filters, infinite session chaining, results share card, README + demo GIF, publish (r/webdev, HN Show, LinkedIn).

**Phase 5 — Optional.** Flow mode (free typing, rhythm as score multiplier — the casual mode), LLM snippet gen behind a Vercel function, replay export, tempo-drift handling.

Total honest estimate: 6–9 weekends of focused work to the end of Phase 4.

---

## 9. Risks / gotchas table

| Risk | Mitigation |
|---|---|
| Key auto-repeat corrupts holds | ignore `event.repeat` |
| ABNT2 / non-US layouts: symbol chords differ, dead keys (`~`, `´`) eat the keydown | match `event.key`; ASCII-only corpus; avoid `~` in snippets or accept the two-press cost; test on ABNT2 early (your own keyboard) |
| Browser/OS shortcuts steal keys (Ctrl, Tab, `/` quick-find in Firefox, space scroll) | `preventDefault` on game keys during play; Tab needs explicit handling |
| Clock drift between `performance.now()` and audio clock | periodic re-sync (§3.1) |
| Monaco decoration churn per keystroke | batch per frame |
| Overlay ↔ Monaco layout desync (zoom, resize, font load, smooth scroll mid-animation) | single source of truth for char→pixel mapping in one function; re-measure font on resize/zoom/fontload; read scroll offset every frame; integration test that draws markers on known chars and screenshots |
| Timing readability in-editor is weaker than a dedicated lane (many indicators across lines) | tune approach-rate + limit visible indicators; typewriter scroll keeps action zone stable; cursor beat-pulse fills gaps between notes; this is a Phase 1 playtest focus |
| Spectral flux weak on non-electronic music | product constraint: v1 targets steady-grid electronic; quality gate in §4; Essentia.js escape hatch |
| Large audio files (memory) | cap uploads ~15MB / 8 min; decode once, cache |
| IME / composition input (unlikely for target users) | detect `isComposing`, warn unsupported |
| Copyright: bundled tracks | CC0/royalty-free only (e.g. from Free Music Archive/ccMixter with license files in repo); user uploads never leave the device |
| Fun risk: game reads as "typing test with music" | Phase 1 fun gate is a hard stop; juice budget (hit FX, accents, combo escalation) is not optional polish |

---

## 10. Testing strategy

- **Unit (vitest):** judge windows, hold state machine, queue preprocessing (indent collapsing, shift tagging), scoring math, generator density caps — all pure functions, all headless.
- **Simulation:** feed the scheduler a beatmap + scripted input events (perfect / late / chaotic bots) and assert scores; this is your regression net for timing logic.
- **Analysis:** golden tests — bundled tracks' detected BPM/phase vs hand-made truth within tolerance.
- Manual playtest checklist per phase (different keyboard, different browser, calibrated vs not).
