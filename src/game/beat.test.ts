import { describe, expect, it } from 'vitest';
import { computeBeatPulse } from './beat';

describe('computeBeatPulse', () => {
  it('phase runs 0->1 across one beat and resets on the next', () => {
    const bpm = 120; // beatLen = 0.5s
    expect(computeBeatPulse(0, bpm, 0).phase).toBeCloseTo(0, 10);
    expect(computeBeatPulse(0.25, bpm, 0).phase).toBeCloseTo(0.5, 10);
    expect(computeBeatPulse(0.5, bpm, 0).phase).toBeCloseTo(0, 10);
  });

  it('flags the downbeat on every 4th beat from the grid origin', () => {
    const bpm = 120;
    expect(computeBeatPulse(0, bpm, 0)).toMatchObject({ beatIndex: 0, isDownbeat: true });
    expect(computeBeatPulse(0.5, bpm, 0)).toMatchObject({ beatIndex: 1, isDownbeat: false });
    expect(computeBeatPulse(2.0, bpm, 0)).toMatchObject({ beatIndex: 4, isDownbeat: true });
  });

  it('gridOffset shifts the phase origin and handles pre-origin times', () => {
    const bpm = 120;
    expect(computeBeatPulse(0.625, bpm, 0.125).phase).toBeCloseTo(0, 10);
    const pre = computeBeatPulse(-0.1, bpm, 0);
    expect(pre.beatIndex).toBe(-1);
    expect(pre.phase).toBeGreaterThan(0);
    expect(pre.phase).toBeLessThan(1);
  });
});
