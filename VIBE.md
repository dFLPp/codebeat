# CodeBeat — Vibe Pass Plan (spectrum ring + vibe combo)

Two juice features. STATUS: V1 + V2 + the tier-3 ember layer are all
IMPLEMENTED (see the annotations per phase). Both are read-only consumers
of state the engine already produces (audio samples, combo, beat pulse), so
neither touches judging, the clock, or the scheduler. Rule carried over: no
stubs, suites green per phase, real-browser check.

---

## V1 — The spectrum ring: the beat circle becomes a speaker ✅ shipped

**What the player sees.** The beat circle (right panel) grows a halo of
radial bars riding its rim — a circular audio visualizer driven by the REAL
music, not a fake animation. Bass bins sit at the bottom arc, highs sweep to
the top, mirrored left/right so it reads like pressure waves leaving a
speaker cone. Kicks visibly slam the low arc on the grid the player is
tapping; the ring is a second, ambient statement of "this is what you're
locked into."

**Audio tap (the only engine change).**
- `playback.ts`: create an `AnalyserNode` per playback and connect
  `source → analyser` in parallel with the existing `source → gain →
  destination` chain (parallel tap: zero effect on what's audible, works
  even while `fadeOut` ramps the gain). Expose it as `Playback.analyser`.
  `fftSize = 256` (128 bins), `smoothingTimeConstant = 0.75`.
- `session.ts`: getter `analyser(): AnalyserNode | null` returning the
  CURRENT playback's node — endless mode swaps playbacks per song, and the
  getter indirection means the ring follows the swap for free. Null before
  wiring / after teardown.

**Rendering.**
- New module `src/ui/spectrum.ts` — two parts:
  - PURE bin math, unit-testable without canvas or audio: `foldBins(freqData,
    barCount)` aggregates 128 linear FFT bins into ~28 log-spaced bars
    (musical spacing: one bar ≈ one third-octave), and `envelope(prev, next)`
    applies fast-attack/slow-decay per bar (attack 1.0, decay ~0.12/frame) so
    hits snap and releases breathe. Also `idleFloor` so the ring never
    flatlines during quiet intro bars.
  - A canvas painter `createSpectrumRing(canvas, palette)` with
    `draw(bars, beatPulse)` + `start(feed)/stop()`: 28 bars over the
    left semicircle mirrored to the right (56 strokes/frame — trivial),
    rounded caps, drawn OUTWARD from just beyond the circle's border.
    Color per bar lerps `palette.ballNormal → ballAccent` with magnitude;
    global alpha dips near the top arc so bars never fight the grade word
    inside the circle. `beatPulse.isDownbeat` adds a one-frame width bump —
    the ring breathes with the same pulse the circle already shows.
- `Game.tsx`: a `<canvas class="game-spectrum">` absolutely positioned
  behind/around the beat circle in `.game-side`. The EXISTING beat-circle
  rAF driver feeds it (`session.analyser` + `session.beat()` are both read
  there already) — no second loop.

**Lifecycle.**
- Pause: the driver already gates on `session.paused` — the ring freezes on
  its last frame with the rest of the game (analyser keeps old data while
  the context is suspended anyway). Resume countdown: still frozen; unfreezes
  when the session actually resumes.
- Themes: palette comes from `themeById(...).overlay` exactly like the
  overlay canvas; all three themes work with their existing note colors.
- Practice mode: works untouched — the metronome clicks ARE spectrum, and
  seeing sharp isolated spikes per click is a nice calibration aid.

**Tests.**
- Unit: `foldBins` (bin coverage: every FFT bin lands in exactly one bar,
  log spacing monotonic), `envelope` (attack instant, decay exponential,
  idle floor holds), determinism.
- e2e (redesign.spec): during a run the spectrum canvas exists, its rendered
  rect matches its layout box (the DPR lesson), and two samples ~600ms apart
  differ (it animates); after Esc-pause two samples are identical (it
  freezes). Same probe pattern the ball tests already use.

**Effort:** ~1 session. **Risk:** low — parallel analyser taps are
side-effect-free; worst case is visual only.

---

## V2 — Vibe combo ✅ shipped, then REWORKED per user feedback (no fire)

**What the player sees.** Typing correct in sequence builds a "vibe" that
lives on the SCREEN EDGES, DMC-style — the game itself starts burning:

- **Tier 1 — warm (combo ≥ 8):** a faint accent-colored glow creeps in from
  the screen borders (~48px), breathing with the beat.
- **Tier 2 — hot (combo ≥ 16):** the glow becomes a slow-flowing gradient
  (ember hues layered on the theme accent), edge waves drifting upward;
  clearly "something is happening" in peripheral vision without touching
  the code area.
- **Tier 3 — on fire (combo ≥ 32):** flame tongues — animated turbulence on
  the bottom and side edges + occasional rising ember sparks. PERFECT
  judgments throw a brief extra flare.
- **Break:** a miss collapses the whole thing in ~0.3s (fast fall, DMC rank
  drop) — losing the vibe should sting more than the miss popup does.

