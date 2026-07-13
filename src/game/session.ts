import type {
  Beatmap,
  CharCell,
  Difficulty,
  Grade,
  Judgment,
  Note,
  Snippet,
  TrackMeta,
} from '../core/types';
import {
  accuracy,
  applyGrade,
  createScoreState,
  letterGrade,
  type ScoreState,
} from './scoring';
import { buildQueue } from './queue';
import { computeBeatPulse, type BeatPulse } from './beat';
import { createScheduler, type Scheduler } from './scheduler';
import { createEndlessCoordinator, type EndlessCoordinator } from './endless';
import { createGameClock, realClockSources, type GameClock } from '../core/clock';
import { createInput } from '../core/input';
import { loadAudioBuffer, startPlayback, type Playback } from '../audio/playback';
import { bestScore, saveScore, type ScoreRecord } from '../persistence/db';
import { loadSettings } from '../persistence/settings';
// UI modules (Monaco + canvas) are imported lazily inside start() so this
// module — and the pure buildResult test — stay loadable in a DOM-less
// environment (editor.ts touches `self` at module scope). autofit/theme are pure.
import { codeDims } from '../ui/autofit';
import { themeById } from '../ui/theme';
import type { AppendedBlock, EditorHandle } from '../ui/editor';
import type { Overlay } from '../ui/overlay';

export interface SessionResult {
  score: ScoreState;
  accuracy: number; // 0..1
  letter: 'S' | 'A' | 'B' | 'C' | 'D';
  effectiveWpm: number; // correct chars / 5, per minute of elapsed song time
  elapsedSec: number;
  quit: boolean; // true when the player quit early
  /** True for endless runs. Gates the aggregate stats + suppresses per-track PB. */
  endless: boolean;
  /** Songs whose playback started this run (1 for single mode). */
  songsPlayed: number;
  /** Snippets fully typed this run (0 for single mode). */
  snippetsCompleted: number;
}

export interface SessionFinish {
  result: SessionResult;
  trackId: string;
  difficulty: Difficulty;
  /** Track title for the share card. Endless runs report an aggregate ("N songs"). */
  trackTitle: string;
  /** Snippet title for the share card. Endless runs report an aggregate ("N snippets"). */
  snippetTitle: string;
  /** Best completed score captured before this run is persisted. */
  previousBest: number | null;
  /** Lets Results wait for the fire-and-forget write before reloading the best. */
  scoreSaved: Promise<number>;
  /**
   * True when this run's score write succeeded. Distinguishes "no prior best"
   * (previousBest null, persistence fine) from "persistence unavailable"
   * (previousBest also null) so the UI never celebrates a best it can't store.
   */
  persistenceOk: boolean;
}

export interface HudState {
  score: number;
  combo: number;
  accuracy: number;
  progress: number; // 0..1 of track duration
  /**
   * Most recent judgment for the fixed HUD grade slot (no floating labels
   * over code). `seq` increments per judgment so equal grades still re-pop.
   * 'early' is feedback for a press before the window opened (nothing judged).
   */
  lastJudgment: { grade: Grade | 'early'; seq: number } | null;
}

export interface SessionDeps {
  container: HTMLElement; // hosts editor + overlay (position: relative)
  trackMeta: TrackMeta;
  difficulty: Difficulty;
  beatmap: Beatmap;
  snippetId: string;
  snippetTitle: string;
  snippetCode: string;
  snippetLang: string;
  /** Single run (default) vs endless snippet-chaining + track-cycling session. */
  mode?: 'single' | 'endless';
  /** Endless only: next snippet in the stream, or null when the corpus is exhausted. */
  snippetProvider?: () => Snippet | null;
  /** Endless only: next track (audio + beatmap), or null when there is none. */
  trackProvider?: () => { meta: TrackMeta; beatmap: Beatmap } | null;
  onHud(hud: HudState): void; // ≤ ~10Hz, not per frame
  onFinish(finish: SessionFinish): void;
  /** Releases caller-owned session resources such as an uploaded object URL. */
  onDispose?(): void;
}

