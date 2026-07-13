import { describe, expect, it } from 'vitest';
import { computeRmsEnvelope, formatTimecode } from './envelope';

describe('computeRmsEnvelope', () => {
  it('normalizes to [0,1] with the loudest block at 1', () => {
    const sr = 1000;
    const samples = new Float32Array(sr); // 1s: quiet first half, loud second
    for (let i = 0; i < sr; i++) samples[i] = (i < sr / 2 ? 0.1 : 0.8) * Math.sin(i / 3);
    const env = computeRmsEnvelope(samples, sr, 0.1);
    expect(env).toHaveLength(10);
    expect(Math.max(...env)).toBeCloseTo(1, 6);
    expect(env[1]).toBeLessThan(env[8]);
    for (const v of env) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('handles silence and empty input without NaN', () => {
    expect([...computeRmsEnvelope(new Float32Array(100), 1000, 0.01)]).toEqual(
      new Array(10).fill(0),
    );
    expect(computeRmsEnvelope(new Float32Array(0), 1000)).toHaveLength(1);
  });
});

describe('formatTimecode', () => {
  it('formats mm:ss.mmm and clamps negatives', () => {
    expect(formatTimecode(0)).toBe('0:00.000');
    expect(formatTimecode(92.4567)).toBe('1:32.457');
    expect(formatTimecode(-3)).toBe('0:00.000');
    expect(formatTimecode(605.05)).toBe('10:05.050');
  });
});
