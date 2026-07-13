import { describe, expect, it } from 'vitest';
import { HOLD_OVERLAP_BUFFER_SEC, parseBeatmap } from '../../data/tracks/loader';
import type { RawNotes } from '../../persistence/db';
import {
  addMarks,
  DUPLICATE_GAP_SEC,
  hitTest,
  insertNote,
  MIN_HOLD_SEC,
  removeAt,
  snapTime,
  toggleAccent,
} from './editing';

describe('snapTime', () => {
  it('snaps to the nearest half-beat when the grid is straight 8ths', () => {
    // 120 BPM → half-beat 0.25s, grid offset 0.1.
    expect(snapTime(0.61, 120, 0.1, [0, 0.5])).toBeCloseTo(0.6, 10);
    expect(snapTime(0.74, 120, 0.1, [0, 0.5])).toBeCloseTo(0.85, 10);
    expect(snapTime(0.85, 120, 0.1, [0, 0.5])).toBeCloseTo(0.85, 10);
  });

  it('snaps to a TRIPLET grid — the case the old half-beat snap destroyed', () => {
    // 120 BPM compound feel: the beat divides in three (0.167s apart). A note
    // tapped near the second triplet 8th belongs THERE. The old snap dragged it
    // to the half-beat, 83ms away, onto a position this music never plays — so
    // the editor moved correctly-tapped notes further from the music than the
    // raw tap had been.
    const triplet = [0, 1 / 3, 2 / 3];
    expect(snapTime(0.19, 120, 0, triplet)).toBeCloseTo(0.1667, 3);
    expect(snapTime(0.35, 120, 0, triplet)).toBeCloseTo(0.3333, 3);
    // The half-beat (0.25) is not a position on this grid at all.
    expect(snapTime(0.26, 120, 0, triplet)).not.toBeCloseTo(0.25, 3);
  });

  it('snaps to a SHUFFLE grid, keeping the swing', () => {
    // 100 BPM, long-short pairs: the off positions sit late (0.29, 0.79).
    const shuffle = [0, 0.29, 0.5, 0.79];
    const beat = 0.6;
    expect(snapTime(0.18, 100, 0, shuffle)).toBeCloseTo(0.29 * beat, 3);
    expect(snapTime(0.46, 100, 0, shuffle)).toBeCloseTo(0.79 * beat, 3);
  });

  it('defaults to half-beats when no grid is supplied', () => {
    expect(snapTime(0.61, 120, 0.1)).toBeCloseTo(0.6, 10);
    expect(snapTime(0.61, 120, 0.1, [])).toBeCloseTo(0.6, 10);
  });

  it('never snaps before the start of the audio', () => {
    expect(snapTime(0.02, 120, 0.3)).toBeGreaterThanOrEqual(0);
  });

  it('degrades to a clamp when bpm is invalid', () => {
    expect(snapTime(1.23, 0, 0)).toBe(1.23);
    expect(snapTime(-1, 0, 0)).toBe(0);
  });
});

describe('insertNote', () => {
  it('inserts sorted between existing notes without mutating the input', () => {
    const original: RawNotes = [{ t: 1 }, { t: 3 }];
    const { notes, inserted } = insertNote(original, 2);
    expect(inserted).toBe(true);
    expect(notes.map((n) => n.t)).toEqual([1, 2, 3]);
    expect(original).toHaveLength(2);
  });

  it('appends after the last note and prepends before the first', () => {
    expect(insertNote([{ t: 1 }], 5).notes.map((n) => n.t)).toEqual([1, 5]);
    expect(insertNote([{ t: 1 }], 0.2).notes.map((n) => n.t)).toEqual([0.2, 1]);
  });

  it('refuses duplicates within the duplicate gap', () => {
    const { notes, inserted } = insertNote([{ t: 1 }], 1 + DUPLICATE_GAP_SEC / 2);
    expect(inserted).toBe(false);
    expect(notes.map((n) => n.t)).toEqual([1]);
  });

  it('refuses negative and non-finite times', () => {
    expect(insertNote([], -0.5).inserted).toBe(false);
    expect(insertNote([], Number.NaN).inserted).toBe(false);
  });

  it('trims a preceding hold so the chart still parses', () => {
    // Hold 1s..3s; inserting at 2.5 must trim the hold to end at
    // 2.5 - buffer, keeping the loader's overlap rule intact.
    const { notes } = insertNote([{ t: 1, d: 2 }], 2.5);
    expect(notes[0].d).toBeCloseTo(2.5 - HOLD_OVERLAP_BUFFER_SEC - 1, 10);
    expect(() =>
      parseBeatmap({ trackId: 'x', difficulty: 'hard', notes }),
    ).not.toThrow();
  });

  it('degrades a hold to a tap when the trimmed remainder is a sliver', () => {
    // Inserting just after the hold head leaves less than MIN_HOLD_SEC.
    const insertAt = 1 + MIN_HOLD_SEC / 2 + HOLD_OVERLAP_BUFFER_SEC;
    const { notes } = insertNote([{ t: 1, d: 2, accent: true }], insertAt);
    expect(notes[0].d).toBeUndefined();
    expect(notes[0].accent).toBe(true);
    expect(() =>
      parseBeatmap({ trackId: 'x', difficulty: 'hard', notes }),
    ).not.toThrow();
  });

  it('leaves a hold alone when the new note clears the buffer', () => {
    const { notes } = insertNote([{ t: 1, d: 1 }], 2 + HOLD_OVERLAP_BUFFER_SEC + 0.01);
    expect(notes[0].d).toBe(1);
  });
});

