import { describe, expect, it } from 'vitest';
import fixture from '../data/fixtures/edm-envelope.json';
import {
  autocorrBpm,
  estimateTempo,
  gridFitScore,
  octavePlausibility,
  refineGridPhaseByKick,
} from './tempo';

/** Reference envelope frame rate for the bundled 22050/512 pipeline. */
const FPS = 22050 / 512;

/**
 * Build an onset envelope by stamping a small triangular bump (peak +/- one
 * frame) of the given amplitude at each `{ t, s }`. This gives the
 * autocorrelation clean, periodic energy to lock onto while keeping the onset
 * TIMES exact for the grid-fit stage.
 */
function envelopeFromOnsets(
  onsets: Array<{ t: number; s: number }>,
  durationSec: number,
  fps: number,
): Float32Array {
  const n = Math.round(durationSec * fps);
  const env = new Float32Array(n);
  for (const o of onsets) {
    const f = Math.round(o.t * fps);
    if (f >= 0 && f < n) env[f] += o.s;
    if (f - 1 >= 0 && f - 1 < n) env[f - 1] += 0.5 * o.s;
    if (f + 1 >= 0 && f + 1 < n) env[f + 1] += 0.5 * o.s;
  }
  return env;
}

describe('gridFitScore', () => {
  it('returns 1 when every onset sits exactly on the half-beat grid', () => {
    // 120 BPM: beat 0.5s, half-beat 0.25s. Onsets on the half-beat grid, phase 0.
    const onsets = [0, 0.25, 0.5, 0.75, 1.0].map((t) => ({ t, s: 1 }));
    expect(gridFitScore(onsets, 120, 0)).toBeCloseTo(1, 10);
  });

  it('returns 0 when all onsets fall between grid points (beyond 30ms)', () => {
    // Half-beat 0.25s; onsets offset by 0.125s (max distance from any grid point).
    const onsets = [0.125, 0.375, 0.625].map((t) => ({ t, s: 1 }));
    expect(gridFitScore(onsets, 120, 0)).toBeCloseTo(0, 10);
  });

  it('is strength-weighted: only the on-grid onset counts', () => {
    const onsets = [
      { t: 0, s: 0.8 }, // on grid
      { t: 0.125, s: 0.2 }, // off grid (125ms from nearest grid point)
    ];
    expect(gridFitScore(onsets, 120, 0)).toBeCloseTo(0.8, 10);
  });

  it('returns 0 for empty onsets and for non-positive bpm', () => {
    expect(gridFitScore([], 128, 0)).toBe(0);
    expect(gridFitScore([{ t: 1, s: 1 }], 0, 0)).toBe(0);
    expect(gridFitScore([{ t: 1, s: 1 }], -5, 0)).toBe(0);
  });
});

describe('estimateTempo — synthetic 128 BPM', () => {
  it('recovers 128 BPM and refines the autocorrelation sideband up to it', () => {
    // A realistic 128 BPM pattern: strong quarter-note onsets plus weaker
    // off-beat eighths (0.234375s subdivision), phase 0.1s. The eighth
    // subdivision is what makes 128 recoverable at all: a *pure* quarter-note
    // train (onsets only every 0.46875s) is octave-ambiguous — the half-beat
    // grid of 64 BPM has exactly that 0.46875s spacing, so 64 and 128 tie and
    // the lower octave wins (see the octave-trap test). The bundled golden
    // track behaves the same way: its eighth onsets let 128 beat 64.
    // 0.46875 = 15/32 and 0.234375 = 15/64 are exact in binary doubles.
    const beat = 60 / 128; // 0.46875s
    const half = beat / 2; // 0.234375s
    const offset = 0.1;
    const onsets: Array<{ t: number; s: number }> = [];
    for (let t = offset; t < 20; t += beat) {
      onsets.push({ t, s: 1.0 }); // strong quarter-note downbeat
      if (t + half < 20) onsets.push({ t: t + half, s: 0.5 }); // weak off-beat eighth
    }
    const env = envelopeFromOnsets(onsets, 20, FPS);

    const raw = autocorrBpm(env, FPS);
    const est = estimateTempo(onsets, env, FPS);

    // Autocorrelation alone lands on a 0.25-resolution sideband (126.25); the
    // mandatory grid-fit refinement snaps it to exactly 128.
    expect(raw).not.toBe(128);
    expect(est.bpm).toBe(128);
    expect(est.confidence).toBeGreaterThan(0.9);
    // Phase is recovered to within the 30ms snap tolerance. (A clean grid gives
    // a plateau of equally-good offsets; the scan reports the first, so the
    // value sits up to one snap tolerance below the true phase — the same 30ms
    // tolerance the golden test uses.)
    expect(Math.abs(est.gridOffset - offset)).toBeLessThanOrEqual(0.03);
    // Non-vacuous octave discrimination: 128 was chosen over the tied-lower 64
    // precisely because 64's coarser half-beat grid misses the weak off-beats.
    expect(est.confidence).toBeGreaterThan(gridFitScore(onsets, 64, est.gridOffset));
  });
});

