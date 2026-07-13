# CodeBeat Phase 4 — Content & Shine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Review cadence: TDD + self-review per task, controller gates per task, ONE batch review after Tasks 3–5 (the chaining cluster), final whole-branch review via multi-agent workflow. Corpus authoring (Task 2) runs as a Workflow fan-out.

**Goal:** 30-snippet corpus with learn-mode filters, infinite session chaining (snippets chain across songs, songs cycle until quit), a shareable results card (canvas → PNG), and README/demo polish. Publishing to socials is EXCLUDED (user decision).

**Architecture:** Snippets are static JSON validated at load by `parseSnippet` (mirror of the beatmap loader pattern); snippet difficulty is a pure computed score. Infinite chaining extends — never replaces — the Phase 1 contracts: the scheduler gains `appendPairs` (notes+cells grow while invariants hold), the editor gains `appendCode` (Monaco applyEdits, decorations preserved), and the session gains a provider-driven endless mode with aggregate scoring. The share card is a pure canvas-layout module.

## Global Constraints

- All prior Global Constraints stay binding. No stubs, no placeholder snippets — every corpus entry is a complete, correct, canonical implementation.
- Snippet JSON schema (PLAN §6): `{ id, lang, topics: string[], difficulty: 1|2|3|4|5, title, code }`. ASCII-only code (validated — reject anything outside 0x09/0x0A/0x20–0x7E). No `~` characters (ABNT2 dead-key risk, PLAN §9). Line length ≤ 80. Code length 120–600 chars.
- Corpus composition: 10 easy Python (difficulty 1–2), 10 medium JavaScript/Java (2–4), 10 hard C++ (3–5). Canonical algorithms/data structures (binary search, linked list init, BFS, quicksort partition, etc.) — the "memorize the pattern" use case.
- Computed difficulty score (pure, `game/snippetMeta.ts`): `score = 0.4*symbolDensity + 0.4*shiftRatio + 0.2*min(nestingDepth/6, 1)` where symbolDensity = non-alphanumeric-non-space chars / total non-space chars; shiftRatio = needsShift cells / total cells (reuse buildQueue); nestingDepth = max brace/paren/bracket depth. Range [0,1], deterministic.
- Infinite chaining: when the char queue is within 1 snippet-length of exhaustion mid-song, append the next snippet (separator: `\n\n`); when the SONG ends, cycle to the next track (bundled + cached uploads, round-robin) with a fresh beatmap while score/combo persist; session ends only on quit (or when no snippets match the filter). Aggregate `SessionResult` plus `songsPlayed`, `snippetsCompleted` counts.
- Share card: 1200×630 canvas, dark theme, grade letter dominant, accuracy/score/max combo/WPM, track title + snippet title, "CodeBeat" wordmark; `toBlob('image/png')` → object-URL download `codebeat-result.png`. Pure layout function testable by drawing-command capture is NOT required — the card is e2e-verified (download event + non-empty blob).
- Endless/learn flows never load snippets that fail validation; a corpus validation test asserts ALL committed snippets parse, meet ASCII/length/composition rules, and their `buildQueue` output is non-empty with cells.length ≥ 60.
- ASCII, strict TS, all gates green every commit.

## File Structure

```
src/data/snippets/*.json          # 30 corpus files (Task 2, workflow-authored)
src/data/snippets/index.ts        # glob import + parseSnippet + filters (Task 1)
src/game/snippetMeta.ts           # computeDifficulty (Task 1)
src/game/scheduler.ts             # + appendPairs (Task 3)
src/ui/editor.ts                  # + appendCode (Task 3)
src/game/session.ts               # endless mode, track cycling, aggregate results (Task 4)
src/ui/screens/Learn.tsx          # filter UI → endless session (Task 5)
src/ui/screens/{Menu,App,Game,Results}.tsx  # nav, endless plumbing, aggregate display (Tasks 4-5)
src/ui/sharecard.ts               # canvas layout + PNG download (Task 6)
scripts/validate-corpus.mjs       # standalone corpus validator (Task 2)
scripts/demo-gif.mjs              # Playwright-video → ffmpeg GIF (Task 7)
e2e/content.spec.ts               # learn flow, chaining smoke, share download (Task 7)
```

