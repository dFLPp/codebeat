import type { CharCell, Judgment, Note } from '../core/types';
import { gradeForError, TIMING_WINDOWS_MS } from './judge';
import { sameBaseKey } from './queue';

/** The hit/release window, in ms — the same domain `gradeForError` grades in. */
const WINDOW_MS = TIMING_WINDOWS_MS.ok;

type PressGrade = Exclude<Judgment['grade'], 'miss'>;

const GRADE_ORDER: Record<Judgment['grade'], number> = {
  miss: 0,
  ok: 1,
  great: 2,
  perfect: 3,
};

function minGrade(left: Judgment['grade'], right: Judgment['grade']): Judgment['grade'] {
  return GRADE_ORDER[left] <= GRADE_ORDER[right] ? left : right;
}

/**
 * Signed timing error in ms, rounded to kill floating-point dust from the
 * `(seconds difference) * 1000` conversion. Without this, an event exactly on
 * a window edge could fail the ms-domain boundary check that
 * `gradeForError` uses, even though the second-domain check just admitted it.
 */
function errorMsAt(targetTime: number, tSong: number): number {
  const raw = (tSong - targetTime) * 1000;
  return Math.round(raw * 1e6) / 1e6;
}

export interface SchedulerCallbacks {
  /** Every resolved note, in order: hit grades and misses (wrong key or expiry). */
  onJudgment(judgment: Judgment, cell: CharCell): void;
  /** Fired exactly once, when the last pairable note has resolved. */
  onComplete(): void;
  /** Fired when a hold's correct key is pressed, before its release judgment. */
  onHoldStart?(note: Note, cell: CharCell): void;
  /**
   * A keydown before the front note's window opened. Consumes nothing and
   * judges nothing — pure feedback so a mistimed press never feels ignored.
   */
  onStrayPress?(cell: CharCell): void;
}

export interface NoteView {
  note: Note;
  cell: CharCell;
  /** Taps and unpressed holds are upcoming; a pressed front hold is held. */
  phase: 'upcoming' | 'held';
}

/** A note/cell pair on the beatmap timeline (resolution-independent). */
export interface TimelinePair {
  note: Note;
  cell: CharCell;
}

/**
 * The ball's current hop on the map timeline: `from` is the last note whose
 * time is ≤ tSong (the char just struck / being held), `to` is the next one.
 * Independent of press resolution — the ball rides the music, not the player.
 */
export interface Hop {
  from: TimelinePair | null;
  to: TimelinePair | null;
}

export interface Scheduler {
  /** Feed one key event already converted to song time (seconds). */
  handleKey(e: { key: string; tSong: number; isDown: boolean }): void;
  /** Expire overdue starts and auto-resolve held notes. Call every frame. */
  advanceTo(tSong: number): void;
  /** Upcoming notes in range plus a held front note past tFrom, ascending. */
  visible(tFrom: number, tTo: number): NoteView[];
  /** Timeline hop around tSong (see Hop). Both ends null on an empty chart. */
  hopAt(tSong: number): Hop;
  /** Add an equal-length run of future note/cell pairs without resetting progress. */
  appendPairs(notes: Note[], cells: CharCell[]): void;
  /** Queue position: index of the cell the NEXT judgment will consume (=== resolved count). */
  readonly nextCellIndex: number;
  /** True when every currently scheduled pair has resolved. */
  readonly exhausted: boolean;
  readonly complete: boolean;
}

export interface SchedulerOptions {
  /** Suppress automatic completion so a session can extend an exhausted scheduler. */
  manualComplete?: boolean;
}

