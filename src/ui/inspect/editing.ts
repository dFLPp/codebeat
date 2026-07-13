import { DEFAULT_GRID, snapToGrid } from '../../analysis/groove';
import { HOLD_OVERLAP_BUFFER_SEC } from '../../data/tracks/loader';
import type { RawNotes } from '../../persistence/db';

/**
 * Pure chart-editing operations for the inspect editor. Every function returns
 * a NEW notes array (drafts are immutable snapshots — the undo stack holds
 * previous arrays by reference) and preserves the loader's invariants: notes
 * sorted ascending by t, t ≥ 0, and every hold followed by at least
 * {@link HOLD_OVERLAP_BUFFER_SEC} of silence — so a saved override always
 * passes `parseBeatmap`.
 */

export type RawNote = RawNotes[number];

/**
 * Two notes closer than this are the same musical instant: a second add there
 * is a duplicate (double-tapped M, double click), not a denser chart.
 */
export const DUPLICATE_GAP_SEC = 0.05;

/**
 * A hold trimmed below this length carries no sustain feel — it degrades to a
 * tap instead of surviving as a sliver.
 */
export const MIN_HOLD_SEC = 0.15;

/**
 * Nearest position of the track's MEASURED groove (see analysis/groove.ts).
 *
 * This used to snap to the half-beat, which quietly made the editor useless on
 * exactly the tracks it was built to rescue. Snapping is supposed to remove the
 * player's motor jitter (±30ms) and nothing else; on a compound track a
 * half-beat snap drags a correctly-tapped triplet 8th 83ms to a position the
 * music never plays, and on a shuffle it moves the median melodic onset 113ms —
 * further from the music than the raw, unsnapped tap was. Snap is now a pull
 * toward what the track actually plays, which is what the word meant all along.
 *
 * `grid` is the same array the generator laid the chart out on, so a hand-added
 * note and a generated one can land on the same instant.
 */
export function snapTime(
  t: number,
  bpm: number,
  gridOffset: number,
  grid: readonly number[] = DEFAULT_GRID,
): number {
  if (!(bpm > 0)) return Math.max(0, t);
  const fractions = grid.length > 0 ? grid : DEFAULT_GRID;
  return Math.max(0, snapToGrid(t, bpm, gridOffset, fractions));
}

function withoutHold(note: RawNote): RawNote {
  return note.accent === true ? { t: note.t, accent: true } : { t: note.t };
}

export interface InsertResult {
  notes: RawNotes;
  inserted: boolean;
}

/**
 * Inserts a tap note at `t`, keeping the array sorted. Refuses (unchanged
 * array, `inserted: false`) when `t` is invalid or lands within `minGapSec`
 * (default {@link DUPLICATE_GAP_SEC}) of an existing note. When the preceding
 * note is a hold reaching into the new note, the hold is trimmed so its end
 * keeps {@link HOLD_OVERLAP_BUFFER_SEC} of clearance — or degrades to a tap when
 * the remainder would be under {@link MIN_HOLD_SEC}.
 */
export function insertNote(
  notes: RawNotes,
  t: number,
  minGapSec: number = DUPLICATE_GAP_SEC,
): InsertResult {
  if (!Number.isFinite(t) || t < 0) return { notes, inserted: false };
  if (notes.some((note) => Math.abs(note.t - t) < minGapSec)) {
    return { notes, inserted: false };
  }
  const laterIndex = notes.findIndex((note) => note.t > t);
  const at = laterIndex === -1 ? notes.length : laterIndex;
  const out = [...notes.slice(0, at), { t }, ...notes.slice(at)];
  const prev = at > 0 ? out[at - 1] : undefined;
  if (prev !== undefined && prev.d !== undefined && prev.t + prev.d + HOLD_OVERLAP_BUFFER_SEC > t) {
    const trimmed = t - HOLD_OVERLAP_BUFFER_SEC - prev.t;
    out[at - 1] = trimmed >= MIN_HOLD_SEC ? { ...prev, d: trimmed } : withoutHold(prev);
  }
  return { notes: out, inserted: true };
}

export interface AddMarksOptions {
  snap: boolean;
  bpm: number;
  gridOffset: number;
  /** The track's measured groove; omitted, snapping falls back to half-beats. */
  grid?: readonly number[];
  /**
   * Minimum spacing this batch may create, in seconds. Defaults to
   * {@link DUPLICATE_GAP_SEC} — "don't add the same instant twice" — which is
   * the right rule for a HUMAN's deliberate marks: the editor is the taste
   * layer, and it does not overrule a tap the player meant.
   *
   * A BULK accept of machine-found candidates is the other case: one click can
   * pour in every onset the analyzer heard, and a dense mix has more of them per
   * second than any hand can play. There the caller passes the tier's hand-travel
   * floor, so the batch is thinned to something playable and the skipped count
   * says how many were dropped.
   */
  minGapSec?: number;
}

export interface AddMarksResult {
  notes: RawNotes;
  added: number;
  skipped: number;
}

/**
 * Folds a batch of times into the chart as tap notes, optionally snapped to the
 * track's measured groove (see {@link snapTime}). A time that lands within
 * `minGapSec` of an existing note (or of an earlier note from this same batch)
 * counts as `skipped` — reported, never a silent drop.
 */
export function addMarks(
  notes: RawNotes,
  marks: readonly number[],
  options: AddMarksOptions,
): AddMarksResult {
  const minGap = Math.max(DUPLICATE_GAP_SEC, options.minGapSec ?? 0);
  let out = notes;
  let added = 0;
  let skipped = 0;
  for (const mark of [...marks].sort((a, b) => a - b)) {
    const t = options.snap
      ? snapTime(mark, options.bpm, options.gridOffset, options.grid)
      : mark;
    const result = insertNote(out, t, minGap);
    out = result.notes;
    if (result.inserted) added++;
    else skipped++;
  }
  return { notes: out, added, skipped };
}

/** Removes the note at `index`; out-of-range indices leave the chart unchanged. */
export function removeAt(notes: RawNotes, index: number): RawNotes {
  if (!Number.isInteger(index) || index < 0 || index >= notes.length) return notes;
  return [...notes.slice(0, index), ...notes.slice(index + 1)];
}

/** Toggles the downbeat accent of the note at `index` (out-of-range: unchanged). */
export function toggleAccent(notes: RawNotes, index: number): RawNotes {
  if (!Number.isInteger(index) || index < 0 || index >= notes.length) return notes;
  const note = notes[index];
  const toggled: RawNote =
    note.accent === true
      ? note.d !== undefined
        ? { t: note.t, d: note.d }
        : { t: note.t }
      : { ...note, accent: true };
  return [...notes.slice(0, index), toggled, ...notes.slice(index + 1)];
}

/**
 * Index of the note closest to `t` within `toleranceSec`, or null when nothing
 * is that close — the hit test behind click-to-delete on the timeline.
 */
export function hitTest(notes: RawNotes, t: number, toleranceSec: number): number | null {
  let best: number | null = null;
  let bestDistance = toleranceSec;
  notes.forEach((note, index) => {
    const distance = Math.abs(note.t - t);
    if (distance <= bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}
