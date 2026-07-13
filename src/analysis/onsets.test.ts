import { describe, expect, it } from 'vitest';
import { STFT_HOP, STFT_WINDOW, analyzeOnsets } from './onsets';

const SR = 22050;

/** Expected STFT frame count for a signal of `length` samples. */
function frameCount(length: number): number {
  return Math.max(0, Math.floor((length - STFT_WINDOW) / STFT_HOP) + 1);
}

/**
 * Synthetic percussive click train: 1-sample impulses each followed by a short
 * exponential decay tail, at `hz` clicks/second, starting at `offsetSec`.
 */
function clickTrain(
  durationSec: number,
  hz: number,
  offsetSec: number,
): { pcm: Float32Array; clickTimes: number[] } {
  const n = Math.round(SR * durationSec);
  const pcm = new Float32Array(n);
  const period = SR / hz;
  const decay = 40; // samples; ~1.8ms tail
  const clickTimes: number[] = [];
  for (let c = Math.round(offsetSec * SR); c < n; c += period) {
    const start = Math.round(c);
    clickTimes.push(start / SR);
    for (let j = 0; j < 256 && start + j < n; j++) {
      pcm[start + j] += Math.exp(-j / decay);
    }
  }
  return { pcm, clickTimes };
}

describe('analyzeOnsets', () => {
  it('exposes the STFT constants', () => {
    expect(STFT_WINDOW).toBe(2048);
    expect(STFT_HOP).toBe(512);
  });

  it('reports no onsets for silence', () => {
    const pcm = new Float32Array(SR * 5); // 5s of zeros
    const a = analyzeOnsets(pcm, SR);
    expect(a.onsets).toHaveLength(0);
    // Envelope still spans every frame; it is uniformly zero.
    expect(a.envelope).toHaveLength(frameCount(pcm.length));
    for (const v of a.envelope) expect(v).toBe(0);
  });

  it('detects each click in a 2Hz train over 5s, within 30ms, exact count', () => {
    const durationSec = 5;
    // Phase 0.30s: spectral-flux detection carries a ~1-frame (up to ~1 hop,
    // 23ms) group delay because the envelope peaks on the transient's rising
    // edge, one frame center before the impulse. All 10 clicks resolve within
    // 30ms at this phase; the count is exact regardless of phase.
    const { pcm, clickTimes } = clickTrain(durationSec, 2, 0.3);
    expect(clickTimes).toHaveLength(10);

    const a = analyzeOnsets(pcm, SR);

    // Exact count: one onset per click.
    expect(a.onsets).toHaveLength(clickTimes.length);

    // Each detected onset is within 30ms of its click (monotonic 1:1 pairing).
    for (let i = 0; i < clickTimes.length; i++) {
      expect(Math.abs(a.onsets[i].t - clickTimes[i])).toBeLessThan(0.03);
    }

    // Strengths are normalized to (0, 1].
    let sawOne = false;
    for (const o of a.onsets) {
      expect(o.s).toBeGreaterThan(0);
      expect(o.s).toBeLessThanOrEqual(1);
      if (o.s === 1) sawOne = true;
    }
    expect(sawOne).toBe(true); // the strongest onset normalizes to exactly 1
  });

  it('produces envelope/frameTimes of the frame-count length with correct centers', () => {
    const durationSec = 3;
    const { pcm } = clickTrain(durationSec, 2, 0.25);
    const a = analyzeOnsets(pcm, SR);
    const expected = frameCount(pcm.length);
    expect(a.envelope).toHaveLength(expected);
    expect(a.frameTimes).toHaveLength(expected);
    for (let f = 0; f < expected; f++) {
      expect(a.frameTimes[f]).toBeCloseTo((f * STFT_HOP + STFT_WINDOW / 2) / SR, 6);
    }
  });

  it('builds a 0.5s-block RMS energy curve of length floor(duration/0.5)', () => {
    const durationSec = 5;
    const { pcm } = clickTrain(durationSec, 2, 0.25);
    const a = analyzeOnsets(pcm, SR);
    expect(a.energy).toHaveLength(Math.floor(durationSec / 0.5));
    for (const e of a.energy) {
      expect(e.rms).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(e.t)).toBe(true);
    }
    // Block times advance by 0.5s.
    expect(a.energy[0].t).toBeCloseTo(0, 5);
    expect(a.energy[1].t).toBeCloseTo(0.5, 5);
  });

  it('reports monotonic progress ending at 1', () => {
    const { pcm } = clickTrain(2, 2, 0.25);
    const seen: number[] = [];
    analyzeOnsets(pcm, SR, (p) => seen.push(p));
    expect(seen.length).toBeGreaterThan(0);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    expect(seen[seen.length - 1]).toBeCloseTo(1, 6);
    expect(seen[0]).toBeGreaterThan(0);
  });
});

