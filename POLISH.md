# CodeBeat — Polish Phase Plan (UX/UI revamp)

Mechanics are frozen and validated (pulse-grammar charts, timing ball,
calibrated clock; 83% player accuracy on hard). This phase makes the game
*feel like a game*. Six phases, each independently shippable, in dependency
order. Rule carried over from the whole project: no stubs, each phase ends
with suites green and a real-browser check.

---

## Core model: the coverage contract + the matcher

**Contract (hard rule) — REVISED post-ship (user correction: the music
never loops; the code is tailor-made for the music):** a phase ends when
the LAST CODE CHARACTER is typed — never when the music happens to stop.
At selection time, with `C` = snippet cells and `N` = chart notes for the
chosen difficulty:

- `N ≥ C` (the ONLY playable pairing): completion fires on the last cell.
  Remaining music fades out (~1.2s gain ramp) under the grade stamp.
- `N < C`: the pairing is INVALID. Selection refuses it and says so
  ("track too short for every problem…"); if a mismatch slips through,
  the session ends the phase at the track's natural end with a console
  breadcrumb — it never loops.

Selection UIs therefore DO restrict: music-first picks only problems with
`cells ≤ notes`, problem-first picks only tracks with `notes ≥ cells`,
flow skips problems no track can cover, and the corpus carries short
snippets (min length 60 chars) so short charts still have fits.

**Matcher (selection-level):** fit quality for a pairing is scored from
the note/cell ratio — ideal band `C ≤ N ≤ ~1.6·C` (ends near the music's
natural arc). `fits(cells, notes)` is the hard gate; `fitScore` is 0 for
too-short charts, 1 in the band, decaying with fade length. Badges:
`● perfect fit` / `◐ ends early → fade` / too-short = excluded.
Deterministic: same library ⇒ same match (ties by id).

---

## Phase P1 — Coverage contract + matcher (gameplay truth) ✅ (34fc5d4)

The semantic change everything else assumes. (NOTE: the loop mechanism
described below was built as planned, then REMOVED in the post-ship
correction above — completion-on-last-cell and the fade survive; `N < C`
became a selection-time refusal instead of a loop.)

- `session.ts`: single-mode completion = all cells resolved (not song end).
  Song end with cells remaining triggers a LOOP, not finish. Introduce a
  small loop driver on top of the endless coordinator path (or reuse
  coordinator with a same-track provider); notes re-anchored per loop,
  on-ramp skipped after loop 1 (slice the generated chart's pre-1.5s notes
  back in, or regenerate anchor-relative — decide in impl; must stay
  deterministic).
- Audio: `playback.ts` gains a gain-node fade API (`fadeOut(sec)`,
  loop-seam crossfade). Loop scheduling via the existing
  startPlayback-on-shared-clock machinery.
- New pure module `src/game/match.ts`: `fitScore(cells, notes)`,
  `matchTrack(snippet, difficulty, tracks[]) → {track, badge}` +
  `fitBadge(cells, notes)`. Unit-tested; deterministic ordering (tiebreak
  by track hash).
- Big-audio reliability check: analysis on a 5+ minute file (worker memory
  and progress). Rubato/no-tempo material: keep the existing hard error;
  surface analysis `confidence` wherever a track is listed (P3 shows it).
- Tests: completion-on-last-cell (music still playing), loop path
  (short WAV + long snippet e2e — practice-style synthesized fixtures),
  fade path, matcher units. Recalibrate any e2e that assumed
  finish-on-song-end (upload natural-end spec!).

## Phase P2 — IA restructure (Home / Play / Settings) ✅ (e7bc0f1)