export interface SessionHandle {
  /** Loads audio, builds everything, starts playback + loops. Rejects on load failure. */
  start(): Promise<void>;
  /** Early quit: stops audio/loops, fires onFinish with quit: true. */
  quit(): void;
  /** Freeze audio + judging + visuals in place. No-op unless running. */
  pause(): void;
  /** Continue from the paused position. No-op unless paused. */
  resume(): void;
  readonly paused: boolean;
  /**
   * Current track's beat-grid pulse at the (audio-true) song position, for
   * the on-screen beat circle. null before the session is wired.
   */
  beat(): BeatPulse | null;
  /**
   * The CURRENT playback's visualization tap (spectrum ring). Endless mode
   * swaps playbacks per song — reading through this getter follows the swap.
   * null before wiring / after teardown.
   */
  analyser(): AnalyserNode | null;
  /** Full teardown. Safe after finish or before start. */
  dispose(): void;
}

const HUD_INTERVAL_MS = 100;
const LEAD_IN_SEC = 1;
/**
 * Endless runs use ONE fixed fit for the whole session (the corpus width
 * gate), forced through the windowed path — per-snippet refits made the
 * font jump between blocks, and a consistent size is what makes the glide
 * scrolling readable.
 */
const ENDLESS_FIT_DIMS = { maxCols: 76, lineCount: 10_000 };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Aggregate counters for an endless run; single runs use the defaults. */
export interface ResultAggregate {
  endless: boolean;
  songsPlayed: number;
  snippetsCompleted: number;
}

/** Pure: assemble a SessionResult from primitives (exported for tests). */
export function buildResult(
  score: ScoreState,
  correctChars: number,
  elapsedSec: number,
  quit: boolean,
  aggregate?: ResultAggregate,
): SessionResult {
  const acc = accuracy(score);
  const rawWpm = elapsedSec > 0 ? correctChars / 5 / (elapsedSec / 60) : 0;
  return {
    score,
    accuracy: acc,
    letter: letterGrade(acc),
    effectiveWpm: Math.round(rawWpm * 10) / 10,
    elapsedSec,
    quit,
    endless: aggregate?.endless ?? false,
    songsPlayed: aggregate?.songsPlayed ?? 1,
    snippetsCompleted: aggregate?.snippetsCompleted ?? 0,
  };
}