export function createScheduler(
  notes: Note[],
  cells: CharCell[],
  callbacks: SchedulerCallbacks,
  opts: SchedulerOptions = {},
): Scheduler {
  const initialPairCount = Math.min(notes.length, cells.length);
  const scheduledNotes = notes.slice(0, initialPairCount);
  const scheduledCells = cells.slice(0, initialPairCount);
  let n = initialPairCount;
  let resolved = 0;
  let completeFired = false;
  let held: { pressGrade: PressGrade } | null = null;

  function maybeComplete(): void {
    if (!opts.manualComplete && resolved >= n && !completeFired) {
      completeFired = true;
      callbacks.onComplete();
    }
  }

  function resolve(grade: Judgment['grade'], errorMs: number | null): void {
    const note = scheduledNotes[resolved];
    const cell = scheduledCells[resolved];
    const judgment: Judgment = {
      noteId: note.id,
      cellIndex: cell.index,
      grade,
      errorMs,
    };
    held = null;
    resolved += 1;
    callbacks.onJudgment(judgment, cell);
    maybeComplete();
  }

  function expireOverdue(t: number): void {
    while (resolved < n) {
      const note = scheduledNotes[resolved];
      if (held !== null) {
        const endErrorMs = errorMsAt(note.time + note.duration, t);
        if (endErrorMs <= WINDOW_MS) return;
        resolve(held.pressGrade, null);
        continue;
      }
      if (errorMsAt(note.time, t) <= WINDOW_MS) return;
      resolve('miss', null);
    }
  }

  return {
    handleKey(e) {
      // Non-finite time (NaN/±Infinity) fails every window comparison and
      // would fall through to the grading path with a null grade — ignore
      // garbage input outright.
      if (!Number.isFinite(e.tSong)) return;
      if (completeFired) return;
      if (resolved >= n) return;
      const note = scheduledNotes[resolved];
      const cell = scheduledCells[resolved];

      if (held !== null) {
        // Match the release on the physical key, not the modifier-dependent
        // glyph: a hold pressed as `{` must still release on a `[` keyup once
        // Shift is lifted (and `A` on `a`), so the timing logic below runs
        // instead of the note leniently auto-resolving at the full press grade.
        if (e.isDown || !sameBaseKey(e.key, cell.key)) return;

        const end = note.time + note.duration;
        const releaseErrorMs = errorMsAt(end, e.tSong);
        if (Math.abs(releaseErrorMs) <= WINDOW_MS) {
          resolve(held.pressGrade, releaseErrorMs);
        } else if (e.tSong < end) {
          const heldFraction = (e.tSong - note.time) / note.duration;
          const releaseGrade =
            heldFraction >= 0.5 ? minGrade(held.pressGrade, 'ok') : 'miss';
          resolve(releaseGrade, releaseErrorMs);
        }
        return;
      }

      if (!e.isDown) return;
      const errorMs = errorMsAt(note.time, e.tSong);
      if (errorMs < -WINDOW_MS) {
        // Window not open yet: feedback only, no judgment.
        callbacks.onStrayPress?.(cell);
        return;
      }
      if (errorMs > WINDOW_MS) {
        // Shouldn't reach handleKey in practice (advanceTo runs first each
        // frame), but treat a stale press as expiry for robustness.
        expireOverdue(e.tSong);
        return;
      }
      if (e.key === cell.key) {
        const grade = gradeForError(errorMs);
        // Window check guarantees non-null.
        if (note.kind === 'hold') {
          held = { pressGrade: grade as PressGrade };
          callbacks.onHoldStart?.(note, cell);
        } else {
          resolve(grade as Judgment['grade'], errorMs);
        }
      } else {
        resolve('miss', errorMs);
      }
    },

    advanceTo(tSong) {
      if (!Number.isFinite(tSong)) return; // garbage time: no expiry, no completion
      expireOverdue(tSong);
      maybeComplete();
    },

    visible(tFrom, tTo) {
      // Resolution is strictly in order, so the first unresolved playable
      // note is always at index `resolved`. Starting the scan there is
      // amortized O(window) — resolved-note skipping never re-walks — and
      // stays correct for arbitrary (non-monotonic) query ranges.
      const views: NoteView[] = [];
      for (let i = resolved; i < n; i++) {
        const note = scheduledNotes[i];
        if (note.time > tTo) break;
        const isHeld = held !== null && i === resolved;
        if (isHeld || note.time >= tFrom) {
          views.push({ note, cell: scheduledCells[i], phase: isHeld ? 'held' : 'upcoming' });
        }
      }
      return views;
    },

    hopAt(tSong) {
      if (n === 0 || !Number.isFinite(tSong)) return { from: null, to: null };
      // Binary search: last index with note.time <= tSong (-1 if none).
      let lo = 0;
      let hi = n - 1;
      let last = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (scheduledNotes[mid].time <= tSong) {
          last = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return {
        from: last >= 0 ? { note: scheduledNotes[last], cell: scheduledCells[last] } : null,
        to: last + 1 < n ? { note: scheduledNotes[last + 1], cell: scheduledCells[last + 1] } : null,
      };
    },

    appendPairs(appendedNotes, appendedCells) {
      if (appendedNotes.length !== appendedCells.length) {
        throw new Error(
          `Scheduler appendPairs requires notes and cells to have the same length; got ${appendedNotes.length} and ${appendedCells.length}.`,
        );
      }
      if (appendedNotes.length === 0) return;
      if (completeFired) {
        throw new Error('Scheduler appendPairs cannot extend a scheduler after completion fired.');
      }

      let previousId = scheduledNotes.at(-1)?.id ?? -1;
      let previousTime = scheduledNotes.at(-1)?.time ?? -Infinity;
      let previousCellIndex = scheduledCells.at(-1)?.index ?? -1;
      const seamTime = previousTime;

      for (let i = 0; i < appendedNotes.length; i++) {
        const note = appendedNotes[i];
        const cell = appendedCells[i];
        if (!Number.isInteger(note.id) || note.id !== previousId + 1) {
          throw new Error(
            `Scheduler appended note at index ${i} must have id ${previousId + 1}; got ${note.id}.`,
          );
        }
        if (!Number.isFinite(note.time)) {
          throw new Error(
            `Scheduler appended note at index ${i} has a non-finite time: ${String(note.time)}.`,
          );
        }
        if (note.time < 0) {
          throw new Error(
            `Scheduler appended note at index ${i} has a negative time: ${note.time}.`,
          );
        }
        if (i === 0 && note.time <= seamTime) {
          throw new Error(
            `Scheduler appended note at index ${i} must be strictly in the future (time > ${seamTime}); got ${note.time}.`,
          );
        }
        if (note.time < previousTime) {
          throw new Error(
            `Scheduler appended notes must be sorted ascending by time; note at index ${i} (time=${note.time}) precedes the previous note (time=${previousTime}).`,
          );
        }
        if (!Number.isFinite(note.duration) || note.duration < 0) {
          throw new Error(
            `Scheduler appended note at index ${i} must have a finite, non-negative duration; got ${String(note.duration)}.`,
          );
        }
        if (!Number.isInteger(cell.index) || cell.index !== previousCellIndex + 1) {
          throw new Error(
            `Scheduler appended cell at index ${i} must have cell index ${previousCellIndex + 1}; got ${cell.index}.`,
          );
        }
        previousId = note.id;
        previousTime = note.time;
        previousCellIndex = cell.index;
      }

      scheduledNotes.push(...appendedNotes);
      scheduledCells.push(...appendedCells);
      n += appendedNotes.length;
    },

    get nextCellIndex() {
      return resolved;
    },

    get exhausted() {
      return resolved >= n;
    },

    get complete() {
      return completeFired;
    },
  };
}
