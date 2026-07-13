# CodeBeat Phase 1 — The Fun Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The full playable loop — menu → play a bundled EDM track against a hand-made beatmap with in-editor approach indicators, hit FX, judgments, combo/score → results screen.

**Architecture:** Two independent streams merged at note time: the beatmap (timing, from the track) and the char queue (content, from the snippet). A single AudioContext-based `GameClock` is the only source of gameplay time. `input.ts` captures window key events on the `performance.now()` timeline; the clock converts them to song time; the scheduler judges them against note windows and consumes queue cells in order; the editor + canvas overlay render everything on the characters themselves (the editor IS the playfield — no separate lane). React renders only menus/HUD/results.

**Tech Stack:** As Phase 0 (Vite/TS/React/Monaco/Vitest/Playwright) plus Web Audio API. No new runtime libraries.

## Global Constraints

- All gameplay time comes from `GameClock` (AudioContext-based). Never `Date.now()`, never `requestAnimationFrame` timestamps for judgment.
- Input matches `event.key` (never `event.code`); ignore `event.repeat` and `event.isComposing`; never swallow Ctrl/Meta/Alt combos.
- Judgment windows: PERFECT ±40ms, GREAT ±80ms, OK ±120ms, MISS beyond. Constants live in `judge.ts` only.
- Sync-mode miss policy: a missed or wrong-keyed note consumes the char anyway, renders it red in the editor, breaks combo. Wrong key inside a note window = MISS. Keys pressed with no active note window = ignored.
- Merge rule: when note *n* reaches judgment, the required key is the front of the char queue. Notes and cells pair strictly in order.
- Phase 1 notes are taps only (`kind: 'tap'`, `duration: 0`). Holds are Phase 2; the types carry `kind`/`duration` now so the schema doesn't churn.
- Scoring: base points perfect 300 / great 200 / ok 100 / miss 0; on a non-miss, `score += base * (1 + min(comboBefore, 100) / 100)` then combo increments; miss resets combo. Accuracy = `(perfect + great*2/3 + ok*1/3) / totalJudged`. Letter grade: S ≥ 0.95, A ≥ 0.90, B ≥ 0.80, C ≥ 0.70, else D.
- React only for chrome (screens/HUD); the session, scheduler, overlay, clock, input are plain TS. No React in the per-frame or per-keystroke path.
- Monaco decoration updates stay batched (one flush per frame). The canvas overlay is `pointer-events: none`, drawn via rAF, positioned exactly over the editor.
- Overlay approach lookahead: `approachSec` default 1.6, clamped ≤ 2.5.
- The clock applies `+ userOffsetMs / 1000` uniformly to `now()` and to converted input timestamps (PLAN §3.1 formula). Phase 1 reads `userOffsetMs` from settings (default 0); the Phase 2 calibration wizard will write it as `-(median(tapTime − beatTime))`.
- Bundled audio must carry its license: a `LICENSE` note in `public/tracks/` naming source, author, and license URL.
- TypeScript strict; `pnpm typecheck && pnpm test && pnpm build` green at every commit.

## File Structure (Phase 1 end state)

```
src/
  core/
    types.ts        # + Note, Beatmap, TrackMeta, Grade, Judgment, Difficulty
    clock.ts        # GameClock (NEW)
    input.ts        # window key capture bus (NEW)
  game/
    queue.ts        # (Phase 0, unchanged)
    judge.ts        # timing windows (NEW)
    scoring.ts      # combo/score/accuracy/grade (NEW)
    scheduler.ts    # note windows, order pairing, miss expiry (NEW)
    session.ts      # orchestrates one run (NEW)
    typethrough.ts  # DELETED in Task 9 (superseded by session/scheduler)
  audio/
    playback.ts     # decode + play bundled audio (NEW)
  ui/
    editor.ts       # + typewriter scroll, user-scroll disable
    overlay.ts      # canvas approach indicators / hit FX / beat pulse (NEW)
    screens/
      App.tsx       # screen state machine
      Menu.tsx, Game.tsx, Results.tsx (NEW)
  persistence/
    settings.ts     # localStorage settings (NEW)
  data/
    snippets/phase0.ts            # reused as the Phase 1 snippet
    tracks/index.ts, tracks/<id>.normal.json  # bundled track meta + beatmap (NEW)
public/tracks/<id>.mp3 + LICENSE.md          # bundled audio (NEW)
scripts/chart-assist.mjs                     # Node onset/BPM charting aid (NEW)
```

---

### Task 1: Game domain types, judge, scoring

**Files:**
- Modify: `src/core/types.ts` (append game types)
- Create: `src/game/judge.ts`, `src/game/scoring.ts`
- Test: `src/game/judge.test.ts`, `src/game/scoring.test.ts`

**Interfaces:**
- Consumes: nothing new
- Produces (used by every later task):

Append to `src/core/types.ts`:
```ts
export type Difficulty = 'easy' | 'normal' | 'hard';

export type NoteKind = 'tap' | 'hold';

/** One beatmap note. Phase 1 charts contain only taps. */
export interface Note {
  /** Index in the beatmap, unique and ascending. */
  id: number;
  kind: NoteKind;
  /** Seconds from audio start. */
  time: number;
  /** Hold duration in seconds; 0 for taps. */
  duration: number;
  /** Downbeat accent (stronger visuals). */
  accent: boolean;
}

export interface Beatmap {
  trackId: string;
  difficulty: Difficulty;
  /** Sorted by time ascending. */
  notes: Note[];
}

export interface TrackMeta {
  id: string;
  title: string;
  artist: string;
  license: string;
  licenseUrl: string;
  bpm: number;
  /** Seconds: audio time of the first downbeat (beat 0 of the grid). */
  gridOffset: number;
  durationSec: number;
  /** URL the audio is fetched from (bundled path under /tracks/). */
  audioUrl: string;
}

export type Grade = 'perfect' | 'great' | 'ok' | 'miss';

export interface Judgment {
  noteId: number;
  cellIndex: number;
  grade: Grade;
  /** Signed ms (press − note time). null when the note expired unhit. */
  errorMs: number | null;
}
```

`src/game/judge.ts`:
```ts
import type { Grade } from '../core/types';

/** Half-widths of the judgment windows, in ms. Single source of truth. */
export const TIMING_WINDOWS_MS = {
  perfect: 40,
  great: 80,
  ok: 120,
} as const;

/** Grade for a signed timing error, or null when outside every window (no judgment). */
export function gradeForError(errorMs: number): Exclude<Grade, 'miss'> | null {
  const a = Math.abs(errorMs);
  if (a <= TIMING_WINDOWS_MS.perfect) return 'perfect';
  if (a <= TIMING_WINDOWS_MS.great) return 'great';
  if (a <= TIMING_WINDOWS_MS.ok) return 'ok';
  return null;
}
```