export function createSession(deps: SessionDeps): SessionHandle {
  const settings = loadSettings();
  const mode = deps.mode ?? 'single';
  const userOffsetSec = settings.userOffsetMs / 1000;
  const scoreState = createScoreState();
  // Captured when the run is created, so NEW BEST never races the write made
  // at finish time. bestScore itself resolves null if persistence is absent.
  const previousBestPromise = bestScore(deps.trackMeta.id, deps.difficulty).catch(
    () => null,
  );
  let correctChars = 0;

  let queueCells: CharCell[] = [];
  let ctx: AudioContext | null = null;
  let playback: Playback | null = null;
  let clock: GameClock | null = null;
  let scheduler: Scheduler | null = null;
  let overlay: Overlay | null = null;
  let editorHandle: EditorHandle | null = null;
  let detachInput: (() => void) | null = null;
  let coordinator: EndlessCoordinator | null = null;

  // Endless: the first song's audio-clock origin, so later songs anchor their
  // note times relative to the ongoing (single) game clock. `currentSongAnchor`
  // is the session-time position of the current song's sample 0.
  let firstSongStartCtxTime = 0;
  let currentSongAnchor = 0;
  let cycling = false; // guards the async track cycle against re-entry
  // Current track's grid (endless updates on cycle) — drives the beat circle.
  let currentBpm = deps.trackMeta.bpm;
  let currentGridOffset = deps.trackMeta.gridOffset;

  // Pause: ctx.suspend() freezes audio and ctx.currentTime, but the game
  // clock rides a perf→ctx mapping that keeps advancing on the perf side —
  // so while paused we freeze song time explicitly, gate input, and resync
  // the mapping after resume.
  let paused = false;
  let pausedRawSongTime = 0;

  let rafHandle: number | null = null;
  let lastHudEmit = 0;
  let lastJudgment: HudState['lastJudgment'] = null;
  let judgmentSeq = 0;

  // Endless: snippets appended to the document but not yet reached by the
  // player. When the cursor crosses into one, the view re-fits and re-centers
  // on it — the only scroll/resize moment, always at a judgment boundary.
  const pendingBlocks: AppendedBlock[] = [];

  /**
   * Re-center when the play cursor enters an appended snippet. The FONT never
   * changes (endless uses one fixed fit) — only the view glides to the block.
   */
  function focusBlockFor(cellLine: number | undefined): void {
    if (cellLine === undefined) return;
    let entered: AppendedBlock | null = null;
    while (pendingBlocks.length > 0 && cellLine >= pendingBlocks[0].startLine) {
      entered = pendingBlocks.shift()!;
    }
    if (entered !== null && entered.lineCount > 0) {
      editorHandle!.centerLines(entered.startLine, entered.lineCount);
    }
  }

  let running = false; // setup complete, loop live
  let finished = false; // finish() has fired
  let disposed = false; // dispose() called
  let startAborted = false; // quit()/dispose() reached during async start()
  let callerResourcesDisposed = false;

  function disposeCallerResources(): void {
    if (callerResourcesDisposed) return;
    callerResourcesDisposed = true;
    deps.onDispose?.();
  }

  function closeCtx(): void {
    if (ctx === null) return;
    const c = ctx;
    ctx = null;
    try {
      void c.close();
    } catch {
      // Already closed / never usable — nothing to do.
    }
  }

  function teardown(): void {
    if (rafHandle !== null) {
      cancelAnimationFrame(rafHandle);
      rafHandle = null;
    }
    playback?.stop();
    detachInput?.();
    detachInput = null;
    overlay?.stop();
    overlay?.dispose();
    overlay = null;
    editorHandle?.dispose();
    editorHandle = null;
    clock?.dispose();
    clock = null;
    scheduler = null;
    coordinator = null;
    playback = null;
  }

  /** Produced cell by global index — endless reads the coordinator's growing stream. */
  function cellAt(index: number): CharCell | undefined {
    return coordinator ? coordinator.cellAt(index) : queueCells[index];
  }

  /**
   * Offset-free song position for progress/elapsed display. The user offset
   * biases judgment timing only — it must not shift how far into the track
   * the player appears to be, so subtract it back out of the game clock.
   */
  function rawSongTime(): number {
    if (paused) return pausedRawSongTime;
    return clock === null ? 0 : clock.now() - userOffsetSec;
  }

  function emitHud(): void {
    if (clock === null) return;
    // `playback.durationSec` is the CURRENT song; `currentSongAnchor` is 0 in
    // single mode, so this reduces to the Phase 3 expression there.
    const durationSec = playback?.durationSec ?? deps.trackMeta.durationSec;
    const progress =
      durationSec > 0 ? clamp((rawSongTime() - currentSongAnchor) / durationSec, 0, 1) : 0;
    deps.onHud({
      score: scoreState.score,
      combo: scoreState.combo,
      accuracy: accuracy(scoreState),
      progress,
      lastJudgment,
    });
  }

  function frame(): void {
    if (finished || disposed) {
      rafHandle = null;
      return;
    }
    if (paused) {
      // Frozen: no expiry, no HUD churn — just keep the loop alive.
      rafHandle = requestAnimationFrame(frame);
      return;
    }
    scheduler!.advanceTo(clock!.now());
    // advanceTo can complete the chart, which fires finish() synchronously.
    if (finished || disposed) {
      rafHandle = null;
      return;
    }
    if (coordinator !== null) {
      // Top up the cell buffer, pair what it can, and refresh aggregate counts.
      coordinator.tick();
      // Nothing left to type and nothing left to add -> graceful finish.
      if (coordinator.drained) {
        finish(false);
        rafHandle = null;
        return;
      }
    }
    const nowWall = performance.now();
    if (nowWall - lastHudEmit >= HUD_INTERVAL_MS) {
      lastHudEmit = nowWall;
      emitHud();
    }
    rafHandle = requestAnimationFrame(frame);
  }

  function onJudgment(j: Judgment, cell: CharCell): void {
    const nextCell = cellAt(scheduler!.nextCellIndex); // undefined when exhausted
    applyGrade(scoreState, j.grade);
    if (j.grade === 'miss') editorHandle!.markMiss(cell);
    // Sync mode: the character is consumed regardless of hit or miss.
    editorHandle!.revealUpTo(cell.endOffset);
    correctChars += j.grade !== 'miss' ? cell.text.length : 0;
    editorHandle!.setCursor(nextCell ?? null);
    overlay!.pushJudgment(j, cell);
    lastJudgment = { grade: j.grade, seq: ++judgmentSeq };
    emitHud(); // grade feedback must not wait for the 10Hz tick
    focusBlockFor(nextCell?.line);
    // Coverage contract: the phase ends when the last character resolves —
    // never when the music happens to stop. Music that outlasts the code
    // fades under the transition.
    if (mode === 'single' && scheduler!.nextCellIndex >= queueCells.length) {
      playback?.fadeOut(1.2);
      finish(false);
    }
  }

  function onHoldStart(note: Note, cell: CharCell): void {
    // note.id === cell.index across the whole stream, so the next cell is +1.
    const nextCell = cellAt(note.id + 1) ?? null;
    editorHandle!.revealUpTo(cell.endOffset);
    editorHandle!.setCursor(nextCell);
    focusBlockFor(nextCell?.line);
  }

  function onStrayPress(cell: CharCell): void {
    overlay!.pushStray(cell);
    lastJudgment = { grade: 'early', seq: ++judgmentSeq };
    emitHud();
  }

  function scoreRecord(result: SessionResult): Omit<ScoreRecord, 'id'> {
    return {
      trackId: deps.trackMeta.id,
      difficulty: deps.difficulty,
      snippetId: deps.snippetId,
      score: result.score.score,
      accuracy: result.accuracy,
      letter: result.letter,
      maxCombo: result.score.maxCombo,
      counts: { ...result.score.counts },
      effectiveWpm: result.effectiveWpm,
      quit: result.quit,
      playedAt: Date.now(),
    };
  }

  /**
   * Titles for the share card. Single runs report the actual track/snippet;
   * endless runs span many of both, so they report the aggregate counts the
   * Results screen already surfaces ("4 songs" / "7 snippets").
   */
  function shareTitles(result: SessionResult): { trackTitle: string; snippetTitle: string } {
    if (!result.endless) {
      return { trackTitle: deps.trackMeta.title, snippetTitle: deps.snippetTitle };
    }
    const songs = result.songsPlayed;
    const snippets = result.snippetsCompleted;
    return {
      trackTitle: `${songs} ${songs === 1 ? 'song' : 'songs'}`,
      snippetTitle: `${snippets} ${snippets === 1 ? 'snippet' : 'snippets'}`,
    };
  }

  function emitFinish(result: SessionResult): void {
    const { trackTitle, snippetTitle } = shareTitles(result);
    if (result.endless) {
      // Endless aggregates span multiple tracks, so they never touch the
      // per-track PB store: no saveScore, no previous best, no NEW BEST.
      deps.onFinish({
        result,
        trackId: deps.trackMeta.id,
        difficulty: deps.difficulty,
        trackTitle,
        snippetTitle,
        previousBest: null,
        scoreSaved: Promise.resolve(-1),
        persistenceOk: false,
      });
      return;
    }
    void previousBestPromise.then((previousBest) => {
      const scoreSaved = saveScore(scoreRecord(result));
      // Persistence must never turn a completed run into a game error.
      void scoreSaved.catch(() => {});
      // saveScore resolves -1 on failure (db contract); a hung DB must not
      // delay the results screen, so the probe loses to a 1s timeout.
      const persistenceProbe = Promise.race([
        scoreSaved.then((id) => id !== -1).catch(() => false),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000)),
      ]);
      void persistenceProbe.then((persistenceOk) => {
        deps.onFinish({
          result,
          trackId: deps.trackMeta.id,
          difficulty: deps.difficulty,
          trackTitle,
          snippetTitle,
          previousBest: previousBest?.score ?? null,
          scoreSaved,
          persistenceOk,
        });
      });
    });
  }

  function finish(quit: boolean): void {
    if (finished || disposed) return;
    finished = true;
    running = false;

    const durationSec = playback?.durationSec ?? deps.trackMeta.durationSec;
    // Endless elapsed spans the whole (continuous-clock) session; single mode
    // clamps to the one song's duration exactly as in Phase 3.
    const elapsedSec =
      mode === 'endless' ? Math.max(0, rawSongTime()) : clamp(rawSongTime(), 0, durationSec);
    const result = buildResult(
      scoreState,
      correctChars,
      elapsedSec,
      quit,
      mode === 'endless'
        ? {
            endless: true,
            songsPlayed: coordinator?.songsPlayed ?? 1,
            snippetsCompleted: coordinator?.snippetsCompleted ?? 0,
          }
        : undefined,
    );

    teardown();
    emitFinish(result);
  }

  /** Bail out of a start() that was quit/disposed mid-await. No onFinish. */
  function abortStart(): void {
    teardown();
    closeCtx();
  }

  async function start(): Promise<void> {
    if (running || finished || disposed || ctx !== null) return;
    try {
      await wireUp();
    } catch (err) {
      // Failure teardown: a throw after startPlayback (e.g. createOverlay
      // with no 2D context) must not leave audio playing under the caller's
      // error screen or leak the AudioContext.
      abortStart();
      throw err;
    }
  }

  async function wireUp(): Promise<void> {
    ctx = new AudioContext();
    await ctx.resume(); // autoplay policy — start() is invoked from a click
    if (startAborted || disposed) return abortStart();

    const buffer = await loadAudioBuffer(ctx, deps.trackMeta.audioUrl);
    if (startAborted || disposed) return abortStart();

    const [{ createEditor }, { createOverlay }] = await Promise.all([
      import('../ui/editor'),
      import('../ui/overlay'),
    ]);
    if (startAborted || disposed) return abortStart();

    const firstQueue = buildQueue(deps.snippetCode);
    queueCells = firstQueue.cells;

    const theme = themeById(settings.theme);
    editorHandle = createEditor(
      deps.container,
      { code: firstQueue.code, lang: deps.snippetLang },
      theme,
    );
    editorHandle.setUserScrollEnabled(false);
    const firstDims = codeDims(firstQueue.code);
    if (mode === 'endless') {
      editorHandle.fitToBlock(ENDLESS_FIT_DIMS, settings.fontCap);
    } else {
      // Whole-snippet fit: single-mode play never scrolls while notes are
      // live (long problems go windowed and page-turn).
      editorHandle.fitToBlock(firstDims, settings.fontCap);
    }
    editorHandle.centerLines(0, firstDims.lineCount);
    // Page-turn/center glides pace themselves to the track (~2 beats).
    editorHandle.setScrollBeatSec(60 / Math.max(1, currentBpm));

    playback = startPlayback(ctx, buffer, {
      leadInSec: LEAD_IN_SEC,
      volume: settings.volume,
    });
    firstSongStartCtxTime = playback.songStartCtxTime;
    clock = createGameClock(
      realClockSources(ctx),
      playback.songStartCtxTime,
      settings.userOffsetMs,
    );

    if (mode === 'endless') {
      // Empty + manualComplete: the coordinator owns all pairing, and an
      // exhausted scheduler must wait for the next song rather than finish.
      scheduler = createScheduler(
        [],
        [],
        { onJudgment, onHoldStart, onStrayPress, onComplete: () => {} },
        { manualComplete: true },
      );
      const editor = editorHandle;
      coordinator = createEndlessCoordinator(
        {
          scheduler,
          appendCode: (code) => {
            const block = editor.appendCode(code);
            if (block.lineCount > 0) pendingBlocks.push(block);
          },
          snippetProvider: () => deps.snippetProvider?.() ?? null,
        },
        firstQueue,
      );
      // First song is anchored at 0 (the game clock's own origin).
      coordinator.addSong(deps.beatmap.notes, 0);
    } else {
      if (deps.beatmap.notes.length === 0 || firstQueue.cells.length === 0) {
        // A zero-pair scheduler would "complete" on its first frame and flash
        // an empty results card — that is an analysis/content failure, not a
        // finished run.
        throw new Error(
          'This chart has no playable notes. Re-analyze the track (Upload → Load) and try again.',
        );
      }
      // manualComplete: the coverage contract owns completion (last CELL
      // resolved, checked in onJudgment) — a chart longer than the code must
      // not end the phase when its own notes run out.
      scheduler = createScheduler(
        deps.beatmap.notes,
        firstQueue.cells,
        { onJudgment, onHoldStart, onStrayPress, onComplete: () => {} },
        { manualComplete: true },
      );
    }

    const editorForStrike = editorHandle;
    overlay = createOverlay(deps.container, {
      editor: editorHandle.editor,
      visible: (tFrom, tTo) => scheduler!.visible(tFrom, tTo),
      hopAt: (tSong) => scheduler!.hopAt(tSong),
      // Visuals ride RAW audio time: the calibration offset compensates the
      // player's input chain and belongs to judging only. Feeding the offset
      // clock here would make the ball strike early/late relative to what
      // the player hears, by exactly their calibration offset.
      now: () => clock!.now() - userOffsetSec,
      approachSec: settings.approachSec,
      palette: theme.overlay,
      onStrike: (cell) => editorForStrike.squash(cell),
    });
    overlay.start();

    const input = createInput();
    input.subscribe((e) => {
      // Paused: the perf→ctx mapping is stale (perf runs, ctx doesn't) and
      // the game is frozen — drop game keys entirely.
      if (paused) return;
      scheduler!.handleKey({
        key: e.key,
        tSong: clock!.songTimeFromPerf(e.tPerfMs),
        isDown: e.isDown,
      });
    });
    detachInput = input.attach();

    // Endless cycles to the next track; in single mode the selection layer
    // guarantees notes ≥ cells, so the completion check in onJudgment ends
    // the phase before the music can — a natural end here is a fallback.
    playback.onEnded(mode === 'endless' ? () => void cycleTrack() : onSongEnded);

    // Initial cursor: cell 0 before the first judgment.
    editorHandle.setCursor(cellAt(0) ?? null);

    running = true;
    lastHudEmit = 0;
    rafHandle = requestAnimationFrame(frame);
  }

  /**
   * Endless: the current song ended naturally. Pull the next track, start its
   * playback on the SAME audio clock, anchor its notes to session time, and
   * pair them against the ongoing cell stream. Score/combo/accuracy persist.
   * A null provider or a load failure finishes the run gracefully.
   */
  async function cycleTrack(): Promise<void> {
    if (finished || disposed || cycling) return;
    cycling = true;
    try {
      const next = deps.trackProvider?.() ?? null;
      if (next === null) {
        finish(false);
        return;
      }
      if (ctx === null) return;
      let buffer: AudioBuffer;
      try {
        buffer = await loadAudioBuffer(ctx, next.meta.audioUrl);
      } catch {
        // Can't fetch/decode the next track — end the session cleanly.
        finish(false);
        return;
      }
      // quit()/dispose() may have landed during the await.
      if (finished || disposed || ctx === null || coordinator === null) return;

      // Stop/disconnect the just-ended song's audio nodes before swapping in the
      // next (stop() is idempotent and suppresses the old source's onEnded).
      playback?.stop();
      const nextPlayback = startPlayback(ctx, buffer, {
        leadInSec: LEAD_IN_SEC,
        volume: settings.volume,
      });
      playback = nextPlayback;
      // Session-time position of this song's sample 0 (see clock: now() is
      // ctxTime - firstSongStartCtxTime + offset). Notes anchor onto it.
      currentSongAnchor = nextPlayback.songStartCtxTime - firstSongStartCtxTime;
      currentBpm = next.meta.bpm;
      currentGridOffset = next.meta.gridOffset;
      editorHandle?.setScrollBeatSec(60 / Math.max(1, currentBpm));
      nextPlayback.onEnded(() => void cycleTrack());
      try {
        coordinator.addSong(next.beatmap.notes, currentSongAnchor);
      } catch {
        // A beatmap whose notes fall outside the anchored seam window would
        // violate the scheduler's append invariants — end cleanly rather than
        // wedge the loop.
        finish(false);
      }
    } finally {
      cycling = false;
    }
  }

  /**
   * Single-mode natural end. The coverage contract guarantees the chart
   * covers every cell (selection refuses shorter charts), so the completion
   * check in onJudgment normally fires first; reaching here with cells left
   * means a pairing slipped past selection or audio failed — end the phase
   * cleanly with a breadcrumb rather than leave a silent, ball-less editor.
   */
  function onSongEnded(): void {
    if (finished || disposed) return;
    // Diagnostic breadcrumb (observed once in the wild): "ending" seconds
    // after start with nothing judged is an audio/decode failure.
    if (rawSongTime() < 2 && scheduler!.nextCellIndex === 0) {
      console.warn(
        `[codebeat] playback ended ${rawSongTime().toFixed(2)}s in with no judgments — ` +
          'likely an audio decode/AudioContext failure; please report this.',
      );
    } else if (scheduler!.nextCellIndex < queueCells.length) {
      console.warn(
        `[codebeat] track ended with ${queueCells.length - scheduler!.nextCellIndex} cells ` +
          'unresolved — the selection layer should have refused this pairing (coverage contract).',
      );
    }
    finish(false);
  }

  return {
    start,
    pause(): void {
      if (!running || finished || disposed || paused || ctx === null) return;
      pausedRawSongTime = rawSongTime();
      paused = true;
      overlay?.stop(); // freeze the canvas on its last frame
      void ctx.suspend().catch((err: unknown) => {
        // Suspension failed: the AUDIO keeps playing, but the game must stay
        // frozen anyway — song time is pinned to pausedRawSongTime, input is
        // gated, and the overlay is stopped. Un-pausing here would be the
        // worst outcome: a "paused" HUD over a live, judging game.
        console.warn('[codebeat] AudioContext.suspend() failed while pausing:', err);
      });
    },
    resume(): void {
      if (!paused || finished || disposed || ctx === null) return;
      void ctx
        .resume()
        .then(() => {
          if (finished || disposed || !paused) return;
          // The perf→ctx mapping drifted by the whole pause, and resync()
          // could sample a STALE pre-suspend output timestamp (still fresh
          // within the age bound) — jumping song time forward by the pause
          // and insta-missing everything in between. The pause point is
          // ground truth: pin the clock to it.
          clock?.pin(pausedRawSongTime + userOffsetSec);
          paused = false;
          overlay?.start();
        })
        .catch(() => {
          // Resume failed — stay paused; the player can still quit.
        });
    },
    get paused() {
      return paused;
    },
    analyser(): AnalyserNode | null {
      return playback?.analyser ?? null;
    },
    beat(): BeatPulse | null {
      if (clock === null) return null;
      return computeBeatPulse(
        rawSongTime() - currentSongAnchor,
        currentBpm,
        currentGridOffset,
      );
    },
    quit(): void {
      if (finished || disposed) return;
      if (running) {
        finish(true);
        return;
      }
      // Quit while start() is still loading: abort the in-flight wiring and
      // exit with an empty quit result so the caller can navigate away (the
      // Quit button is live before wiring completes).
      startAborted = true;
      finished = true;
      emitFinish(
        buildResult(
          scoreState,
          correctChars,
          0,
          true,
          mode === 'endless'
            ? { endless: true, songsPlayed: 0, snippetsCompleted: 0 }
            : undefined,
        ),
      );
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      startAborted = true;
      teardown();
      closeCtx();
      disposeCallerResources();
    },
  };
}
