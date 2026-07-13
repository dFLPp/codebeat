import { describe, expect, it } from 'vitest';
import {
  foldBins,
  INITIAL_AGC,
  normalizeBars,
  SPECTRUM_BARS,
  SPECTRUM_IDLE_FLOOR,
  stepEnvelope,
} from './spectrum';

function flatSpectrum(bins: number, value: number): Uint8Array {
  return new Uint8Array(bins).fill(value);
}

describe('foldBins', () => {
  it('covers every non-DC bin exactly once (a flat spectrum folds flat)', () => {
    const bars = foldBins(flatSpectrum(128, 200), SPECTRUM_BARS);
    expect(bars).toHaveLength(SPECTRUM_BARS);
    for (const bar of bars) expect(bar).toBeCloseTo(200 / 255, 10);
  });

  it('is log-spaced: later bars aggregate strictly more bins', () => {
    // Mark exactly one bin hot; hot low bins produce taller (less diluted)
    // bars than hot high bins, because high bars average wider ranges.
    const lowHot = new Uint8Array(128);
    lowHot[1] = 255;
    const highHot = new Uint8Array(128);
    highHot[120] = 255;
    const low = foldBins(lowHot, SPECTRUM_BARS);
    const high = foldBins(highHot, SPECTRUM_BARS);
    expect(Math.max(...low)).toBeGreaterThan(Math.max(...high));
  });

  it('routes bass and treble to opposite ends', () => {
    const bass = new Uint8Array(128);
    bass[1] = 255;
    bass[2] = 255;
    const barsBass = foldBins(bass, SPECTRUM_BARS);
    expect(barsBass[0]).toBeGreaterThan(0);
    expect(barsBass[SPECTRUM_BARS - 1]).toBe(0);

    const treble = new Uint8Array(128);
    treble[127] = 255;
    const barsTreble = foldBins(treble, SPECTRUM_BARS);
    expect(barsTreble[SPECTRUM_BARS - 1]).toBeGreaterThan(0);
    expect(barsTreble[0]).toBe(0);
  });

  it('ignores the DC bin', () => {
    const dcOnly = new Uint8Array(128);
    dcOnly[0] = 255;
    expect(Math.max(...foldBins(dcOnly, SPECTRUM_BARS))).toBe(0);
  });

  it('degenerate inputs return silent bars, never throw', () => {
    expect(foldBins(new Uint8Array(0), SPECTRUM_BARS)).toHaveLength(SPECTRUM_BARS);
    expect(foldBins(new Uint8Array(1), SPECTRUM_BARS).every((b) => b === 0)).toBe(true);
    expect(foldBins(flatSpectrum(4, 255), 16)).toHaveLength(16);
  });
});

describe('stepEnvelope', () => {
  it('adopts the first frame outright (above the idle floor)', () => {
    const out = stepEnvelope(null, [0.5, 0], 0.016);
    expect(out[0]).toBeCloseTo(0.5, 10);
    expect(out[1]).toBe(SPECTRUM_IDLE_FLOOR);
  });

  it('attack is instant, decay is gradual', () => {
    const up = stepEnvelope([0.1, 0.1], [0.9, 0.9], 0.016);
    expect(up[0]).toBeCloseTo(0.9, 10);
    const down = stepEnvelope([0.9, 0.9], [0, 0], 0.016);
    expect(down[0]).toBeGreaterThan(0.8); // one 16ms frame barely moves it
    expect(down[0]).toBeLessThan(0.9);
  });

  it('decay is frame-rate independent (two half-steps ≈ one full step)', () => {
    const one = stepEnvelope([0.8], [0], 0.2)[0];
    const two = stepEnvelope(stepEnvelope([0.8], [0], 0.1), [0], 0.1)[0];
    expect(two).toBeCloseTo(one, 6);
  });

  it('settles at the idle floor, never zero', () => {
    let bars: number[] = [0.9];
    for (let i = 0; i < 400; i++) bars = stepEnvelope(bars, [0], 1 / 60);
    expect(bars[0]).toBe(SPECTRUM_IDLE_FLOOR);
  });

  it('clamps to 1 and guards a non-positive dt', () => {
    expect(stepEnvelope([0.5], [4], 0.016)[0]).toBe(1);
    const frozen = stepEnvelope([0.6], [0], 0);
    expect(frozen[0]).toBeCloseTo(0.6, 10);
  });
});

describe('normalizeBars (auto-gain)', () => {
  it('rescales a loud uniform mix down from saturation', () => {
    // Everything at 0.8 absolute — without AGC this painted a uniform corona.
    const { bars } = normalizeBars([0.8, 0.8, 0.4, 0.1], INITIAL_AGC, 0.016);
    expect(bars[0]).toBeCloseTo(1, 5); // the peak band hits full scale
    expect(bars[2]).toBeGreaterThan(0.3);
    expect(bars[2]).toBeLessThan(0.7); // mid band clearly BELOW the peak
    expect(bars[3]).toBeLessThan(0.15); // quiet band stays low
  });

  it('attack is instant, release is slow (peak adapts to quieter passages)', () => {
    let state = normalizeBars([0.9], INITIAL_AGC, 0.016);
    expect(state.agc.peak).toBeCloseTo(0.9, 5);
    // A quiet frame barely moves the peak down...
    state = normalizeBars([0.2], state.agc, 0.016);
    expect(state.agc.peak).toBeGreaterThan(0.85);
    // ...but many seconds of quiet re-scale the ring to the new level.
    let agc = state.agc;
    for (let i = 0; i < 600; i++) agc = normalizeBars([0.2], agc, 1 / 60).agc;
    expect(agc.peak).toBeLessThan(0.25);
  });

  it('silence never amplifies noise (peak floors, output clamps to 0)', () => {
    let agc = INITIAL_AGC;
    for (let i = 0; i < 600; i++) agc = normalizeBars([0.01], agc, 1 / 60).agc;
    const { bars } = normalizeBars([0.01], agc, 1 / 60);
    expect(bars[0]).toBe(0); // below the noise floor
  });

  it('is pure and frame-rate independent in release', () => {
    const one = normalizeBars([0.1], { peak: 0.9 }, 0.2).agc.peak;
    const half = normalizeBars([0.1], normalizeBars([0.1], { peak: 0.9 }, 0.1).agc, 0.1).agc.peak;
    expect(half).toBeCloseTo(one, 6);
  });
});