`src/game/scoring.ts`:
```ts
import type { Grade } from '../core/types';

export interface ScoreState {
  score: number;
  combo: number;
  maxCombo: number;
  counts: { perfect: number; great: number; ok: number; miss: number };
}

export const BASE_POINTS: Record<Grade, number> = {
  perfect: 300,
  great: 200,
  ok: 100,
  miss: 0,
};

export function createScoreState(): ScoreState {
  return {
    score: 0,
    combo: 0,
    maxCombo: 0,
    counts: { perfect: 0, great: 0, ok: 0, miss: 0 },
  };
}

/** Apply one judgment. Mutates (hot path). */
export function applyGrade(s: ScoreState, grade: Grade): void {
  s.counts[grade]++;
  if (grade === 'miss') {
    s.combo = 0;
    return;
  }
  s.score += Math.round(BASE_POINTS[grade] * (1 + Math.min(s.combo, 100) / 100));
  s.combo++;
  if (s.combo > s.maxCombo) s.maxCombo = s.combo;
}

/** Weighted accuracy in [0, 1]. 0 judgments → 1 (nothing to fail yet). */
export function accuracy(s: ScoreState): number {
  const total = s.counts.perfect + s.counts.great + s.counts.ok + s.counts.miss;
  if (total === 0) return 1;
  return (s.counts.perfect + (s.counts.great * 2) / 3 + s.counts.ok / 3) / total;
}

export function letterGrade(acc: number): 'S' | 'A' | 'B' | 'C' | 'D' {
  if (acc >= 0.95) return 'S';
  if (acc >= 0.9) return 'A';
  if (acc >= 0.8) return 'B';
  if (acc >= 0.7) return 'C';
  return 'D';
}
```

- [ ] **Step 1: Write the failing tests**

`src/game/judge.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { TIMING_WINDOWS_MS, gradeForError } from './judge';

describe('gradeForError', () => {
  it('grades by absolute error with inclusive boundaries', () => {
    expect(gradeForError(0)).toBe('perfect');
    expect(gradeForError(40)).toBe('perfect');
    expect(gradeForError(-40)).toBe('perfect');
    expect(gradeForError(41)).toBe('great');
    expect(gradeForError(80)).toBe('great');
    expect(gradeForError(-80)).toBe('great');
    expect(gradeForError(81)).toBe('ok');
    expect(gradeForError(120)).toBe('ok');
    expect(gradeForError(-120)).toBe('ok');
  });

  it('returns null outside every window', () => {
    expect(gradeForError(121)).toBeNull();
    expect(gradeForError(-121)).toBeNull();
    expect(gradeForError(10_000)).toBeNull();
  });

  it('exposes the window constants', () => {
    expect(TIMING_WINDOWS_MS).toEqual({ perfect: 40, great: 80, ok: 120 });
  });
});
```

`src/game/scoring.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { accuracy, applyGrade, createScoreState, letterGrade } from './scoring';

describe('applyGrade', () => {
  it('scores with combo multiplier applied before increment', () => {
    const s = createScoreState();
    applyGrade(s, 'perfect'); // 300 * 1.00
    applyGrade(s, 'perfect'); // 300 * 1.01
    applyGrade(s, 'perfect'); // 300 * 1.02
    expect(s.score).toBe(300 + 303 + 306);
    expect(s.combo).toBe(3);
    expect(s.maxCombo).toBe(3);
  });

  it('caps the multiplier at combo 100', () => {
    const s = createScoreState();
    s.combo = 250;
    applyGrade(s, 'ok'); // 100 * 2.0
    expect(s.score).toBe(200);
  });

  it('miss resets combo, keeps maxCombo, adds no score', () => {
    const s = createScoreState();
    applyGrade(s, 'great');
    applyGrade(s, 'great');
    applyGrade(s, 'miss');
    expect(s.combo).toBe(0);
    expect(s.maxCombo).toBe(2);
    expect(s.score).toBe(200 + 202);
    expect(s.counts.miss).toBe(1);
  });
});

describe('accuracy', () => {
  it('weights perfect 1, great 2/3, ok 1/3, miss 0', () => {
    const s = createScoreState();
    applyGrade(s, 'perfect');
    applyGrade(s, 'perfect');
    applyGrade(s, 'great');
    applyGrade(s, 'ok');
    applyGrade(s, 'miss');
    expect(accuracy(s)).toBeCloseTo((2 + 2 / 3 + 1 / 3) / 5, 10);
  });

  it('is 1 with no judgments', () => {
    expect(accuracy(createScoreState())).toBe(1);
  });
});

describe('letterGrade', () => {
  it('maps accuracy to letters at documented boundaries', () => {
    expect(letterGrade(1)).toBe('S');
    expect(letterGrade(0.95)).toBe('S');
    expect(letterGrade(0.949)).toBe('A');
    expect(letterGrade(0.9)).toBe('A');
    expect(letterGrade(0.899)).toBe('B');
    expect(letterGrade(0.8)).toBe('B');
    expect(letterGrade(0.799)).toBe('C');
    expect(letterGrade(0.7)).toBe('C');
    expect(letterGrade(0.699)).toBe('D');
    expect(letterGrade(0)).toBe('D');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run src/game/judge.test.ts src/game/scoring.test.ts`
Expected: FAIL — modules not found.

- [ ] **Step 3: Implement** the three files exactly as given above.

- [ ] **Step 4: Run tests and gates**

Run: `pnpm test && pnpm typecheck`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/core/types.ts src/game/judge.ts src/game/scoring.ts src/game/judge.test.ts src/game/scoring.test.ts
git commit -m "feat: game domain types, judgment windows, scoring"
```

---

### Task 2: GameClock (`core/clock.ts`)

**Files:**
- Create: `src/core/clock.ts`
- Test: `src/core/clock.test.ts`

**Interfaces:**
- Consumes: nothing new
- Produces:

```ts
// src/core/clock.ts
/** Injected time sources — production passes the real AudioContext/performance. */
export interface ClockSources {
  /** audioCtx.currentTime, seconds. */
  ctxTime(): number;
  /** performance.now(), ms. */
  perfNow(): number;
  /** audioCtx.getOutputTimestamp() when available. May return undefined or partial. */
  outputTimestamp?: () => { contextTime?: number; performanceTime?: number } | undefined;
}

export interface GameClock {
  /** Current song time in seconds, including the user offset. */
  now(): number;
  /** Convert a performance.now()-timeline timestamp (ms, e.g. event.timeStamp) to song seconds. */
  songTimeFromPerf(tPerfMs: number): number;
  /** Re-measure the perf↔ctx clock mapping (drift is real). Also runs automatically. */
  resync(): void;
  dispose(): void;
}

export function createGameClock(
  sources: ClockSources,
  songStartCtxTime: number,
  userOffsetMs: number,
  resyncIntervalMs?: number, // default 5000
): GameClock;

/** Convenience: real sources from an AudioContext. */
export function realClockSources(ctx: AudioContext): ClockSources;
```

**Behavior spec:**

1. The clock maintains `perfToCtxMs` — the offset such that `ctxTimeMs ≈ perfTimeMs + perfToCtxMs`.
2. `resync()` computes it: if `sources.outputTimestamp` exists and returns an object where BOTH `contextTime` and `performanceTime` are finite numbers AND they are not both exactly 0 (browsers return an all-zero sentinel before playback starts), use `contextTime * 1000 − performanceTime`. Otherwise fall back to paired reads: `ctxTime() * 1000 − perfNow()`.
3. `resync()` is called once at construction, and automatically every `resyncIntervalMs` (default 5000) via `setInterval`; `dispose()` clears the interval. Guard the interval callback so a throw in sources can't produce an unhandled error loop (wrap in try/catch; keep the previous mapping on failure).
4. `now()` = `ctxTime() − songStartCtxTime + userOffsetMs / 1000`.
5. `songTimeFromPerf(tPerfMs)` = `(tPerfMs + perfToCtxMs) / 1000 − songStartCtxTime + userOffsetMs / 1000` using the mapping from the LAST resync (not a fresh read — that's the point: input timestamps are converted through the sampled mapping).
6. `realClockSources(ctx)`: `ctxTime: () => ctx.currentTime`, `perfNow: () => performance.now()`, `outputTimestamp: () => ctx.getOutputTimestamp?.()`.

- [ ] **Step 1: Write the failing tests**

`src/core/clock.test.ts`:
```ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGameClock, type ClockSources } from './clock';

