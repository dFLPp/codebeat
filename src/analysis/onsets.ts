import { fftInPlace } from './fft';

/** STFT window size, in samples. */
export const STFT_WINDOW = 2048;
/** STFT hop size, in samples. */
export const STFT_HOP = 512;

/** Frequency-band split of the spectral flux (see BAND_EDGES_HZ). */
export interface BandEnvelopes {
  /** ~20–160Hz: kick / bass fundamentals — the human pulse anchor. */
  low: Float32Array;
  /** ~160–2000Hz: snare body, synth stabs, vocals. */
  mid: Float32Array;
  /** ~2000Hz+: hats, transient tops. */
  high: Float32Array;
}

/** A picked onset with full-band and per-band normalized strengths [0,1]. */
export interface Onset {
  t: number;
  s: number;
  low: number;
  mid: number;
  high: number;
}

/** Onsets picked independently per frequency band (see pickOnsets). */
export interface BandOnsets {
  low: Array<{ t: number; s: number }>;
  mid: Array<{ t: number; s: number }>;
  high: Array<{ t: number; s: number }>;
}

export interface OnsetAnalysis {
  /** Smoothed spectral-flux envelope, one value per STFT frame. */
  envelope: Float32Array;
  /** Smoothed per-band flux envelopes on the same frame timeline. */
  bands: BandEnvelopes;
  /** Seconds per frame center: frameTime(i) = (i * HOP + WINDOW/2) / sr. */
  frameTimes: Float32Array;
  /** Picked onsets, strengths normalized to [0,1]. */
  onsets: Onset[];
  /**
   * Onsets picked independently PER BAND. The full-band picker starves in
   * dense mixes (its adaptive threshold rides the whole mix's flux), so a
   * kick can be inaudible to it while dominating the low band. Per-band
   * picking is what beat-support decisions must use.
   */
  bandOnsets: BandOnsets;
  /**
   * Onsets of the UPPER VOICES — mid ∪ high, deduped. A proxy for "the melody
   * and the things playing over the bass", which is what a human charts: the
   * hand-authored reference charts track the lead instrument's rhythm, not the
   * aggregate mix. (An honest proxy, not source separation: a snare lands in
   * `mid` too. It is the bass/kick that this excludes.)
   *
   * These are the chart editor's GHOST CANDIDATES: every attack the player might
   * want to chart, drawn on the timeline for them to accept or ignore. Finding
   * the attacks is mechanical and the machine is better at it; deciding which
   * ones are music is not, and the machine is measurably worse at it (see the
   * note above THERE IS NO BREAKDOWN GATE in generate.ts).
   */
  leadOnsets: Array<{ t: number; s: number }>;
  /** 0.5s-block RMS energy curve. */
  energy: Array<{ t: number; rms: number }>;
}

/** Band boundaries in Hz: [low end, low/mid split, mid/high split]. */
export const BAND_EDGES_HZ = [20, 160, 2000] as const;

/**
 * STFT spectral-flux onset analysis.
 *
 * Faithful port of `scripts/chart-assist.mjs`: Hann-windowed 2048/512 STFT,
 * half-wave-rectified spectral flux, 3-frame moving-average smoothing, adaptive
 * peak picking (mean + 1.5σ over a ±1s window) with a 50ms minimum onset
 * separation, and a 0.5s-block RMS energy curve. Fully deterministic.
 *
 * @param onProgress optional callback invoked roughly every 200 frames with the
 *                   fraction of frames processed so far, ending at 1.
 */