describe('band-split flux (multi-band onsets)', () => {
  /** Tone burst: `freqHz` sine for `lenSec` starting at `atSec`, with a sharp attack. */
  function burst(pcm: Float32Array, atSec: number, freqHz: number, lenSec = 0.06): void {
    const start = Math.round(atSec * SR);
    const len = Math.round(lenSec * SR);
    for (let j = 0; j < len && start + j < pcm.length; j++) {
      const decay = Math.exp(-j / (0.02 * SR));
      pcm[start + j] += decay * Math.sin((2 * Math.PI * freqHz * j) / SR);
    }
  }

  it('attributes low bursts to the low band and high bursts to the high band', () => {
    const pcm = new Float32Array(SR * 4);
    burst(pcm, 1.0, 80); // kick-like
    burst(pcm, 2.5, 5000); // hat-like
    const result = analyzeOnsets(pcm, SR);

    const near = (t: number) =>
      result.onsets.reduce(
        (best, o) => (Math.abs(o.t - t) < Math.abs(best.t - t) ? o : best),
        result.onsets[0],
      );
    const kick = near(1.0);
    const hat = near(2.5);
    expect(Math.abs(kick.t - 1.0)).toBeLessThan(0.08);
    expect(Math.abs(hat.t - 2.5)).toBeLessThan(0.08);
    expect(kick.low).toBeGreaterThan(0.8);
    expect(kick.high).toBeLessThan(0.35);
    expect(hat.high).toBeGreaterThan(0.8);
    expect(hat.low).toBeLessThan(0.35);
  });

  it('band envelopes share the frame timeline and peak at their burst', () => {
    const pcm = new Float32Array(SR * 3);
    burst(pcm, 1.5, 80);
    const { bands, envelope, frameTimes } = analyzeOnsets(pcm, SR);
    expect(bands.low).toHaveLength(envelope.length);
    expect(bands.mid).toHaveLength(envelope.length);
    expect(bands.high).toHaveLength(envelope.length);
    let peakFrame = 0;
    for (let f = 0; f < bands.low.length; f++) {
      if (bands.low[f] > bands.low[peakFrame]) peakFrame = f;
    }
    expect(Math.abs(frameTimes[peakFrame] - 1.5)).toBeLessThan(0.08);
  });
});