function fakeSources() {
  const state = {
    ctx: 0,
    perf: 0,
    output: undefined as { contextTime?: number; performanceTime?: number } | undefined,
  };
  const sources: ClockSources = {
    ctxTime: () => state.ctx,
    perfNow: () => state.perf,
    outputTimestamp: () => state.output,
  };
  return { state, sources };
}

describe('createGameClock', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('now() is ctx time minus song start plus user offset', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10;
    const clock = createGameClock(sources, 8, -20);
    expect(clock.now()).toBeCloseTo(10 - 8 - 0.02, 10);
    clock.dispose();
  });

  it('converts perf timestamps through the paired-read mapping', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10; // 10_000 ms
    state.perf = 5_000; // mapping: +5_000 ms
    const clock = createGameClock(sources, 8, 0);
    expect(clock.songTimeFromPerf(5_100)).toBeCloseTo(10.1 - 8, 10);
    clock.dispose();
  });

  it('prefers getOutputTimestamp when both fields are finite', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10;
    state.perf = 5_000;
    state.output = { contextTime: 9.9, performanceTime: 5_000 }; // mapping +4_900
    const clock = createGameClock(sources, 8, 0);
    expect(clock.songTimeFromPerf(5_100)).toBeCloseTo(10.0 - 8, 10);
    clock.dispose();
  });

  it('falls back to paired reads when outputTimestamp is partial', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10;
    state.perf = 5_000;
    state.output = { contextTime: 9.9 }; // missing performanceTime
    const clock = createGameClock(sources, 8, 0);
    expect(clock.songTimeFromPerf(5_100)).toBeCloseTo(10.1 - 8, 10);
    clock.dispose();
  });

  it('uses the stale mapping until resync, then the fresh one', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10;
    state.perf = 5_000;
    const clock = createGameClock(sources, 8, 0); // mapping +5_000
    // clocks drift: ctx runs 50ms ahead of the old mapping
    state.ctx = 20.05;
    state.perf = 15_000;
    expect(clock.songTimeFromPerf(15_000)).toBeCloseTo(20.0 - 8, 10); // stale
    clock.resync(); // mapping +5_050
    expect(clock.songTimeFromPerf(15_000)).toBeCloseTo(20.05 - 8, 10);
    clock.dispose();
  });

  it('auto-resyncs on the interval and stops after dispose', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10;
    state.perf = 5_000;
    const clock = createGameClock(sources, 8, 0, 5_000);
    state.ctx = 20.05;
    state.perf = 15_000;
    vi.advanceTimersByTime(5_000);
    expect(clock.songTimeFromPerf(15_000)).toBeCloseTo(20.05 - 8, 10);
    clock.dispose();
    state.ctx = 30.5;
    state.perf = 25_000;
    vi.advanceTimersByTime(60_000);
    expect(clock.songTimeFromPerf(25_000)).toBeCloseTo(30.05 - 8, 10); // mapping unchanged
  });

  it('applies user offset to converted input timestamps too', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10;
    state.perf = 5_000;
    const clock = createGameClock(sources, 8, 30);
    expect(clock.songTimeFromPerf(5_000)).toBeCloseTo(10 - 8 + 0.03, 10);
    clock.dispose();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run src/core/clock.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `src/core/clock.ts` per the behavior spec**

Straightforward closure over `perfToCtxMs`; `realClockSources` is 5 lines; keep the whole file under ~80 lines.

- [ ] **Step 4: Run tests and gates**

Run: `pnpm test && pnpm typecheck`
Expected: all pass, no fake-timer warnings.

- [ ] **Step 5: Commit**

```bash
git add src/core/clock.ts src/core/clock.test.ts
git commit -m "feat: AudioContext-based game clock with perf-timeline mapping and resync"
```

---

### Task 3: Input bus (`core/input.ts`)

**Files:**
- Create: `src/core/input.ts`
- Test: `src/core/input.test.ts` (jsdom)
- Modify: `package.json` (add `jsdom` devDependency — `pnpm add -D jsdom`)

**Interfaces:**
- Consumes: nothing new
- Produces:

```ts
// src/core/input.ts
export interface KeyEvent {
  /** KeyboardEvent.key: 'a', '{', ' ', 'Enter', 'Tab'. */
  key: string;
  /** event.timeStamp — performance.now() timeline, ms. */
  tPerfMs: number;
  isDown: boolean;
}

/** True for keys the game consumes: single chars, Enter, Tab. */
export function isGameKey(key: string): boolean;

export interface InputBus {
  subscribe(fn: (e: KeyEvent) => void): () => void;
  /** Add window listeners; returns detach. Detach is idempotent. */
  attach(): () => void;
}

export function createInput(): InputBus;
```

**Behavior spec:**

1. `isGameKey(key)`: `key.length === 1 || key === 'Enter' || key === 'Tab'`.
2. `attach()` adds `keydown` and `keyup` listeners on `window`.
3. `keydown` handling: return immediately when `event.repeat` or `event.isComposing`; return when `event.ctrlKey || event.metaKey || event.altKey` (browser/OS shortcuts pass through); return when `!isGameKey(event.key)`. Otherwise `event.preventDefault()` and emit `{ key: event.key, tPerfMs: event.timeStamp, isDown: true }` to all subscribers.
4. `keyup` handling: same filters minus `repeat` (keyup never repeats); `preventDefault()` and emit with `isDown: false`. (Keyups feed Phase 2 holds; emitting them now keeps this file finished.)
5. `subscribe` returns an unsubscribe function; emission iterates a snapshot so unsubscribing during dispatch is safe.
6. No game logic in this module — it never inspects the queue or notes.

- [ ] **Step 1: Write the failing tests**

`src/core/input.test.ts`:
```ts
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createInput, isGameKey, type KeyEvent } from './input';

function press(key: string, init: KeyboardEventInit = {}, type = 'keydown') {
  const ev = new KeyboardEvent(type, { key, cancelable: true, ...init });
  window.dispatchEvent(ev);
  return ev;
}

describe('isGameKey', () => {
  it('accepts single chars, Enter, Tab; rejects the rest', () => {
    expect(isGameKey('a')).toBe(true);
    expect(isGameKey('{')).toBe(true);
    expect(isGameKey(' ')).toBe(true);
    expect(isGameKey('Enter')).toBe(true);
    expect(isGameKey('Tab')).toBe(true);
    expect(isGameKey('Shift')).toBe(false);
    expect(isGameKey('Escape')).toBe(false);
    expect(isGameKey('F5')).toBe(false);
    expect(isGameKey('ArrowLeft')).toBe(false);
  });
});

describe('createInput', () => {
  let detach: (() => void) | null = null;
  afterEach(() => {
    detach?.();
    detach = null;
  });

  function collect() {
    const bus = createInput();
    const events: KeyEvent[] = [];
    bus.subscribe((e) => events.push(e));
    detach = bus.attach();
    return events;
  }

  it('emits keydown and keyup with key, timestamp, direction', () => {
    const events = collect();
    press('a');
    press('a', {}, 'keyup');
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ key: 'a', isDown: true });
    expect(events[1]).toMatchObject({ key: 'a', isDown: false });
    expect(typeof events[0].tPerfMs).toBe('number');
  });

  it('prevents default on handled keys', () => {
    collect();
    expect(press('Tab').defaultPrevented).toBe(true);
    expect(press(' ').defaultPrevented).toBe(true);
    expect(press('Enter').defaultPrevented).toBe(true);
    expect(press('/').defaultPrevented).toBe(true);
  });

  it('ignores repeats, composition, modifier combos, non-game keys', () => {
    const events = collect();
    press('a', { repeat: true });
    press('a', { isComposing: true } as KeyboardEventInit);
    press('r', { ctrlKey: true });
    press('a', { metaKey: true });
    press('a', { altKey: true });
    press('Shift');
    press('Escape');
    expect(events).toHaveLength(0);
    expect(press('r', { ctrlKey: true }).defaultPrevented).toBe(false);
  });

  it('shifted chars emit normally (shift chords work by event.key)', () => {
    const events = collect();
    press('{', { shiftKey: true });
    expect(events).toEqual([expect.objectContaining({ key: '{', isDown: true })]);
  });

  it('unsubscribe stops delivery; detach is idempotent', () => {
    const bus = createInput();
    const events: KeyEvent[] = [];
    const unsub = bus.subscribe((e) => events.push(e));
    detach = bus.attach();
    press('a');
    unsub();
    press('b');
    expect(events).toHaveLength(1);
    detach();
    detach();
    press('c'); // no listener anymore — and no throw
    expect(events).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run src/core/input.test.ts`
Expected: FAIL — module not found. (If jsdom is missing, `pnpm add -D jsdom` first; the `@vitest-environment jsdom` pragma scopes it to this file.)

- [ ] **Step 3: Implement `src/core/input.ts` per the behavior spec**

- [ ] **Step 4: Run tests and gates**

Run: `pnpm test && pnpm typecheck`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/core/input.ts src/core/input.test.ts package.json pnpm-lock.yaml
git commit -m "feat: window key capture bus with game-key filtering"
```

---

### Task 4: Scheduler (`game/scheduler.ts`)

**Files:**
- Create: `src/game/scheduler.ts`
- Test: `src/game/scheduler.test.ts` (simulation bots — this is the timing-logic regression net)

**Interfaces:**
- Consumes: `Note`, `Judgment`, `Grade`, `CharCell` (types); `gradeForError`, `TIMING_WINDOWS_MS` (judge)
- Produces:

```ts
// src/game/scheduler.ts
import type { CharCell, Judgment, Note } from '../core/types';

export interface SchedulerCallbacks {
  /** Every resolved note, in order: hit grades and misses (wrong key or expiry). */
  onJudgment(judgment: Judgment, cell: CharCell): void;
  /** Fired exactly once, when the last pairable note has resolved. */
  onComplete(): void;
}

export interface NoteView {
  note: Note;
  cell: CharCell;
}

export interface Scheduler {
  /** Feed one key event already converted to song time (seconds). Keyups ignored in Phase 1. */
  handleKey(e: { key: string; tSong: number; isDown: boolean }): void;
  /** Advance to the current song time: expire overdue notes as misses. Call every frame. */
  advanceTo(tSong: number): void;
  /** Unresolved notes with time in [tFrom, tTo], with their paired cells, ascending. For the overlay. */
  visible(tFrom: number, tTo: number): NoteView[];
  /** Queue position: index of the cell the NEXT judgment will consume (=== resolved count). */
  readonly nextCellIndex: number;
  readonly complete: boolean;
}

export function createScheduler(
  notes: Note[],
  cells: CharCell[],
  callbacks: SchedulerCallbacks,
): Scheduler;
```

**Behavior spec (the core design contract — implement exactly):**

1. **Pairing:** only the first `n = min(notes.length, cells.length)` notes are playable; note `k` pairs with cell `k`. Notes beyond `n` are inert (never visible, never judged). When `n === 0`, `onComplete` fires on the first `advanceTo` call and `complete` is true from then on.
2. **Resolution order is strict:** the "front" note is the lowest-id unresolved playable note. Every judgment resolves the front note (and consumes its cell). `nextCellIndex` === number of resolved notes.
3. **Window:** front note is active at song time `t` iff `|t − note.time| ≤ 0.120` (`TIMING_WINDOWS_MS.ok / 1000` — derive it, don't restate the number).
4. `handleKey` (keydowns only — ignore `isDown === false`):
   - If complete, or the front note's window hasn't opened (`t < note.time − 0.120`): ignore silently (no ghost-tap penalty in v1).
   - If the window is open and `e.key === cell.key`: judgment with `grade = gradeForError((t − note.time) * 1000)` — the window check guarantees non-null — and `errorMs` = that signed value.
   - If the window is open and `e.key !== cell.key`: judgment with `grade: 'miss'`, `errorMs` = the signed value (the press existed; record when).
   - (A `t` past the window can't reach `handleKey` in practice because `advanceTo` runs each frame first, but handle it anyway: treat as expiry — see rule 5 — for robustness.)
5. `advanceTo(t)`: while the front note exists and `note.time + 0.120 < t`: resolve it as `grade: 'miss'`, `errorMs: null`. Then, if all playable notes are resolved and `onComplete` hasn't fired, fire it (once).
6. Every resolution calls `onJudgment(judgment, cell)` BEFORE `onComplete` can fire in the same call.
7. `visible(tFrom, tTo)`: unresolved playable notes with `time` in `[tFrom, tTo]`, ascending, paired with cells. Must be O(window) not O(all notes) per call — keep a moving start index (notes are sorted; resolution is in order).
8. No timers, no clock reads, no DOM in this module — time comes in through parameters (that's what makes the simulation tests possible).

- [ ] **Step 1: Write the failing tests**

`src/game/scheduler.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { buildQueue } from './queue';
import { createScheduler, type Scheduler } from './scheduler';
import type { CharCell, Judgment, Note } from '../core/types';

function tap(id: number, time: number, accent = false): Note {
  return { id, kind: 'tap', time, duration: 0, accent };
}

function harness(notes: Note[], code: string) {
  const queue = buildQueue(code);
  const judgments: Judgment[] = [];
  const cellsSeen: CharCell[] = [];
  let completeCount = 0;
  const scheduler = createScheduler(notes, queue.cells, {
    onJudgment: (j, cell) => {
      judgments.push(j);
      cellsSeen.push(cell);
    },
    onComplete: () => completeCount++,
  });
  return { queue, judgments, cellsSeen, scheduler, completes: () => completeCount };
}

function play(s: Scheduler, key: string, tSong: number) {
  s.advanceTo(tSong);
  s.handleKey({ key, tSong, isDown: true });
}

describe('scheduler: bots', () => {
  const NOTES = [tap(0, 1), tap(1, 2), tap(2, 3)];

  it('perfect bot: all perfect, complete once', () => {
    const h = harness(NOTES, 'abc');
    play(h.scheduler, 'a', 1);
    play(h.scheduler, 'b', 2);
    play(h.scheduler, 'c', 3);
    expect(h.judgments.map((j) => j.grade)).toEqual(['perfect', 'perfect', 'perfect']);
    expect(h.judgments.map((j) => j.errorMs)).toEqual([0, 0, 0]);
    expect(h.completes()).toBe(1);
    expect(h.scheduler.complete).toBe(true);
    expect(h.cellsSeen.map((c) => c.key)).toEqual(['a', 'b', 'c']);
  });

  it('late bot (+100ms): all ok with signed error', () => {
    const h = harness(NOTES, 'abc');
    for (const [k, t] of [['a', 1.1], ['b', 2.1], ['c', 3.1]] as const) {
      play(h.scheduler, k, t);
    }
    expect(h.judgments.map((j) => j.grade)).toEqual(['ok', 'ok', 'ok']);
    expect(h.judgments[0].errorMs).toBeCloseTo(100, 6);
  });

  it('early bot (-60ms): all great', () => {
    const h = harness(NOTES, 'abc');
    for (const [k, t] of [['a', 0.94], ['b', 1.94], ['c', 2.94]] as const) {
      play(h.scheduler, k, t);
    }
    expect(h.judgments.map((j) => j.grade)).toEqual(['great', 'great', 'great']);
    expect(h.judgments[0].errorMs).toBeCloseTo(-60, 6);
  });

  it('no-input bot: advanceTo expires everything as miss with null error', () => {
    const h = harness(NOTES, 'abc');
    h.scheduler.advanceTo(10);
    expect(h.judgments.map((j) => j.grade)).toEqual(['miss', 'miss', 'miss']);
    expect(h.judgments.every((j) => j.errorMs === null)).toBe(true);
    expect(h.completes()).toBe(1);
  });

  it('chaotic bot: wrong key inside window consumes as miss', () => {
    const h = harness(NOTES, 'abc');
    play(h.scheduler, 'x', 1.02);
    expect(h.judgments).toEqual([
      expect.objectContaining({ noteId: 0, cellIndex: 0, grade: 'miss' }),
    ]);
    expect(h.judgments[0].errorMs).toBeCloseTo(20, 6);
    // next note unaffected
    play(h.scheduler, 'b', 2);
    expect(h.judgments[1].grade).toBe('perfect');
  });
});

describe('scheduler: windows and ordering', () => {
  it('ignores presses before the window opens', () => {
    const h = harness([tap(0, 1)], 'a');
    play(h.scheduler, 'a', 0.5);
    expect(h.judgments).toHaveLength(0);
    play(h.scheduler, 'a', 0.88); // window opens at 0.88
    expect(h.judgments).toHaveLength(1);
    expect(h.judgments[0].grade).toBe('ok');
  });

  it('window boundaries are inclusive', () => {
    const h = harness([tap(0, 1), tap(1, 2)], 'ab');
    play(h.scheduler, 'a', 1.12);
    expect(h.judgments[0].grade).toBe('ok');
    h.scheduler.advanceTo(2.121); // 2.120 is still hittable; 2.121 is not
    expect(h.judgments[1].grade).toBe('miss');
  });

  it('two notes 165ms apart resolve in order', () => {
    const h = harness([tap(0, 1), tap(1, 1.165)], 'ab');
    play(h.scheduler, 'a', 1.1); // +100ms on front note
    play(h.scheduler, 'b', 1.165);
    expect(h.judgments.map((j) => [j.noteId, j.grade])).toEqual([
      [0, 'ok'],
      [1, 'perfect'],
    ]);
  });

  it('second press in the same window is ignored (front already resolved)', () => {
    const h = harness([tap(0, 1), tap(1, 5)], 'ab');
    play(h.scheduler, 'a', 1);
    play(h.scheduler, 'a', 1.05); // note 1 window far away
    expect(h.judgments).toHaveLength(1);
  });

  it('keyups are ignored in phase 1', () => {
    const h = harness([tap(0, 1)], 'a');
    h.scheduler.advanceTo(1);
    h.scheduler.handleKey({ key: 'a', tSong: 1, isDown: false });
    expect(h.judgments).toHaveLength(0);
  });
});

describe('scheduler: pairing and completion', () => {
  it('more notes than cells: extra notes are inert', () => {
    const h = harness([tap(0, 1), tap(1, 2), tap(2, 3)], 'ab');
    play(h.scheduler, 'a', 1);
    play(h.scheduler, 'b', 2);
    expect(h.completes()).toBe(1);
    h.scheduler.advanceTo(10);
    expect(h.judgments).toHaveLength(2);
    expect(h.scheduler.visible(0, 10)).toHaveLength(0);
  });

  it('more cells than notes: completes when notes exhaust', () => {
    const h = harness([tap(0, 1)], 'abc');
    play(h.scheduler, 'a', 1);
    expect(h.completes()).toBe(1);
    expect(h.scheduler.nextCellIndex).toBe(1);
  });

  it('empty pairing completes on first advance', () => {
    const h = harness([], 'abc');
    h.scheduler.advanceTo(0);
    expect(h.completes()).toBe(1);
    expect(h.scheduler.complete).toBe(true);
  });

  it('nextCellIndex tracks resolved count', () => {
    const h = harness([tap(0, 1), tap(1, 2)], 'ab');
    expect(h.scheduler.nextCellIndex).toBe(0);
    play(h.scheduler, 'a', 1);
    expect(h.scheduler.nextCellIndex).toBe(1);
    h.scheduler.advanceTo(10);
    expect(h.scheduler.nextCellIndex).toBe(2);
  });
});

describe('scheduler: visible()', () => {
  it('returns unresolved playable notes in range with their cells', () => {
    const h = harness([tap(0, 1), tap(1, 2), tap(2, 3)], 'abc');
    const views = h.scheduler.visible(0.5, 2.5);
    expect(views.map((v) => v.note.id)).toEqual([0, 1]);
    expect(views.map((v) => v.cell.key)).toEqual(['a', 'b']);
    play(h.scheduler, 'a', 1);
    expect(h.scheduler.visible(0.5, 2.5).map((v) => v.note.id)).toEqual([1]);
  });

  it('accent flag rides along for the overlay', () => {
    const h = harness([tap(0, 1, true)], 'a');
    expect(h.scheduler.visible(0, 2)[0].note.accent).toBe(true);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run src/game/scheduler.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `src/game/scheduler.ts` per the behavior spec**

Single closure holding `resolved` (count), `completeFired`, a `visibleStart` moving index; ~90 lines. Derive the window from `TIMING_WINDOWS_MS.ok / 1000`.

- [ ] **Step 4: Run tests and gates**

Run: `pnpm test && pnpm typecheck`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/game/scheduler.ts src/game/scheduler.test.ts
git commit -m "feat: note scheduler with ordered windows, miss expiry, queue pairing"
```

---

### Task 5: Settings and audio playback (`persistence/settings.ts`, `audio/playback.ts`)

**Files:**
- Create: `src/persistence/settings.ts`, `src/audio/playback.ts`
- Test: `src/persistence/settings.test.ts` (jsdom for localStorage)

**Interfaces:**
- Consumes: nothing new
- Produces:

```ts
// src/persistence/settings.ts
export interface Settings {
  /** Global input offset in ms; calibration wizard writes it in Phase 2. */
  userOffsetMs: number;
  /** 0..1 master volume. */
  volume: number;
  /** Overlay approach lookahead in seconds (visual only). */
  approachSec: number;
}

export const DEFAULT_SETTINGS: Settings = { userOffsetMs: 0, volume: 0.9, approachSec: 1.6 };

export function loadSettings(): Settings;
export function saveSettings(patch: Partial<Settings>): Settings;
```

Behavior: stored as JSON under localStorage key `codebeat.settings.v1`. `loadSettings` merges stored JSON over `DEFAULT_SETTINGS`; corrupt JSON, missing storage (throwing `localStorage`), wrong-typed fields → the default for that field (validate each field: finite number; clamp `volume` to [0,1] and `approachSec` to [0.5, 2.5]). `saveSettings` merges the patch over current, persists (ignore quota errors), returns the result.

```ts
// src/audio/playback.ts
export async function loadAudioBuffer(ctx: AudioContext, url: string): Promise<AudioBuffer>;
// fetch(url) → arrayBuffer → ctx.decodeAudioData. Throws Error with the URL in the message on any failure.

export interface Playback {
  /** AudioContext time at which audio sample 0 plays. now(=ctx.currentTime) − songStartCtxTime = song position. */
  readonly songStartCtxTime: number;
  readonly durationSec: number;
  stop(): void; // idempotent; also fires onEnded exactly once? NO — stop() suppresses onEnded (quit ≠ finished)
  onEnded(fn: () => void): void; // natural end of the buffer only
}

export function startPlayback(
  ctx: AudioContext,
  buffer: AudioBuffer,
  opts?: { leadInSec?: number; volume?: number },
): Playback;
```

Behavior: create `GainNode` (gain = volume ?? 1) → destination; `AudioBufferSourceNode` with the buffer, connected to gain; `start(ctx.currentTime + leadInSec)` (leadIn default 1.0 — gives the player a runway before the first note); `songStartCtxTime = ctx.currentTime + leadInSec` captured from the SAME `ctx.currentTime` read used for `start()` (read once into a local). `source.onended`: if not stopped via `stop()`, call every `onEnded` subscriber once. `stop()`: sets a flag, `source.stop()` (wrapped in try/catch — stopping twice throws), disconnects nodes; idempotent.

No unit tests for playback (Web Audio needs a browser; the Phase 1 e2e covers it). Settings get real tests.

- [ ] **Step 1: Write the failing settings tests**

`src/persistence/settings.test.ts`:
```ts
// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from './settings';

const KEY = 'codebeat.settings.v1';

describe('settings', () => {
  beforeEach(() => localStorage.clear());

  it('returns defaults when nothing stored', () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('round-trips a patch', () => {
    const s = saveSettings({ userOffsetMs: -35 });
    expect(s.userOffsetMs).toBe(-35);
    expect(loadSettings().userOffsetMs).toBe(-35);
    expect(loadSettings().volume).toBe(DEFAULT_SETTINGS.volume);
  });

  it('survives corrupt JSON', () => {
    localStorage.setItem(KEY, '{not json');
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('rejects wrong-typed and non-finite fields individually', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ userOffsetMs: 'late', volume: 0.5, approachSec: Infinity }),
    );
    const s = loadSettings();
    expect(s.userOffsetMs).toBe(DEFAULT_SETTINGS.userOffsetMs);
    expect(s.volume).toBe(0.5);
    expect(s.approachSec).toBe(DEFAULT_SETTINGS.approachSec);
  });

  it('clamps volume and approachSec to their ranges', () => {
    localStorage.setItem(KEY, JSON.stringify({ volume: 7, approachSec: 0.1 }));
    const s = loadSettings();
    expect(s.volume).toBe(1);
    expect(s.approachSec).toBe(0.5);
  });
});
```

- [ ] **Step 2: Run to verify failure, implement both modules, re-run**

Run: `pnpm vitest run src/persistence/settings.test.ts` (FAIL → implement → PASS)
Then: `pnpm test && pnpm typecheck && pnpm build`

- [ ] **Step 3: Commit**

```bash
git add src/persistence/settings.ts src/persistence/settings.test.ts src/audio/playback.ts
git commit -m "feat: localStorage settings and Web Audio playback"
```

---

### Task 6: Bundled track, hand-made beatmap, loader

**Files:**
- Create: `src/data/tracks/index.ts`, `src/data/tracks/loader.ts`, beatmap JSON `src/data/tracks/<trackId>.normal.json`
- Test: `src/data/tracks/loader.test.ts`
- Already present (added by the controller before this task): `public/tracks/<file>.mp3`, `public/tracks/LICENSE.md`, `scripts/chart-assist.mjs` output at `.superpowers/charting/<trackId>.analysis.json`

**IMPORTANT — controller-provided inputs:** The audio file, its license file, verified BPM/gridOffset, and the beatmap JSON content are provided by the controller in the dispatch prompt (they require listening/licensing judgment a subagent must not improvise). This task wires them in and builds the validated loader. Exact track metadata values come in the dispatch prompt; treat them as spec.

**Interfaces:**
- Consumes: `TrackMeta`, `Beatmap`, `Note`, `Difficulty` types (Task 1)
- Produces:

```ts
// src/data/tracks/index.ts
import type { TrackMeta } from '../../core/types';
export const BUNDLED_TRACKS: TrackMeta[]; // 1 entry in Phase 1
export function getBundledBeatmap(trackId: string, difficulty: Difficulty): Beatmap; // throws on unknown pair

// src/data/tracks/loader.ts
/** Raw JSON schema for beatmap files. */
export interface RawBeatmap {
  trackId: string;
  difficulty: string;
  notes: Array<{ t: number; d?: number; accent?: boolean }>;
}
export function parseBeatmap(raw: unknown): Beatmap;
```

**`parseBeatmap` validation (throw `Error` with a specific message on each):** not an object; missing/non-string `trackId`; `difficulty` not one of easy/normal/hard; `notes` not an array; a note with non-finite `t` or negative `t`; non-finite or negative `d`; notes not sorted ascending by `t`. Output notes get `id` = array index, `kind` = `d > 0 ? 'hold' : 'tap'`, `duration` = `d ?? 0`, `accent` = `raw.accent === true` (anything else → false). Beatmap JSON is imported statically (`import raw from './x.normal.json'`) and parsed once at module load in `index.ts`.

Tests: valid map parses (ids assigned, defaults applied); each validation rule throws (8 focused cases); the real bundled JSON file parses and has ≥ 60 notes, all taps, sorted, within `[0, durationSec]`.

- [ ] **Step 1: failing loader tests → Step 2: implement → Step 3: gates → Step 4: commit**

```bash
git add src/data/tracks/ public/tracks/
git commit -m "feat: bundled track, hand-made normal beatmap, validated loader"
```

---

### Task 7: Editor typewriter scroll + scroll lock

**Files:**
- Modify: `src/ui/editor.ts`

**Interfaces:**
- Consumes: existing editor wrapper internals (Task 3 of Phase 0)
- Produces — two methods ADDED to `EditorHandle`:

```ts
/** While set, smooth-scrolls each frame to keep this 0-based line vertically centered. null disables. */
setTypewriterLine(line: number | null): void;
/** Disable/enable user scrolling (wheel). Gameplay disables; menus re-enable. */
setUserScrollEnabled(enabled: boolean): void;
```

**Behavior spec:**

1. Typewriter scroll runs inside the existing rAF loop (keep ONE rAF pipeline in this file — extend the existing flush callback; the frame must now be scheduled when either decorations are dirty OR a typewriter line is set, and keep re-scheduling while typewriter mode is active).
2. Per frame with an active line: `target = editor.getTopForLineNumber(line + 1) − layoutHeight/2 + lineHeight/2` (clamp ≥ 0), `current = editor.getScrollTop()`, then `editor.setScrollTop(current + (target − current) * 0.12)`; snap exactly when `|target − current| < 0.5`.
3. Get `layoutHeight` from `editor.getLayoutInfo().height` and `lineHeight` from `editor.getOption(monaco.editor.EditorOption.lineHeight)`.
4. `setUserScrollEnabled(false)` → `editor.updateOptions({ scrollbar: { handleMouseWheel: false } })`; `true` restores it. (Keyboard scrolling is already impossible: readOnly and the window owns key events.)
5. Both methods respect the disposed guard.

No unit tests (browser-only); covered by the Phase 1 e2e (the active line stays centered while notes advance — asserted loosely there).

- [ ] **Step 1: Implement → Step 2: `pnpm typecheck && pnpm build` clean → Step 3: Commit**

```bash
git add src/ui/editor.ts
git commit -m "feat: typewriter auto-scroll and user-scroll lock in editor wrapper"
```

---

### Task 8: Canvas overlay (`ui/overlay.ts`)

**Files:**
- Create: `src/ui/overlay.ts`, `src/ui/overlay.css`

**Interfaces:**
- Consumes: `EditorHandle.editor` (Monaco instance: `getScrolledVisiblePosition`, `getOption` fontInfo), `Scheduler.visible`, `GameClock.now`, `Judgment`/`CharCell`/`NoteView` types
- Produces:

```ts
// src/ui/overlay.ts
import type * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import type { CharCell, Judgment } from '../core/types';
import type { NoteView } from '../game/scheduler';

export interface OverlayDeps {
  editor: monaco.editor.IStandaloneCodeEditor;
  /** Pull model: called once per frame. */
  visible(tFrom: number, tTo: number): NoteView[];
  now(): number;
  bpm: number;
  gridOffset: number;
  approachSec: number; // clamp to ≤ 2.5
}

export interface Overlay {
  start(): void;
  stop(): void;
  /** Push a resolved judgment for hit/miss FX at the cell. */
  pushJudgment(judgment: Judgment, cell: CharCell): void;
  /** Cell the beat-pulse rides on (the game cursor position). null hides it. */
  setPulseCell(cell: CharCell | null): void;
  dispose(): void;
}

export function createOverlay(container: HTMLElement, deps: OverlayDeps): Overlay;
```

**Implementation requirements:**

1. **Canvas setup:** create a `<canvas class="cb-overlay">` appended to `container` (which also holds the editor); CSS: absolute inset 0, `pointer-events: none`, `z-index: 10`. Each frame, if `container` client size or `devicePixelRatio` changed, resize the backing store (`canvas.width = cssWidth * dpr`) and `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)`.
2. **Char→pixel mapping** — single function, the only place this math lives:
   ```ts
   function cellRect(cell: CharCell): { x: number; y: number; w: number; h: number } | null
   ```
   Use `editor.getScrolledVisiblePosition({ lineNumber: cell.line + 1, column: cell.col + 1 })` (returns `{ top, left, height }` relative to the editor DOM, or null when off-screen → return null and skip drawing). Width: `charWidth * max(1, cell.isEnter ? 1 : min(cell.text.length, 4))` where `charWidth = editor.getOption(monaco.editor.EditorOption.fontInfo).typicalHalfwidthCharacterWidth`. Read fontInfo fresh each frame (cheap; auto-adapts to zoom/resize).
3. **Approach indicators:** for each `visible(now, now + approachSec)` view: progress `p = 1 − (note.time − now) / approachSec` in [0,1]. Draw a rounded-rect ring centered on the cell rect, scale `s = 1 + (1 − p) * 1.8` (starts 2.8×, locks at 1× exactly at hit time), `alpha = 0.25 + 0.75 * p`. Color: normal `#4fc1ff`; accent `#ffd25e` with `lineWidth` 3 instead of 2 and 1.15× the final size. After lock (note.time < now ≤ note.time + 0.120, still unresolved), keep drawing at scale 1 with full alpha (the "hit me now" state).
4. **Hit FX:** `pushJudgment` appends to an FX list with the judgment, cell rect at push time, and a 0.45s life. Per frame draw: expanding fading ring (radius grows 1→1.8×, alpha 1→0) colored by grade — perfect `#ffd700`, great `#4ec9b0`, ok `#9cdcfe`, miss `#f14c4c` — plus the grade text (`PERFECT`/`GREAT`/`OK`/`MISS`, 11px bold monospace, same color) floating up 14px over the life, anchored above the cell. Expired FX are pruned each frame.
5. **Beat pulse:** with `setPulseCell` set, compute beat phase `ph = ((now − gridOffset) mod beatLen) / beatLen` (`beatLen = 60 / bpm`); draw a soft outline around the pulse cell whose alpha eases `0.35 → 0.05` over the phase (sharp on the beat, fading after). Every 4th beat since `gridOffset` (downbeat), also stroke a 1px full-canvas-width line under the pulse cell's line at alpha `0.12 * (1 − ph)`.
6. **Loop:** `start()` begins a rAF loop (guard double-start); `stop()` cancels; `dispose()` stops and removes the canvas. Everything is drawn fresh each frame (clearRect). No DOM reads besides the editor APIs named above.
7. This module never judges anything and never mutates game state — pull `visible()`, draw, done.

`src/ui/overlay.css`:
```css
.cb-overlay { position: absolute; inset: 0; pointer-events: none; z-index: 10; }
```
(Import from overlay.ts. The container must be `position: relative` — Game screen's responsibility.)

No unit tests (canvas; covered by e2e screenshot smoke + the visual acceptance run).

- [ ] **Step 1: Implement → Step 2: `pnpm typecheck && pnpm build` clean → Step 3: Commit**

```bash
git add src/ui/overlay.ts src/ui/overlay.css
git commit -m "feat: canvas overlay with approach indicators, hit FX, beat pulse"
```

---

### Task 9: Session orchestration + screens (menu → play → results)

**Files:**
- Create: `src/game/session.ts`, `src/ui/screens/Menu.tsx`, `src/ui/screens/Game.tsx`, `src/ui/screens/Results.tsx`
- Modify: `src/ui/screens/App.tsx`, `src/style.css`
- Delete: `src/game/typethrough.ts`, `src/game/typethrough.test.ts` (superseded — the scheduler owns key consumption now; keep `src/data/snippets/phase0.ts`)
- Test: `src/game/session.test.ts` (result assembly only — see below)

**Interfaces:**
- Consumes: everything above
- Produces:

```ts
// src/game/session.ts
import type { Beatmap, CharCell, Grade, Judgment, TrackMeta } from '../core/types';
import type { ScoreState } from './scoring';

export interface SessionResult {
  score: ScoreState;
  accuracy: number;          // 0..1
  letter: 'S' | 'A' | 'B' | 'C' | 'D';
  effectiveWpm: number;      // correct chars / 5, per minute of elapsed song time
  elapsedSec: number;
  quit: boolean;             // true when the player quit early
}

export interface HudState {
  score: number;
  combo: number;
  accuracy: number;
  progress: number;          // 0..1 of track duration
}

export interface SessionDeps {
  container: HTMLElement;    // hosts editor + overlay (position: relative)
  trackMeta: TrackMeta;
  beatmap: Beatmap;
  snippetCode: string;
  snippetLang: string;
  onHud(hud: HudState): void;        // ≤ ~10Hz, not per frame
  onFinish(result: SessionResult): void;
}

export interface SessionHandle {
  /** Loads audio, builds everything, starts playback + loops. Rejects on load failure. */
  start(): Promise<void>;
  /** Early quit: stops audio/loops, fires onFinish with quit: true. */
  quit(): void;
  /** Full teardown. Safe after finish or before start. */
  dispose(): void;
}

export function createSession(deps: SessionDeps): SessionHandle;

/** Pure: assemble a SessionResult from primitives (exported for tests). */
export function buildResult(
  score: ScoreState,
  correctChars: number,
  elapsedSec: number,
  quit: boolean,
): SessionResult;
```

**`start()` wiring order (spec):**

1. `new AudioContext()`; `await ctx.resume()` (autoplay policy — start() is called from a click); `loadAudioBuffer(ctx, trackMeta.audioUrl)`.
2. `buildQueue(snippetCode)` → `createEditor(container, { code, lang })`; `editor.setUserScrollEnabled(false)`.
3. `startPlayback(ctx, buffer, { leadInSec: 1, volume: settings.volume })` → `createGameClock(realClockSources(ctx), playback.songStartCtxTime, settings.userOffsetMs)`.
4. `createScheduler(beatmap.notes, queue.cells, callbacks)`; `createOverlay(container, { editor: editorHandle.editor, visible: scheduler.visible, now: clock.now, bpm, gridOffset, approachSec: settings.approachSec })`; `overlay.start()`.
5. `createInput()`; subscribe → `scheduler.handleKey({ key, tSong: clock.songTimeFromPerf(e.tPerfMs), isDown: e.isDown })`; `attach()`.
6. Game loop (single rAF, this is the only one besides overlay's): each frame `scheduler.advanceTo(clock.now())`; throttle HUD emission to every 100ms of wall time.
7. `onJudgment(j, cell)` (define `nextCell = queue.cells[scheduler.nextCellIndex]`, undefined when exhausted): `applyGrade(scoreState, j.grade)`; miss → `editorHandle.markMiss(cell)`; always `editorHandle.revealUpTo(cell.endOffset)` (sync-mode: char consumed regardless); track `correctChars += grade !== 'miss' ? cell.text.length : 0`; `editorHandle.setCursor(nextCell ?? null)`; `overlay.setPulseCell(nextCell ?? null)`; `overlay.pushJudgment(j, cell)`; `editorHandle.setTypewriterLine(nextCell?.line ?? cell.line)`.
8. Finish paths — all converge on one internal `finish(quit: boolean)` that is idempotent: (a) `scheduler.onComplete` → finish(false); (b) `playback.onEnded` → finish(false); (c) `quit()` → finish(true). `finish` computes `elapsedSec = min(clock.now(), durationSec)` clamped ≥ 0, stops playback, detaches input, stops/disposes overlay + editor + clock, then `onFinish(buildResult(...))`.
9. `buildResult`: `accuracy`/`letterGrade` from scoring; `effectiveWpm = elapsedSec > 0 ? (correctChars / 5) / (elapsedSec / 60) : 0`, rounded to 1 decimal.
10. Initial cursor/pulse/typewriter target: cell 0 before the first judgment.

**Screens (React, chrome only):**

- `App.tsx`: `useState<'menu' | { screen: 'game' } | { screen: 'results'; result: SessionResult }>`; renders the matching screen; passes callbacks down. No game imports besides types.
- `Menu.tsx`: title "CodeBeat", the track card (title, artist, license line sourced from `BUNDLED_TRACKS[0]`), snippet name, a "your audio never leaves your device" footnote, and a Play button (`onPlay()` prop).
- `Game.tsx`: owns the session lifecycle in a `useEffect` (create on mount with a `position: relative` container div + HUD state via `onHud`; `quit`/`dispose` on unmount); renders the container, a corner HUD (score, combo ×, accuracy %), a bottom progress bar (width = `progress * 100%`), and a Quit button calling `session.quit()`. Session `onFinish` → `props.onFinish(result)`. Handle `start()` rejection: render an error state with a "Back" button (don't crash).
- `Results.tsx`: letter grade (large), accuracy %, score, max combo, per-judgment counts, effective WPM, elapsed time, and "Play again" → menu. Show "(quit early)" when `result.quit`.
- `style.css`: additive rules for `.hud`, `.progress-bar`, `.menu`, `.results` — dark theme consistent with Phase 0 (background `#1e1e1e`, accent `#4fc1ff`). Keep it minimal and readable; no CSS framework.

**Session test (`src/game/session.test.ts`)** — only the pure part; the wired session is e2e territory:
```ts
import { describe, expect, it } from 'vitest';
import { buildResult } from './session';
import { createScoreState, applyGrade } from './scoring';

describe('buildResult', () => {
  it('assembles letter, accuracy, wpm', () => {
    const s = createScoreState();
    for (let i = 0; i < 10; i++) applyGrade(s, 'perfect');
    const r = buildResult(s, 50, 60, false);
    expect(r.letter).toBe('S');
    expect(r.accuracy).toBe(1);
    expect(r.effectiveWpm).toBe(10); // 50 chars = 10 words in 1 min
    expect(r.quit).toBe(false);
  });

  it('zero elapsed → zero wpm, no division blowup', () => {
    const r = buildResult(createScoreState(), 0, 0, true);
    expect(r.effectiveWpm).toBe(0);
    expect(r.quit).toBe(true);
  });
});
```

- [ ] **Step 1: failing test → Step 2: implement session + screens + deletions → Step 3: `pnpm test && pnpm typecheck && pnpm build` → Step 4: Commit**

```bash
git add -A
git commit -m "feat: full game loop — session orchestration, menu/game/results screens"
```

---

### Task 10: Phase 1 e2e — full loop in a real browser

**Files:**
- Modify: `playwright.config.ts` (launch args), `e2e/typethrough.spec.ts` → DELETE (its subject module is gone)
- Create: `e2e/gameloop.spec.ts`

**Interfaces:**
- Consumes: the built app; bundled track (real audio fetched + decoded in the test browser)
- Produces: regression net for the full loop.

**Config change:** add to the config's `use`: `launchOptions: { args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] }` (audio pipeline runs, no sound in CI).

**`e2e/gameloop.spec.ts` spec — three tests:**

1. **Menu renders:** track title + artist visible; license text present; Play button enabled; privacy footnote text present.
2. **No-input run reaches results with all misses:** click Play; expect the Monaco editor to appear; expect `.cb-overlay` canvas present; wait (up to `gridOffset + 15s`) for the HUD to show misses accumulating — assert via the accuracy dropping below 100% and combo staying 0; click Quit; results screen shows letter `D`, "(quit early)" marker, miss count > 0.
3. **Typing the first chars produces non-miss judgments:** click Play; read the first expected chars — the snippet starts `function binarySearch…`; poll the HUD: when the first approach window arrives, type plausibly (the test can't hit 40ms windows reliably — instead assert the mechanic, not the grade: dispatch the CORRECT first key repeatedly at 150ms intervals from just before the first note's time until score > 0 OR 5s pass; assert score > 0 eventually — a correct key inside ±120ms will land given 150ms spacing < 240ms window width). Then quit.

Keep each test independent (fresh page). Generous timeouts (audio decode in CI). If `getOutputTimestamp` isn't available headless, the clock's paired-read fallback covers it — no test change needed.

- [ ] **Step 1: implement → Step 2: `pnpm test:e2e` green locally → Step 3: Commit**

```bash
git add playwright.config.ts e2e/
git commit -m "test: full-loop gameplay e2e replacing phase-0 typethrough spec"
```

---

## Acceptance (Phase 1 gate)

- `pnpm typecheck && pnpm test && pnpm test:e2e && pnpm build` all green.
- Manual: `pnpm dev` → menu → play → approach indicators converge on upcoming chars, correct keys reveal them in color with FX and combo, wrong/missed keys turn chars red, active line stays centered, song ends → results with plausible numbers.
- The fun-gate playtest itself is deferred to the user (decision 2026-07-10): continuous build, feedback loop afterwards.