- Screens: `Home` (Play primary + Library + Settings + "last session"
  strip from the scores DB), `PlayMenu` (Learn default-dominant, Practice,
  Quick Play = bundled track at selected difficulty), Settings absorbs
  Recalibrate (remove from Home/Menu); first-run hint ("calibrate your
  keyboard, 30s") shown until a calibration or a played run exists.
- `App.tsx` routing grows the new screens; Learn setup becomes the problem
  library grid (P3 component) + difficulty slider + music picker
  (auto-match default) + flow toggle + START.
- Persistence sanity: settings/theme/calibration already persist per
  origin (localStorage) — verify on the user's exact flow, document the
  dev(5173)/preview(4173) separate-origin gotcha in README.
- e2e: navigation paths updated everywhere (many specs click 'Play'
  directly — they'll need the new route or a Quick Play shortcut).

## Phase P3 — Library (music + problems) & custom phases (editor tier 1) ✅ (e7bc0f1, parallel subagent workstream)

- Music tab: cards with generated artwork (deterministic gradient/pattern
  from file hash — no assets), display name (rename ✏ = IndexedDB metadata
  update; `CachedTrack` gains `displayName`, falls back to file name),
  duration/BPM/confidence badges, actions: Play (→ problem select sorted
  by fit), Inspect, Delete. Upload = `[+ Add music]` inside the tab;
  Library empty state is the onboarding CTA. Storage footprint shown
  (sum of blob sizes).
- Problems tab: the corpus grid (lang/topic/difficulty filters, key
  counts) + **custom problems**: paste code → validated (charset through
  buildQueue, fit gate ≤32 lines/≤76 cols, non-empty) → stored in a new
  IndexedDB `snippets` store, listed alongside the corpus, deletable.
  Custom phase = custom problem + any music: this completes the
  user-authored loop with ZERO chart-editor work.
- e2e: rename round-trip, custom problem create→play, library empty state,
  and the FULL natural-completion run (tiny custom problem + short WAV —
  P1 covers completion at unit level; a 180-cell no-input run outlives the
  headless audio clock).

## Phase P4 — Paged auto-scroll + comfort-floor font ✅ (f976b8e)

- Auto-fit gains a comfort floor (~22px): fit whole-snippet when it fits at
  ≥ floor; otherwise render at the big font and window the code.
- Paged scroll in `editor.ts`: when the ACTIVE line crosses 70% of the
  viewport, one eased page-turn (~140ms) brings it to ~25%. Never
  continuous. Turn is scheduled into the largest gap in the next ~2 beats
  of upcoming notes (worst case: immediately after a judgment). Effects
  are cell-keyed per frame, so scrolling cannot strand them (verified bug
  class, keep the e2e).
- Ball behavior across a turn: anchors move with the scroll — hop geometry
  recomputes per frame already; add an e2e asserting alignment
  mid-turn and that no-input long snippets page correctly.
- Corpus fit gate relaxes: long snippets become legal (the gate now bounds
  only line LENGTH, not count); revisit the 32-line ceiling.

## Phase P5 — Flow mode ✅ (c068b68; deviation: each phase owns its matched track, so phase boundaries are natural song changes behind the grade stamp rather than in-session audio splices)

- Learn setup gains `[⛓ FLOW]`: on phase completion, grade stamp overlays
  the editor ("PHASE 3 · 91% · A"), editor re-fits to the next matched
  (problem, music) pair, ball intro-hops, play continues — no screen
  change. Music: if mid-track, current track carries over (coverage
  contract handles the rest); else next match's track starts.
- Run ends on quit (or library exhaustion) → aggregated results (existing
  endless aggregate result path, extended with per-phase list).
- State machine lives beside the endless coordinator; reuse its cell
  streaming; phases differ from endless-snippets by having per-phase
  grading + possible track changes at boundaries.
- e2e: two-phase flow run with the synthesized short WAV; per-phase stamp
  visible; aggregate results correct.

## Phase P6 — Visual pass & ship ✅ (README/GIF/screens done; `npx vercel` is the player's own account action)

- Results + share card restyle to the current design language (they
  predate the redesign); share card gains track/problem/fit info.
- Game HUD/legend polish; consistent panel/radius/spacing tokens swept
  through style.css.
- README + screenshots + demo GIF regenerated; deploy to Vercel (nothing
  has shipped since the redesign).

---

## Parked (explicitly out of this phase)

- Chart editor tiers 2–3 (slot editing in Inspect, full authoring).
- Rubato/no-tempo fallback charting (onset-only mode) — confidence badge
  warns instead.
- osu-dataset stats notebook & ML placement model (`./osu-beatmaps` data
  ready, gitignored).
- Hold-feel judgment tuning (needs player-ear data).
- Difficulty scale beyond 3 tiers (mania Lv mapping exists when wanted).

## Cross-cutting cautions (learned this project, apply to every phase)

- e2e thresholds encode chart densities and navigation paths — every
  chart or IA change must recalibrate `content/gameloop/holds/upload`
  specs deliberately, never loosen blindly.
- dev(5173)/preview(4173) are different IndexedDB/localStorage origins.
- A/B experiments require `pnpm build` (preview serves dist; playwright
  reuses running servers).
- Timestamp convention: commits ≥17:00 UTC-3 (TZ=Etc/GMT+3).

---

## Status (end of implementation)

All six phases landed. Notable deviations from the original sketch, each
deliberate and documented in commits:
- Flow phases change tracks at boundaries (musically natural) instead of
  carrying one track across phases.
- The loop seam is the track's natural end + a 0.1s lead-in (no crossfade
  needed — a natural fade-out ends the buffer); fade-out applies when music
  outlasts the code.
- Custom-problem line cap is 120 (not unlimited) — windowed scrolling
  handles length; the cap guards absurd pastes.
- The natural-completion e2e landed with P3's custom problems (as planned);
  the LOOP e2e observes the progress reset.
- Flow is Learn's DEFAULT mode; endless remains one toggle away.