### Task 1: Snippet schema, loader, difficulty score
`parseSnippet(raw: unknown): Snippet` (validation per Global Constraints, specific errors); `Snippet` type added to core/types.ts; `index.ts` uses `import.meta.glob('./*.json', { eager: true })`, parses all at module load, exports `ALL_SNIPPETS`, `filterSnippets({lang?, topic?, maxDifficulty?})`, `snippetById(id)`. `computeDifficulty(code)` per formula (reuses buildQueue). TDD with synthetic snippets + the formula's exact arithmetic on known strings. The Phase-0 hardcoded snippet migrates INTO the corpus (js-binary-search.json) and `data/snippets/phase0.ts` is deleted; all imports updated.
Commit: `feat: snippet corpus schema, loader, computed difficulty`

### Task 2: The 30-snippet corpus (WORKFLOW fan-out)
Controller runs a Workflow: 30 author agents in parallel (one per snippet, with slot specs: lang/topic/algorithm/difficulty band), each returns strict JSON; a validation stage runs `scripts/validate-corpus.mjs` (schema, ASCII, no `~`, line/length bounds, buildQueue sanity — written first by the implementer of this task) plus a correctness-checker agent per snippet (is the algorithm actually right?); failures re-author (max 2 rounds). Implementer task = the validator script + wiring the winning 30 JSONs + the corpus validation test in `index.test.ts` (composition counts, all parse, all queues ≥ 60 cells).
Commit: `feat: 30-snippet corpus (10 py easy, 10 js/java medium, 10 cpp hard)`

### Task 3: Scheduler appendPairs + editor appendCode
`scheduler.appendPairs(notes: Note[], cells: CharCell[])`: extends the playable arrays mid-flight (note ids continue ascending; the completion check must account for growth — completion only fires when exhausted AND no provider can extend; expose `readonly exhausted` instead of auto-complete in endless mode — design: add `opts?: { manualComplete?: boolean }` to createScheduler; when true, onComplete never auto-fires and the session decides). Editor `appendCode(code: string): void` — `model.applyEdits` append at end; ghost boundary/decoration bookkeeping must treat the enlarged document correctly (existing reveal boundary unchanged; new text is ghost). Both TDD (scheduler: append mid-run, invariants hold across the seam, pairing continues; editor: browser-only, e2e).
Commit: `feat: mid-run extension — scheduler appendPairs, editor appendCode`

### Task 4: Endless session + track cycling + aggregate results
`SessionDeps` gains `mode: 'single' | 'endless'`, `snippetProvider?: () => Snippet | null`, `trackProvider?: () => { meta: TrackMeta; beatmap: Beatmap } | null`. Endless: near queue exhaustion (≤ 40 cells left) pull + append next snippet (queue offsetting vs the enlarged doc — offsets shift by doc length + separator; write the offset-shift as a pure helper with tests); on playback end pull next track, start new playback + clock + scheduler notes (append against the SAME cell stream), keep score. Quit → aggregate result (`songsPlayed`, `snippetsCompleted` added to SessionResult; Results displays them in endless runs). Single mode: bit-identical behavior to Phase 3 (existing e2e green untouched).
Commit: `feat: endless session with snippet chaining and track cycling`

### Task 5: Learn screen + menu integration
`Learn.tsx`: language chips (py/js/java/cpp/all), topic chips (from corpus topics union), difficulty cap slider (1–5); shows matching count; Start → endless session with filtered provider (shuffled deterministic? no — `Math.random` shuffle is fine at UI layer, not in game logic). Menu gains "Learn" nav. Game/App thread the mode + providers.
Commit: `feat: learn mode with corpus filters feeding endless sessions`

### Task 6: Share card
`sharecard.ts`: `renderShareCard(result: SessionResult, trackTitle: string, snippetTitle: string): HTMLCanvasElement` + `downloadShareCard(...)` (toBlob → a[download] click → revoke). Results gains "Share card" button (all modes).
Commit: `feat: results share card PNG download`

### Task 7: Content e2e + README + demo GIF
`e2e/content.spec.ts`: learn flow (filter → start → judgments occur), chaining smoke (tiny filtered set: snippet exhausts → doc grows → typing continues — pick the shortest snippets), share download (download event fires, blob size > 10KB). `scripts/demo-gif.mjs`: Playwright records a ~15s scripted run (video), ffmpeg → `docs/demo.gif`; run it once and commit the GIF. README: final feature list, learn mode, upload, calibration, screenshots/GIF, deploy-your-own section. CI unchanged (content spec joins the suite).
Commit: `test+docs: content e2e, README polish, demo gif`

## Acceptance (Phase 4 gate = project gate)
All gates green; corpus validation test enforces composition; endless mode chains ≥ 2 snippets and ≥ 2 songs in e2e; share card downloads; README accurate. Publishing (r/webdev, HN, LinkedIn) intentionally NOT performed.
