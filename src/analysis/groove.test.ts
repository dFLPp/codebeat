import { describe, expect, it } from 'vitest';
import { DEFAULT_GRID, measureGroove, snapToGrid } from './groove';

const BPM = 120;
const BEAT = 60 / BPM;
const OFFSET = 0.02;

/** Onsets at the given beat-fractions, for `bars` bars of 4 beats, plus jitter. */
function onsetsAt(fractions: number[], bars: number, jitterMs = 0): number[] {
  const out: number[] = [];
  let n = 0;
  for (let beat = 0; beat < bars * 4; beat++) {
    for (const f of fractions) {
      // Deterministic saw-tooth jitter: no Math.random in analysis tests.
      const jitter = jitterMs === 0 ? 0 : (((n++ % 5) - 2) / 2) * (jitterMs / 1000);
      out.push(OFFSET + (beat + f) * BEAT + jitter);
    }
  }
  return out;
}

describe('measureGroove', () => {
  it('recovers a straight 8th grid from music that plays 8ths', () => {
    const groove = measureGroove(onsetsAt([0, 0.5], 12), BPM, OFFSET);
    expect(groove.name).toBe('binary-2');
    expect(groove.fractions).toEqual([0, 0.5]);
    expect(groove.confidence).toBeGreaterThan(0.9);
  });

  it('recovers a 16th grid from music that plays 16ths', () => {
    const groove = measureGroove(onsetsAt([0, 0.25, 0.5, 0.75], 12), BPM, OFFSET);
    expect(groove.name).toBe('binary-4');
    expect(groove.fractions[1]).toBeCloseTo(0.25, 3);
    expect(groove.fractions[2]).toBeCloseTo(0.5, 3);
    expect(groove.fractions[3]).toBeCloseTo(0.75, 3);
  });

  it('refines each position onto the notes it captured, not the nominal template', () => {
    // Music that lands consistently 12ms late of the exact 8th (a lazy
    // backbeat). The grid must follow the music — the generator will PLACE
    // notes here and the editor will SNAP to them.
    const late = 0.5 + 0.012 / BEAT;
    const groove = measureGroove(onsetsAt([0, late], 16), BPM, OFFSET);
    expect(groove.fractions[1]).toBeCloseTo(late, 3);
    expect(groove.fractions[0]).toBe(0); // the beat itself stays pinned
  });

  it('recovers a COMPOUND (triplet) grid — the case a half-beat grid cannot express', () => {
    // Angevin B: the beat divides in three. On a half-beat grid every one of
    // these notes but the downbeat lands 83ms from the nearest slot.
    const groove = measureGroove(onsetsAt([0, 1 / 3, 2 / 3], 12, 12), BPM, OFFSET);
    expect(groove.name).toBe('ternary-3');
    expect(groove.fractions[1]).toBeCloseTo(1 / 3, 2);
    expect(groove.fractions[2]).toBeCloseTo(2 / 3, 2);
  });

  it('recovers a SHUFFLE grid, with the swing ratio the music actually uses', () => {
    // Cut and Run: long-short pairs inside each half-beat (~58/42).
    const swing = 0.58;
    const groove = measureGroove(
      onsetsAt([0, swing / 2, 0.5, (1 + swing) / 2], 12, 10),
      BPM,
      OFFSET,
    );
    expect(groove.name).toBe('swing-4');
    // The refinement pass recovers the ACTUAL ratio, not the probed one: the
    // template family only has to get close enough to capture the onsets.
    expect(groove.fractions[1]).toBeCloseTo(swing / 2, 2);
    expect(groove.fractions[3]).toBeCloseTo((1 + swing) / 2, 2);
    // And it is NOT straight 16ths: the off positions are pushed late.
    expect(groove.fractions[1]).toBeGreaterThan(0.26);
  });

  it('prefers the SIMPLER grid on a near-tie (no notes in the finer slots)', () => {
    // Pure 8ths must not be promoted to a 16th grid just because a 16th grid
    // also contains the 8th positions.
    const groove = measureGroove(onsetsAt([0, 0.5], 16, 8), BPM, OFFSET);
    expect(groove.name).toBe('binary-2');
    expect(groove.fractions).toHaveLength(2);
    expect(groove.fractions[1]).toBeCloseTo(0.5, 2);
  });

  it('falls back to the half-beat grid when the music is rhythmically vague', () => {
    // Onsets scattered across the beat: no template beats chance.
    const scattered: number[] = [];
    for (let i = 0; i < 200; i++) scattered.push(OFFSET + i * 0.1379);
    const groove = measureGroove(scattered, BPM, OFFSET);
    expect(groove.fractions).toEqual([...DEFAULT_GRID]);
    expect(groove.confidence).toBe(0);
  });

  it('falls back on degenerate input rather than inventing a grid', () => {
    expect(measureGroove([], BPM, OFFSET).fractions).toEqual([...DEFAULT_GRID]);
    expect(measureGroove(onsetsAt([0, 0.5], 12), 0, OFFSET).fractions).toEqual([...DEFAULT_GRID]);
    expect(measureGroove([1, 2, 3], BPM, OFFSET).fractions).toEqual([...DEFAULT_GRID]);
  });

  it('is deterministic', () => {
    const onsets = onsetsAt([0, 1 / 3, 2 / 3], 10, 15);
    expect(measureGroove(onsets, BPM, OFFSET)).toEqual(measureGroove(onsets, BPM, OFFSET));
  });
});

describe('snapToGrid', () => {
  it('snaps to the nearest position of a TRIPLET grid, not to half-beats', () => {
    const fractions = [0, 1 / 3, 2 / 3];
    // A note tapped near the second triplet 8th (0.02 + 0.333*0.5 = 0.1867).
    const snapped = snapToGrid(0.19, BPM, OFFSET, fractions);
    expect(snapped).toBeCloseTo(OFFSET + (1 / 3) * BEAT, 4);
    // The half-beat grid would have dragged it to 0.27 — 83ms away, onto a
    // position this music never plays.
    expect(Math.abs(snapped - (OFFSET + 0.5 * BEAT))).toBeGreaterThan(0.05);
  });

  it('snaps across a beat boundary to the next beat position 0', () => {
    const fractions = [0, 0.5];
    const nearNextBeat = OFFSET + 0.97 * BEAT;
    expect(snapToGrid(nearNextBeat, BPM, OFFSET, fractions)).toBeCloseTo(OFFSET + BEAT, 4);
  });

  it('never returns a negative time', () => {
    expect(snapToGrid(0.001, BPM, 0.4, [0, 0.5])).toBeGreaterThanOrEqual(0);
  });

  it('degrades to a clamp on an invalid tempo or empty grid', () => {
    expect(snapToGrid(1.23, 0, 0, [0, 0.5])).toBe(1.23);
    expect(snapToGrid(1.23, BPM, 0, [])).toBe(1.23);
  });
});