export function analyzeOnsets(
  pcm: Float32Array,
  sampleRate: number,
  onProgress?: (pct: number) => void,
): OnsetAnalysis {
  const WINDOW = STFT_WINDOW;
  const HOP = STFT_HOP;
  const SR = sampleRate;

  // Hann window.
  const hann = new Float32Array(WINDOW);
  for (let i = 0; i < WINDOW; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (WINDOW - 1)));
  }

  const nFrames = Math.max(0, Math.floor((pcm.length - WINDOW) / HOP) + 1);
  const bins = WINDOW / 2;
  const binHz = SR / WINDOW;
  const lowFrom = Math.max(1, Math.round(BAND_EDGES_HZ[0] / binHz));
  const midFrom = Math.round(BAND_EDGES_HZ[1] / binHz);
  const highFrom = Math.round(BAND_EDGES_HZ[2] / binHz);
  let prevMag = new Float32Array(bins);
  const flux = new Float32Array(nFrames);
  const fluxLow = new Float32Array(nFrames);
  const fluxMid = new Float32Array(nFrames);
  const fluxHigh = new Float32Array(nFrames);
  const re = new Float32Array(WINDOW);
  const im = new Float32Array(WINDOW);

  for (let f = 0; f < nFrames; f++) {
    const off = f * HOP;
    for (let i = 0; i < WINDOW; i++) {
      re[i] = pcm[off + i] * hann[i];
      im[i] = 0;
    }
    fftInPlace(re, im);
    let sum = 0;
    let sumLow = 0;
    let sumMid = 0;
    let sumHigh = 0;
    const mag = new Float32Array(bins);
    for (let b = 0; b < bins; b++) {
      mag[b] = Math.hypot(re[b], im[b]);
      const d = mag[b] - prevMag[b];
      if (d > 0) {
        sum += d; // half-wave-rectified magnitude increase
        if (b >= highFrom) sumHigh += d;
        else if (b >= midFrom) sumMid += d;
        else if (b >= lowFrom) sumLow += d;
      }
    }
    flux[f] = sum;
    fluxLow[f] = sumLow;
    fluxMid[f] = sumMid;
    fluxHigh[f] = sumHigh;
    prevMag = mag;
    if (onProgress && (f % 200 === 0 || f === nFrames - 1)) {
      onProgress((f + 1) / nFrames);
    }
  }

  // 3-frame moving-average smoothing (full-band and per band).
  const smooth = (src: Float32Array): Float32Array => {
    const out = new Float32Array(nFrames);
    for (let f = 0; f < nFrames; f++) {
      out[f] = (src[Math.max(0, f - 1)] + src[f] + src[Math.min(nFrames - 1, f + 1)]) / 3;
    }
    return out;
  };
  const env = smooth(flux);
  const bands: BandEnvelopes = {
    low: smooth(fluxLow),
    mid: smooth(fluxMid),
    high: smooth(fluxHigh),
  };

  const frameTimes = new Float32Array(nFrames);
  for (let f = 0; f < nFrames; f++) frameTimes[f] = (f * HOP + WINDOW / 2) / SR;
  const frameTime = (f: number): number => (f * HOP + WINDOW / 2) / SR;

  /**
   * Adaptive peak picking: local maximum above mean + 1.5σ over a ±1s window,
   * with a 50ms minimum separation between accepted onsets. Shared by the
   * full-band and per-band envelopes.
   */
  const LOCAL = Math.round((1.0 * SR) / HOP); // ±1s in frames
  function pickOnsets(source: Float32Array): Array<{ t: number; s: number; frame: number }> {
    const picked: Array<{ t: number; s: number; frame: number }> = [];
    for (let f = 1; f < nFrames - 1; f++) {
      if (source[f] <= source[f - 1] || source[f] < source[f + 1]) continue;
      const lo = Math.max(0, f - LOCAL);
      const hi = Math.min(nFrames, f + LOCAL);
      let mean = 0;
      for (let i = lo; i < hi; i++) mean += source[i];
      mean /= hi - lo;
      let sd = 0;
      for (let i = lo; i < hi; i++) sd += (source[i] - mean) ** 2;
      sd = Math.sqrt(sd / (hi - lo));
      if (source[f] > mean + 1.5 * sd) {
        const t = frameTime(f);
        const last = picked[picked.length - 1];
        if (last === undefined || t - last.t >= 0.05) {
          picked.push({ t: +t.toFixed(4), s: source[f], frame: f });
        }
      }
    }
    return picked;
  }

  const onsets: Array<Onset & { frame: number }> = pickOnsets(env).map((o) => ({
    ...o,
    low: 0,
    mid: 0,
    high: 0,
  }));

  const normalizeBand = (src: Float32Array): Array<{ t: number; s: number }> => {
    const picked = pickOnsets(src);
    const max = picked.reduce((m, o) => Math.max(m, o.s), 1e-9);
    return picked.map((o) => ({ t: o.t, s: +(o.s / max).toFixed(4) }));
  };
  const bandOnsets: BandOnsets = {
    low: normalizeBand(bands.low),
    mid: normalizeBand(bands.mid),
    high: normalizeBand(bands.high),
  };

  // Normalize strengths to [0,1] — full-band and per band (each band against
  // its own peak, so a quiet hat still reads as a strong HIGH event).
  const maxS = onsets.reduce((m, o) => Math.max(m, o.s), 1e-9);
  const maxBand = { low: 1e-9, mid: 1e-9, high: 1e-9 };
  for (let f = 0; f < nFrames; f++) {
    if (bands.low[f] > maxBand.low) maxBand.low = bands.low[f];
    if (bands.mid[f] > maxBand.mid) maxBand.mid = bands.mid[f];
    if (bands.high[f] > maxBand.high) maxBand.high = bands.high[f];
  }
  const finished: Onset[] = onsets.map((o) => ({
    t: o.t,
    s: +(o.s / maxS).toFixed(4),
    low: +(bands.low[o.frame] / maxBand.low).toFixed(4),
    mid: +(bands.mid[o.frame] / maxBand.mid).toFixed(4),
    high: +(bands.high[o.frame] / maxBand.high).toFixed(4),
  }));

  // 0.5s-block RMS energy curve.
  const energy: Array<{ t: number; rms: number }> = [];
  const BLOCK = Math.round(0.5 * SR);
  for (let i = 0; i + BLOCK <= pcm.length; i += BLOCK) {
    let sum = 0;
    for (let j = i; j < i + BLOCK; j++) sum += pcm[j] * pcm[j];
    energy.push({ t: +(i / SR).toFixed(2), rms: +Math.sqrt(sum / BLOCK).toFixed(5) });
  }

  // The lead voice: mid ∪ high onsets, merged. Two bands hearing the same
  // attack (a synth stab has body AND top) must count once, or a bright mix
  // would read as twice as busy as a dark one.
  const merged = [...bandOnsets.mid, ...bandOnsets.high].sort((a, b) => a.t - b.t);
  const leadOnsets: Array<{ t: number; s: number }> = [];
  for (const o of merged) {
    const last = leadOnsets[leadOnsets.length - 1];
    if (last !== undefined && o.t - last.t < LEAD_MERGE_SEC) {
      if (o.s > last.s) last.s = o.s;
    } else {
      leadOnsets.push({ ...o });
    }
  }

  return {
    envelope: env,
    bands,
    frameTimes,
    onsets: finished,
    bandOnsets,
    leadOnsets,
    energy,
  };
}

/** Two upper-voice onsets closer than this are one attack heard in two bands. */
const LEAD_MERGE_SEC = 0.06;
