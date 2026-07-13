import { describe, expect, it } from 'vitest';
import type { Difficulty } from '../core/types';
import { runPipeline } from './pipeline';

const SR = 22050;

/**
 * Synthetic percussive click train: short exponential-decay clicks at `hz`
 * clicks/second starting at `offsetSec`. Mirrors the generator in
 * `onsets.test.ts`. At 4 Hz the pulse period is 0.25s, so a steady 120 BPM
 * grid (half-beat 0.25s) captures every onset while the 60 BPM octave captures
 * only half — giving the pipeline an unambiguous 120 BPM to resolve.
 */
function clickTrain(durationSec: number, hz: number, offsetSec: number): Float32Array {
  const n = Math.round(SR * durationSec);
  const pcm = new Float32Array(n);
  const period = SR / hz;
  const decay = 40; // samples; ~1.8ms tail
  for (let c = Math.round(offsetSec * SR); c < n; c += period) {
    const start = Math.round(c);
    for (let j = 0; j < 256 && start + j < n; j++) {
      pcm[start + j] += Math.exp(-j / decay);
    }
  }
  return pcm;
}

describe('runPipeline', () => {
  it('produces a full result with the expected BPM and non-empty charts', () => {
    const durationSec = 10;
    const pcm = clickTrain(durationSec, 4, 0.3); // 120 BPM grid
    const result = runPipeline(pcm, SR, durationSec);

    expect(result.bpm).toBeGreaterThan(119);
    expect(result.bpm).toBeLessThan(121);
    expect(result.durationSec).toBe(durationSec);
    expect(result.confidence).toBeGreaterThan(0.5);
    expect(result.gridOffset).toBeGreaterThanOrEqual(0);

    // Every difficulty is present and NORMAL is chartable.
    const diffs: Difficulty[] = ['easy', 'normal', 'hard'];
    for (const d of diffs) {
      expect(Array.isArray(result.beatmaps[d])).toBe(true);
    }
    expect(result.beatmaps.normal.length).toBeGreaterThan(0);
    // Notes are the RawBeatmap shape, sorted ascending by time.
    const times = result.beatmaps.normal.map((n) => n.t);
    for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThanOrEqual(times[i - 1]);
  });

  it('reports progress for every stage, ending each monotonically at 1', () => {
    const pcm = clickTrain(6, 4, 0.3);
    const perStage = new Map<string, number[]>();
    runPipeline(pcm, SR, 6, (stage, pct) => {
      const seen = perStage.get(stage) ?? [];
      seen.push(pct);
      perStage.set(stage, seen);
    });

    for (const stage of ['onsets', 'tempo', 'generate']) {
      const seen = perStage.get(stage);
      expect(seen, `stage ${stage} reported`).toBeDefined();
      const values = seen as number[];
      for (let i = 1; i < values.length; i++) {
        expect(values[i]).toBeGreaterThanOrEqual(values[i - 1]);
      }
      expect(values[values.length - 1]).toBeCloseTo(1, 6);
    }
  });

  it('is deterministic: identical input yields deep-equal results', () => {
    const durationSec = 8;
    const a = runPipeline(clickTrain(durationSec, 4, 0.3), SR, durationSec);
    const b = runPipeline(clickTrain(durationSec, 4, 0.3), SR, durationSec);
    expect(a).toEqual(b);
  });

  it('throws a user-friendly error when no steady tempo is detectable', () => {
    // 0.3s of silence yields too few STFT frames for any tempo candidate, so
    // estimateTempo returns the bpm<=0 sentinel and the pipeline rejects it.
    const pcm = new Float32Array(Math.round(0.3 * SR));
    expect(() => runPipeline(pcm, SR, 0.3)).toThrow(/tempo/i);
  });
});