describe('estimateTempo — octave decisions', () => {
  it('reads a mildly strong/weak event train at face value: every event is a beat', () => {
    // Onsets alternating strong/weak every 0.46875s. Both 64 BPM (events =
    // its eighths) and 128 BPM (events = its beats) capture every onset, so
    // grid fit alone CANNOT decide — and this code used to hand the tie to
    // the lower octave by candidate-insertion order, which is exactly how
    // half the bundled library ended up at half tempo. The evidence that
    // does decide: 128's off-beats (its sixteenth positions) are silent,
    // while 64's off-beats carry 0.7-strength events — off-beats that loud
    // mean "those are really beats". A 0.47s tap interval is comfortably
    // inside the human tapping range, so 128 is also the reading a listener
    // would give. 0.46875 = 15/32 is exact in binary doubles.
    const spacing = 60 / 128; // 0.46875s
    const onsets: Array<{ t: number; s: number }> = [];
    let n = 0;
    for (let t = 0; t < 20; t += spacing, n++) {
      onsets.push({ t, s: n % 2 === 0 ? 1.0 : 0.7 });
    }
    const env = envelopeFromOnsets(onsets, 20, FPS);

    const est = estimateTempo(onsets, env, FPS);

    expect(est.bpm).toBe(128);
    expect(est.confidence).toBeGreaterThan(0.9);
    // Genuine grid-fit tie between the octaves — proving the choice above
    // came from octave plausibility, not from fit.
    expect(gridFitScore(onsets, 64, est.gridOffset)).toBeGreaterThan(0.9);
    expect(gridFitScore(onsets, 128, est.gridOffset)).toBeGreaterThan(0.9);
    expect(octavePlausibility(onsets, 128, est.gridOffset)).toBeGreaterThan(
      octavePlausibility(onsets, 64, est.gridOffset),
    );
  });

  it('reads a pure quarter-note pulse at face value: neither halved nor doubled', () => {
    // A bare 80 BPM quarter-note train (0.75s spacing), nothing else. The
    // fits of 80 and 160 tie at 1.0 (160's beat grid contains the events),
    // and 40 is out of range. 160's own beats are half empty, so
    // plausibility keeps 80 — the tempo you would tap.
    const onsets: Array<{ t: number; s: number }> = [];
    for (let t = 0; t < 24; t += 0.75) onsets.push({ t, s: 1 });
    const env = envelopeFromOnsets(onsets, 24, FPS);

    const est = estimateTempo(onsets, env, FPS);

    expect(est.bpm).toBe(80);
    expect(est.confidence).toBeGreaterThan(0.9);
    expect(gridFitScore(onsets, 160, est.gridOffset)).toBeGreaterThan(0.9);
  });

  it('the kick anchors the octave: a busy ornament layer does not double the tempo', () => {
    // 100 BPM with the kick on every quarter (low band) and a busy hat layer
    // on every eighth at 0.8 strength (full band). On the FULL-BAND onsets the
    // double reading looks more plausible — 200's beats are all occupied and
    // its off-beats (the sixteenths) are silent, while 100's off-beats carry
    // the 0.8 hats — which is precisely how chiptune arpeggios and ragtime
    // eighths used to double real tracks. The low band is the felt pulse:
    // at 200 the kick occupies every OTHER beat, at 100 every beat.
    const beat = 60 / 100; // 0.6s
    const low: Array<{ t: number; s: number }> = [];
    const full: Array<{ t: number; s: number }> = [];
    for (let t = 0; t < 24; t += beat) {
      low.push({ t, s: 1 });
      full.push({ t, s: 1 });
      if (t + beat / 2 < 24) full.push({ t: t + beat / 2, s: 0.8 });
    }
    const env = envelopeFromOnsets(full, 24, FPS);

    const withKick = estimateTempo(full, env, FPS, low);
    expect(withKick.bpm).toBe(100);
    expect(withKick.confidence).toBeGreaterThan(0.9);

    // Contrast, documenting WHY the low band must anchor this decision: on
    // full-band evidence alone the same input reads at (essentially) double.
    const withoutKick = estimateTempo(full, env, FPS);
    expect(withoutKick.bpm).toBeGreaterThan(195);
  });
});