**Why edges + fixed layer (the auto-scroll answer).** The effect lives in a
single `position: fixed`, full-viewport, `pointer-events: none` layer that
is a SIBLING of the game stage — not inside the editor container. Page-turns
and windowed auto-scroll happen inside Monaco's own scroll area, so the vibe
layer never moves, never re-layouts, and can't desync from scrolling — the
flames are attached to the SCREEN (the player's peripheral vision), not to
the document. A mask (`mask-image`: inset linear fades) keeps the inner
~85% of the viewport fully transparent so code contrast is untouched even
at tier 3; z-index sits above the editor but below HUD/pause/stamp/intro
overlays.

**State model (pure, unit-tested).** New `src/game/vibe.ts`:
- `vibeTier(combo): 0 | 1 | 2 | 3` — thresholds 8/16/32 as constants.
- `vibeEnergy(state, event, dt)` — a tiny envelope: correct hits add energy
  toward the tier ceiling, PERFECT adds an impulse spike, misses hard-reset
  to 0 with a fast decay constant. Continuous energy (not just discrete
  tiers) is what makes the visual GROW within a tier instead of stepping.
- No engine changes: `Game.tsx` already receives `hud.combo` and
  `hud.lastJudgment` (with `seq` for edge-triggering) at judgment rate.

**Rendering, two layers:**
- Tiers 1–2 = **pure CSS** on the fixed layer: layered radial/linear
  gradients + `@keyframes` drift, driven by CSS vars the existing rAF driver
  sets (`--vibe-energy`, `--vibe-beat`); GPU-composited, zero per-frame JS
  beyond two style property writes. This alone must look good — tier 3 is a
  bonus, not the base.
- Tier 3 = a lightweight **ember canvas** in the same layer: ≤150 particles
  (spawn along bottom/side edges, buoyancy + curl noise wobble, additive
  blending, die in ~1.2s), stepped by the same driver only while tier 3 is
  active — zero cost the rest of the run. Flame colors derive from the theme
  (accent-tinted embers on dark themes; deeper amber set on light so it
  reads on white).

**Guardrails.**
- `prefers-reduced-motion`: tiers clamp to a static tier-1 glow, no drift,
  no particles.
- Pause/stamp/intro: layer hides (energy frozen) whenever an overlay is up.
- Endless/flow: combo already resets per phase/miss; the vibe follows combo,
  no special-casing.
- Perf budget: tier 3 canvas step + Monaco + overlay must hold 60fps on the
  DPR-1.25 laptop profile the e2e matrix covers; if the ember layer can't,
  it ships behind `vibeTier ≤ 2` until optimized (surfaced, not silent).

**Tests.**
- Unit: tier thresholds, energy attack/impulse/miss-reset envelope,
  reduced-motion clamp logic.
- e2e: the layer exists at tier 0 with NO visual output (no spurious vibe on
  a no-input run — regression against "flames while failing"); the in-page
  key driver (feel.spec pattern) lands ~10 correct hits and `.vibe-layer`
  reaches `data-tier="1"`. Tier 2/3 visuals are checked manually (driving
  32 clean hits in CI is flake bait).

**Effort:** ~1 session for V2 (CSS tiers + model), +0.5 for the tier-3 ember
canvas. **Risk:** medium-low — read-only consumer of HUD state; the only
real risk is taste, which the tier split makes cheap to tune.

---

## Implementation notes (as built)

- V1: `playback.analyser` parallel tap (fftSize 256, smoothing 0.75) →
  `session.analyser()` getter → `src/ui/spectrum.ts` (foldBins/stepEnvelope
  pure + createSpectrumRing painter) fed by the existing beat-circle rAF
  driver in Game.tsx; 250px canvas overflowing `.game-side`. 10 unit tests;
  e2e asserts the ring animates during play and freezes on pause.
- V2 (as reworked): `src/game/vibe.ts` energy/flare model, stepped in the
  same driver. USER VERDICT on v1: fire/red "has nothing to do with a code
  rhythm game", progression too slow. Rework: tiers answer the COMBO
  INSTANTLY (`vibeTier(combo)` sets `data-tier`; energy only smooths the
  amounts, attack tau 0.6→0.25s); all hues come from the game's own NOTE
  LANGUAGE (tap blue / downbeat gold / shift purple — theme vars, never
  literal red/amber). Tier 1 = accent edge glow pumping with the LIVE bass
  (`--vibe-bass` from the spectrum bars). Tier 2 = a comet light streak
  ORBITING the screen border (rotating conic gradient under a frame mask —
  the Samira-ult read, minus the flames). Tier 3 = a counter-orbiting
  gold/purple streak + `src/ui/sparks.ts` note-colored motes (was
  embers.ts). Reduced-motion: streaks stop, sparks hidden.
- Finish ceremony (user: "levels end without ceremony"): non-quit finishes
  hold a CLEAR grade stamp (~1.6s) before Results — single runs and flow's
  final phase; quits skip straight out.
- Defaults: thresholds 8/16/32; mirrored full spectrum ring, bass at the
  bottom.

## Sequencing & open questions for the user

1. **Order:** V1 (spectrum ring) first — self-contained, no game-feel
   tuning loop. Then V2 tiers 1–2, then the tier-3 embers.
2. **Tier thresholds** 8/16/32 are a first guess — tune against your own
   runs (your normal accuracy ~80% suggests tier 1 should be reachable
   within a couple of lines).
3. **Spectrum bar count/placement:** full ring vs. bottom-weighted arc —
   plan says mirrored full ring, easy to change after the first screenshot.
4. **Vibe hue:** pure theme-accent glow (cohesive) vs. always-fire amber
   (more DMC). Plan defaults to accent for tiers 1–2, ember hues only at
   tier 3.