describe('addMarks', () => {
  it('adds snapped marks as notes and reports duplicate collisions', () => {
    // 120 BPM grid: 0.52 and 0.48 both snap to 0.5 — second is a skip.
    const result = addMarks([], [0.52, 0.48, 1.03], {
      snap: true,
      bpm: 120,
      gridOffset: 0,
    });
    expect(result.notes.map((n) => n.t)).toEqual([0.5, 1]);
    expect(result.added).toBe(2);
    expect(result.skipped).toBe(1);
  });

  it('keeps raw times when snapping is off', () => {
    const result = addMarks([{ t: 2 }], [0.52, 1.03], {
      snap: false,
      bpm: 120,
      gridOffset: 0,
    });
    expect(result.notes.map((n) => n.t)).toEqual([0.52, 1.03, 2]);
    expect(result.added).toBe(2);
    expect(result.skipped).toBe(0);
  });

  it('skips marks that collide with existing notes', () => {
    const result = addMarks([{ t: 0.5 }], [0.51], { snap: false, bpm: 120, gridOffset: 0 });
    expect(result.notes.map((n) => n.t)).toEqual([0.5]);
    expect(result.skipped).toBe(1);
  });

  it('snaps marks onto the track’s measured grid, not onto half-beats', () => {
    const result = addMarks([], [0.19, 0.36], {
      snap: true,
      bpm: 120,
      gridOffset: 0,
      grid: [0, 1 / 3, 2 / 3],
    });
    expect(result.notes[0].t).toBeCloseTo(0.1667, 3);
    expect(result.notes[1].t).toBeCloseTo(0.3333, 3);
  });

  it('thins a bulk batch to the hand-travel floor, and says how many it dropped', () => {
    // Nine lead-voice onsets inside one second: a real figure in a dense mix,
    // and more than any hand can type. A bulk accept must hand back a PLAYABLE
    // chart, and must report the thinning rather than dropping notes silently.
    const dense = [0, 0.11, 0.22, 0.33, 0.44, 0.55, 0.66, 0.77, 0.88];
    const result = addMarks([], dense, {
      snap: false,
      bpm: 120,
      gridOffset: 0,
      minGapSec: 0.2, // easy's floor
    });
    expect(result.added + result.skipped).toBe(dense.length);
    expect(result.added).toBeLessThan(dense.length);
    const times = result.notes.map((n) => n.t);
    for (let i = 1; i < times.length; i++) {
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(0.2);
    }
  });

  it('leaves a human’s deliberate marks alone: the default floor is duplicate-only', () => {
    // The editor is the taste layer; it does not overrule a mark the player
    // meant. Two marks 110ms apart are a fill, not a mistake.
    const result = addMarks([], [1, 1.11], { snap: false, bpm: 120, gridOffset: 0 });
    expect(result.added).toBe(2);
    expect(result.skipped).toBe(0);
  });
});

describe('removeAt / toggleAccent', () => {
  it('removes exactly the indexed note', () => {
    expect(removeAt([{ t: 1 }, { t: 2 }, { t: 3 }], 1).map((n) => n.t)).toEqual([1, 3]);
  });

  it('ignores out-of-range removals', () => {
    const notes: RawNotes = [{ t: 1 }];
    expect(removeAt(notes, -1)).toBe(notes);
    expect(removeAt(notes, 1)).toBe(notes);
  });

  it('toggles accents on and off, preserving holds', () => {
    const on = toggleAccent([{ t: 1, d: 0.5 }], 0);
    expect(on[0]).toEqual({ t: 1, d: 0.5, accent: true });
    const off = toggleAccent(on, 0);
    expect(off[0]).toEqual({ t: 1, d: 0.5 });
    expect(off[0]).not.toHaveProperty('accent');
  });
});

describe('hitTest', () => {
  it('finds the nearest note within tolerance', () => {
    const notes: RawNotes = [{ t: 1 }, { t: 1.2 }];
    expect(hitTest(notes, 1.14, 0.1)).toBe(1);
    expect(hitTest(notes, 1.05, 0.1)).toBe(0);
  });

  it('returns null when nothing is close enough', () => {
    expect(hitTest([{ t: 1 }], 2, 0.1)).toBeNull();
    expect(hitTest([], 1, 0.5)).toBeNull();
  });
});

describe('loader round-trip', () => {
  it('an edited chart with holds, deletes, and mark-adds always parses', () => {
    let notes: RawNotes = [
      { t: 0.5, accent: true },
      { t: 1, d: 1.5 },
      { t: 4 },
    ];
    notes = insertNote(notes, 2.2).notes; // trims the hold
    notes = addMarks(notes, [3.01, 3.49], { snap: true, bpm: 120, gridOffset: 0 }).notes;
    notes = removeAt(notes, 0);
    notes = toggleAccent(notes, notes.length - 1);
    expect(() => parseBeatmap({ trackId: 'x', difficulty: 'normal', notes })).not.toThrow();
    const times = notes.map((n) => n.t);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });
});