describe('per-band onset picking (bandOnsets)', () => {
  it('finds a kick the full-band picker can starve on, in the low band', () => {
    // Dense high-frequency bed (continuous hats) + periodic low kicks: the
    // full-band flux baseline rides the bed, but the low band sees the kicks.
    const pcm = new Float32Array(SR * 6);
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = 0.25 * Math.sin((2 * Math.PI * 6000 * i) / SR) * (0.7 + 0.3 * Math.sin(i / 50));
    }
    const kickTimes = [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5];
    for (const at of kickTimes) {
      const start = Math.round(at * SR);
      for (let j = 0; j < Math.round(0.05 * SR) && start + j < pcm.length; j++) {
        pcm[start + j] += 0.9 * Math.exp(-j / (0.015 * SR)) * Math.sin((2 * Math.PI * 70 * j) / SR);
      }
    }
    const { bandOnsets } = analyzeOnsets(pcm, SR);
    // Every kick is picked in the low band (±60ms).
    for (const at of kickTimes) {
      expect(
        bandOnsets.low.some((o) => Math.abs(o.t - at) < 0.06),
        `kick at ${at}s picked in low band`,
      ).toBe(true);
    }
    // And the low band does not hallucinate a dense stream from the hat bed.
    expect(bandOnsets.low.length).toBeLessThan(kickTimes.length * 3);
  });

  it('band onset strengths are normalized per band to [0,1]', () => {
    const pcm = new Float32Array(SR * 3);
    for (const at of [1, 2]) {
      const start = Math.round(at * SR);
      for (let j = 0; j < 1024 && start + j < pcm.length; j++) {
        pcm[start + j] += Math.exp(-j / 40) * Math.sin((2 * Math.PI * 5000 * j) / SR);
      }
    }
    const { bandOnsets } = analyzeOnsets(pcm, SR);
    expect(bandOnsets.high.length).toBeGreaterThan(0);
    for (const band of ['low', 'mid', 'high'] as const) {
      for (const o of bandOnsets[band]) {
        expect(o.s).toBeGreaterThanOrEqual(0);
        expect(o.s).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('lead voice (leadOnsets — the chart editor ghost candidates)', () => {
  /**
   * Sustained sine of `freqHz` over `[atSec, atSec+lenSec)`, with a 40ms
   * raised-cosine fade at each end. The fade is not cosmetic: an abruptly
   * started sine is a broadband CLICK, and the onset detector correctly hears
   * it — a bass tone that begins instantly would register a lead onset from its
   * own attack transient.
   */
  function tone(pcm: Float32Array, atSec: number, lenSec: number, freqHz: number, amp = 0.5): void {
    const start = Math.round(atSec * SR);
    const len = Math.round(lenSec * SR);
    const fade = Math.round(0.04 * SR);
    for (let j = 0; j < len && start + j < pcm.length; j++) {
      const rise = j < fade ? 0.5 * (1 - Math.cos((Math.PI * j) / fade)) : 1;
      const fall =
        j > len - fade ? 0.5 * (1 - Math.cos((Math.PI * (len - j)) / fade)) : 1;
      pcm[start + j] += amp * rise * fall * Math.sin((2 * Math.PI * freqHz * j) / SR);
    }
  }

  it('hears the upper voices and not the bass under them — the ghost candidates', () => {
    // A bass drone throughout, a lead line entering at 4s. The bass's own notes
    // must not become candidates; the lead's must.
    const pcm = new Float32Array(SR * 8);
    tone(pcm, 0, 8, 60, 0.7); // bass drone throughout
    for (const at of [4.5, 5.0, 5.5, 6.0, 6.5, 7.0]) tone(pcm, at, 0.25, 900, 0.7);
    const { leadOnsets } = analyzeOnsets(pcm, SR);
    expect(leadOnsets.length).toBeGreaterThanOrEqual(4);
    for (const o of leadOnsets) expect(o.t).toBeGreaterThan(3.9);
  });

  it('merges one attack heard in both mid and high into a single lead onset', () => {
    // A bright stab has body (mid) AND top (high); it is ONE note.
    const pcm = new Float32Array(SR * 4);
    for (const at of [1.0, 2.0, 3.0]) {
      const start = Math.round(at * SR);
      for (let j = 0; j < 1500 && start + j < pcm.length; j++) {
        const decay = Math.exp(-j / (0.02 * SR));
        pcm[start + j] +=
          decay * (Math.sin((2 * Math.PI * 700 * j) / SR) + Math.sin((2 * Math.PI * 4500 * j) / SR));
      }
    }
    const { leadOnsets, bandOnsets } = analyzeOnsets(pcm, SR);
    expect(bandOnsets.mid.length).toBeGreaterThan(0);
    expect(bandOnsets.high.length).toBeGreaterThan(0);
    // One lead onset per stab, not two.
    expect(leadOnsets.length).toBeLessThanOrEqual(bandOnsets.mid.length + bandOnsets.high.length - 2);
    for (const at of [1.0, 2.0, 3.0]) {
      expect(leadOnsets.some((o) => Math.abs(o.t - at) < 0.08)).toBe(true);
    }
    // Sorted ascending, strengths in range.
    for (let i = 1; i < leadOnsets.length; i++) {
      expect(leadOnsets[i].t).toBeGreaterThanOrEqual(leadOnsets[i - 1].t);
    }
    for (const o of leadOnsets) {
      expect(o.s).toBeGreaterThanOrEqual(0);
      expect(o.s).toBeLessThanOrEqual(1);
    }
  });

  it('offers no candidates for a bass-only track', () => {
    const pcm = new Float32Array(SR * 4);
    tone(pcm, 0, 4, 60, 0.8);
    const { leadOnsets, energy } = analyzeOnsets(pcm, SR);
    expect(leadOnsets).toHaveLength(0);
    const meanTotal = energy.reduce((s, e) => s + e.rms, 0) / energy.length;
    expect(meanTotal).toBeGreaterThan(0.1); // loud, but nothing above the bass
  });
});