describe('estimateTempo — GOLDEN fixture', () => {
  it('reproduces the reference bpm/offset/confidence on the bundled track', () => {
    const envelope = Float32Array.from(fixture.envelope as number[]);
    const onsets = fixture.onsets as Array<{ t: number; s: number }>;
    const fps = fixture.sr / fixture.hop;

    const est = estimateTempo(onsets, envelope, fps);

    expect(Math.abs(est.bpm - 128)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(est.gridOffset - 0.016)).toBeLessThanOrEqual(0.03);
    expect(est.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it('is deterministic across repeated calls on the same input', () => {
    const envelope = Float32Array.from(fixture.envelope as number[]);
    const onsets = fixture.onsets as Array<{ t: number; s: number }>;
    const fps = fixture.sr / fixture.hop;
    expect(estimateTempo(onsets, envelope, fps)).toEqual(estimateTempo(onsets, envelope, fps));
  });
});

describe('estimateTempo — edge cases', () => {
  it('handles empty onsets without throwing and reports zero confidence', () => {
    const envelope = Float32Array.from(fixture.envelope as number[]);
    const fps = fixture.sr / fixture.hop;
    const est = estimateTempo([], envelope, fps);
    // A tempo is still estimable from the envelope, but with no onsets there is
    // nothing to grid-fit, so confidence is 0 and the phase defaults to 0.
    expect(Number.isFinite(est.bpm)).toBe(true);
    expect(est.bpm).toBeGreaterThanOrEqual(60);
    expect(est.bpm).toBeLessThanOrEqual(200);
    expect(est.gridOffset).toBe(0);
    expect(est.confidence).toBe(0);
  });

  it('handles an envelope too short for any tempo lag without throwing', () => {
    // Only a handful of frames: every 60-200 BPM lag exceeds the frame count, so
    // no autocorrelation candidate is valid. The result is the deterministic
    // "no tempo" sentinel (bpm 0), and all fields stay finite.
    const envelope = new Float32Array([0, 1, 0.5, 0, 1]);
    const onsets = [
      { t: 0.02, s: 1 },
      { t: 0.06, s: 1 },
    ];
    const est = estimateTempo(onsets, envelope, 22050 / 512);
    expect(est.bpm).toBe(0);
    expect(Number.isFinite(est.gridOffset)).toBe(true);
    expect(est.confidence).toBeGreaterThanOrEqual(0);
    expect(est.confidence).toBeLessThanOrEqual(1);
  });
});

describe('refineGridPhaseByKick', () => {
  const FPS = 22050 / 512;

  /** Low-band envelope with unit peaks at phase + k*beat. */
  function kickEnvelope(durationSec: number, beat: number, phase: number): Float32Array {
    const env = new Float32Array(Math.round(durationSec * FPS));
    for (let t = phase; t < durationSec; t += beat) {
      const f = Math.round(t * FPS);
      if (f < env.length) env[f] = 1;
    }
    return env;
  }

  it('flips a grid locked half a beat off the kick', () => {
    const bpm = 120; // beat 0.5s — kicks at 0.25, 0.75, ...
    const env = kickEnvelope(20, 0.5, 0.25);
    expect(refineGridPhaseByKick(env, FPS, bpm, 0)).toBeCloseTo(0.25, 3);
  });

  it('keeps a grid already on the kick, and keeps ambiguous phases stable', () => {
    const bpm = 120;
    const onKick = kickEnvelope(20, 0.5, 0.1);
    expect(refineGridPhaseByKick(onKick, FPS, bpm, 0.1)).toBe(0.1);
    // Equal energy at both parities: no flip.
    const both = kickEnvelope(20, 0.25, 0.05);
    expect(refineGridPhaseByKick(both, FPS, bpm, 0.05)).toBe(0.05);
    // Degenerate inputs pass through.
    expect(refineGridPhaseByKick(new Float32Array(0), FPS, bpm, 0.2)).toBe(0.2);
    expect(refineGridPhaseByKick(onKick, FPS, 0, 0.2)).toBe(0.2);
  });
});
