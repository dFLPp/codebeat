/**
 * Tempo estimation: BPM + grid phase from an onset envelope and picked onsets.
 *
 * Faithful port of the tempo/grid-fit section of `scripts/chart-assist.mjs`
 * (the validated Phase 3 reference). Two stages:
 *
 *  1. Autocorrelation of the onset envelope over 60-200 BPM in 0.25 steps,
 *     with a mild 1.05x preference for the 110-150 EDM band to break octave
 *     ties. This lands near the true tempo but can lock onto a 0.25-resolution
 *     sideband (observed on the reference track: 126.25 where 128 fit 96.8%).
 *  2. Mandatory grid-fit refinement. Candidates are {best/2, best, best*2},
 *     each widened by a relative window (see REFINE_WINDOW_FRAC) in 0.5 steps;
 *     for each we scan the phase offset in 2ms steps and score how much onset
 *     strength falls within 30ms of the half-beat grid.
 *  3. Octave selection. Grid fit alone CANNOT choose between a tempo and its
 *     double: the double's half-beat grid is a superset of the true grid, so
 *     its fit is always >= the true tempo's, and it wins strictly on any track
 *     with 16th-note content. Nor can it choose against the half on a plain
 *     quarter-note pulse, where both fits tie at 1.0 (this code used to break
 *     that tie by candidate-insertion order — raw/2 first — so half-tempo won
 *     every time). So: candidates whose fit is within FIT_BAND of the best
 *     explain comparably much of the music, and among THOSE the octave is
 *     chosen by {@link octavePlausibility} — the tempo a human would tap —
 *     with closeness to the autocorrelation prior, then lower BPM, as
 *     deterministic tie-breaks.
 *
 * Fully deterministic: no randomness, no Date, no locale/time dependence.
 */

/** Estimated tempo, grid phase, and grid-fit confidence. */
export interface TempoEstimate {
  /** Beats per minute, refined to 0.5 BPM resolution. */
  bpm: number;
  /** Phase of the beat grid, in seconds (first grid point), rounded to 1ms. */
  gridOffset: number;
  /** Grid-fit onset-energy fraction in [0,1]: onset strength within 30ms of the half-beat grid. */
  confidence: number;
}

const BPM_MIN = 60;
const BPM_MAX = 200;
const BPM_STEP = 0.25; // autocorrelation search resolution
const OFFSET_STEP = 0.002; // 2ms phase-scan step
const SNAP_TOL = 0.03; // 30ms snap tolerance
const PREF_LO = 110; // EDM-band preference window (inclusive)
const PREF_HI = 150;
const PREF_MULT = 1.05;

/**
 * Half-width of the grid-fit refinement window around each octave of the
 * autocorrelation estimate, as a FRACTION of that octave.
 *
 * Relative, not absolute. Autocorrelation searches integer frame lags, so its
 * resolution in BPM degrades with tempo: at 176 BPM one beat is only ~14.7
 * frames, and adjacent integer lags are 172.3 and 184.6 BPM — the true tempo is
 * not representable. A fixed +/-4 BPM window can therefore exclude the true
 * tempo from the candidate set entirely, and the fitter settles on a tempo
 * with a near-zero grid-fit score. 6% spans that quantization error at every
 * tempo in range.
 */
const REFINE_WINDOW_FRAC = 0.06;

/**
 * Candidates whose grid fit is within this (absolute, in onset-energy fraction)
 * of the best fit "explain the music comparably well" and advance to the
 * octave-plausibility decision. The margin absorbs what separates a tempo from
 * its double — the double only gains the track's 16th-note energy share, which
 * for pulse-driven music is small — while still letting a genuinely better
 * grid win outright on fit.
 */
const FIT_BAND = 0.08;

/** Scores within this of each other count as exactly tied. */
const FIT_EPS = 1e-6;

/**
 * Grid-fit onset-energy fraction in [0,1]: the fraction of total onset strength
 * whose nearest half-beat grid point (for `bpm`, phase `offset`) lies within
 * 30ms. This is both the grid-fit refinement score and the returned confidence.
 *
 * Because the denominator (total onset strength) is constant across bpm/offset
 * candidates, ranking by this fraction is equivalent to ranking by captured
 * strength, matching the reference's raw-sum scoring. Returns 0 when there are
 * no onsets or `bpm <= 0`.
 */
export function gridFitScore(
  onsets: Array<{ t: number; s: number }>,
  bpm: number,
  offset: number,
): number {
  if (bpm <= 0) return 0;
  const half = 60 / bpm / 2; // half-beat spacing, seconds
  let captured = 0;
  let total = 0;
  for (const o of onsets) {
    total += o.s;
    const k = Math.round((o.t - offset) / half);
    if (k < 0) continue;
    const dist = Math.abs(o.t - (offset + k * half));
    if (dist < SNAP_TOL) captured += o.s;
  }
  return total > 0 ? captured / total : 0;
}

/**
 * Raw autocorrelation BPM estimate over 60-200 BPM in 0.25 steps, with the
 * 110-150 EDM-band preference. Returns 0 when the envelope is too short for any
 * candidate lag to fit.
 *
 * Exported because it is the TEMPO PRIOR that breaks octave ties in
 * {@link estimateTempo} — and because the test suite needs the real function,
 * not a copy of it that can drift.
 */
export function autocorrBpm(envelope: Float32Array, framesPerSecond: number): number {
  const n = envelope.length;
  let bestBpm = 0;
  let bestScore = -Infinity;
  // 60 and 0.25 are exact in binary doubles, so bpm hits each grid value exactly.
  for (let bpm = BPM_MIN; bpm <= BPM_MAX; bpm += BPM_STEP) {
    const lag = (60 / bpm) * framesPerSecond;
    const l0 = Math.round(lag);
    if (l0 < 1 || l0 >= n - 1) continue;
    let score = 0;
    let count = 0;
    for (let f = 0; f + l0 < n; f++) {
      score += envelope[f] * envelope[f + l0];
      count++;
    }
    if (count === 0) continue;
    score /= count;
    if (bpm >= PREF_LO && bpm <= PREF_HI) score *= PREF_MULT;
    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
    }
  }
  return bestBpm;
}

/** Max onset strength within the snap tolerance of `t`, or 0 when nothing sounds there. */
function strengthNear(sorted: Array<{ t: number; s: number }>, t: number): number {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].t < t - SNAP_TOL) lo = mid + 1;
    else hi = mid - 1;
  }
  let best = 0;
  for (let i = lo; i < sorted.length && sorted[i].t <= t + SNAP_TOL; i++) {
    if (sorted[i].s > best) best = sorted[i].s;
  }
  return best;
}

/**
 * OCTAVE PLAUSIBILITY in [0,1]: is this tempo the one a human would tap?
 *
 * The asymmetry that separates a tempo from its octaves is what sits on the
 * candidate's own off-beats:
 *
 *   - correct tempo:  beats occupied, off-beats empty      -> 1.0 * (1 - 0)   = 1.0
 *   - HALF the tempo: beats occupied, off-beats ALSO full  -> 1.0 * (1 - 1.0) = 0.0
 *     (what it calls off-beats are really beats)
 *   - DOUBLE the tempo: half its beats are empty           -> 0.5 * (1 - 0)   = 0.5
 *
 * So `beatOccupancy * (1 - offBeatOccupancy)` peaks at the tempo a listener
 * actually feels, and it degrades gracefully rather than flipping: a genuinely
 * slow track with weak off-beat eighths (say 0.25) still prefers the slow
 * reading (1.0 * 0.75 = 0.75) over the fast one (mean(1.0, 0.25) = 0.63),
 * while a track whose "off-beats" are as loud as its beats is correctly read
 * as being twice as fast.
 *
 * Occupancy is ENERGY-weighted (onset strengths are normalized to [0,1]), not
 * a count, so a grid position where something barely happens does not count
 * the same as one where the kick lands.
 *
 * WHICH onsets to feed it matters as much as the formula. On the full-band
 * onsets a steady ornament layer — chiptune arpeggios, a ragtime melody
 * running eighths — fills the true tempo's off-beats with energy and makes
 * the DOUBLE reading look like the felt pulse. The felt pulse anchor is the
 * LOW band (kick / bass), the same evidence {@link refineGridPhaseByKick}
 * trusts for phase: at the true tempo the kick occupies (nearly) every beat,
 * at double tempo it occupies every other one. {@link estimateTempo} therefore
 * evaluates plausibility on the low-band onsets when they exist, and only
 * falls back to the full-band picks on kickless material.
 */
export function octavePlausibility(
  onsets: Array<{ t: number; s: number }>,
  bpm: number,
  offset: number,
): number {
  if (bpm <= 0 || onsets.length === 0) return 0;
  const beat = 60 / bpm;
  const half = beat / 2;
  const last = onsets[onsets.length - 1].t;

  let beatSum = 0;
  let beatCount = 0;
  let offSum = 0;
  let offCount = 0;
  // Index-based stepping: accumulating `t += beat` would drift over a long track.
  for (let k = 0; ; k++) {
    const t = offset + k * beat;
    if (t > last) break;
    beatSum += strengthNear(onsets, t);
    beatCount++;
    const off = t + half;
    if (off <= last) {
      offSum += strengthNear(onsets, off);
      offCount++;
    }
  }
  if (beatCount === 0) return 0;

  const beatOccupancy = beatSum / beatCount;
  const offOccupancy = offCount > 0 ? offSum / offCount : 0;
  return Math.max(0, beatOccupancy * (1 - offOccupancy));
}

/** Octave distance between two tempos: 1 means one is double the other. */
function octaveDistance(bpm: number, reference: number): number {
  if (!(bpm > 0) || !(reference > 0)) return Infinity;
  return Math.abs(Math.log2(bpm / reference));
}

/** Best phase offset (2ms scan over one beat) for `bpm` and its grid-fit score. */
function bestOffset(
  onsets: Array<{ t: number; s: number }>,
  bpm: number,
): { offset: number; score: number } {
  const beat = 60 / bpm;
  let bestOff = 0;
  let bestScore = -Infinity;
  for (let off = 0; off < beat; off += OFFSET_STEP) {
    const score = gridFitScore(onsets, bpm, off);
    if (score > bestScore) {
      bestScore = score;
      bestOff = off;
    }
  }
  return { offset: bestOff, score: bestScore };
}

/**
 * Estimate tempo (BPM), beat-grid phase, and grid-fit confidence from picked
 * onsets and the onset envelope.
 *
 * @param onsets          Picked onsets `{ t: seconds, s: normalized strength }`.
 * @param envelope        Onset-strength envelope, one value per STFT frame.
 * @param framesPerSecond Envelope frame rate (sampleRate / hop).
 * @param lowOnsets       Low-band onset picks (kick / bass) — the felt-pulse
 *                        anchor for the octave decision. Optional; full-band
 *                        onsets stand in when absent or empty (kickless
 *                        material).
 */
export function estimateTempo(
  onsets: Array<{ t: number; s: number }>,
  envelope: Float32Array,
  framesPerSecond: number,
  lowOnsets?: Array<{ t: number; s: number }>,
): TempoEstimate {
  const rawBpm = autocorrBpm(envelope, framesPerSecond);
  const sorted = [...onsets].sort((a, b) => a.t - b.t);

  // Candidate set: {raw/2, raw, raw*2}, each widened by a RELATIVE window (see
  // REFINE_WINDOW_FRAC) and quantized to 0.5 BPM. Sorted, so nothing below can
  // depend on the order candidates happened to be inserted in — that ordering
  // dependence was the original halving bug (raw/2 was inserted first and won
  // every exact fit tie).
  const candidateSet = new Set<number>();
  for (const base of [rawBpm / 2, rawBpm, rawBpm * 2]) {
    if (base < 55 || base > 205) continue;
    const reach = base * REFINE_WINDOW_FRAC;
    const from = Math.round((base - reach) * 2) / 2;
    for (let c = from; c <= base + reach + 1e-9; c += 0.5) {
      const v = Math.round(c * 2) / 2;
      if (v >= BPM_MIN && v <= BPM_MAX) candidateSet.add(v);
    }
  }
  const candidates = [...candidateSet].sort((a, b) => a - b);

  // Phase-fit every candidate first: the octave decision needs to know the
  // best fit across ALL candidates before it can tell which of them explain
  // the music comparably well.
  const fitted = candidates.map((c) => {
    const { offset, score } = bestOffset(sorted, c);
    return { bpm: c, offset, score };
  });
  let maxFit = 0;
  for (const f of fitted) if (f.score > maxFit) maxFit = f.score;

  // Octave selection among comparably-fitting candidates: most plausible tap
  // tempo first, then closeness to the autocorrelation prior (a genuine
  // periodicity measurement), then lower BPM for pure determinism.
  //
  // Plausibility is judged on the low band (felt-pulse anchor) when it has
  // anything to say, and parity-blind: the phase that best fits ALL onsets can
  // sit half a beat off the kick (refineGridPhaseByKick corrects that LATER),
  // so each candidate gets the better of its two half-beat phase parities
  // rather than being punished for a phase decision that is not final yet.
  const pulseOnsets =
    lowOnsets !== undefined && lowOnsets.length > 0
      ? [...lowOnsets].sort((a, b) => a.t - b.t)
      : sorted;
  const plausibilityOf = (bpm: number, offset: number): number => {
    const beat = 60 / bpm;
    const flipped = (offset + beat / 2) % beat;
    return Math.max(
      octavePlausibility(pulseOnsets, bpm, offset),
      octavePlausibility(pulseOnsets, bpm, flipped),
    );
  };

  let chosen: { bpm: number; offset: number; score: number } | null = null;
  let chosenPlaus = -Infinity;
  for (const f of fitted) {
    if (f.score < maxFit - FIT_BAND) continue;
    const plaus = plausibilityOf(f.bpm, f.offset);
    let wins: boolean;
    if (chosen === null) wins = true;
    else if (plaus > chosenPlaus + FIT_EPS) wins = true;
    else if (plaus < chosenPlaus - FIT_EPS) wins = false;
    else {
      const d = octaveDistance(f.bpm, rawBpm);
      const dChosen = octaveDistance(chosen.bpm, rawBpm);
      if (d < dChosen - 1e-9) wins = true;
      else if (d > dChosen + 1e-9) wins = false;
      else wins = f.bpm < chosen.bpm;
    }
    if (wins) {
      chosen = f;
      chosenPlaus = plaus;
    }
  }

  const chosenBpm = chosen?.bpm ?? rawBpm;
  const chosenOffset = chosen?.offset ?? 0;
  const bpm = +chosenBpm.toFixed(2);
  const gridOffset = +chosenOffset.toFixed(3);
  const confidence = gridFitScore(sorted, bpm, gridOffset);
  return { bpm, gridOffset, confidence };
}

/**
 * Kick-anchored phase disambiguation. The grid fitter maximizes fit over ALL
 * onsets, so on tracks whose loudest transients sit on the off-beats (hats,
 * off-beat bass) it can lock the grid half a beat out of phase with the beat
 * a human taps. The human pulse anchor is the kick: given the low-band flux
 * envelope, test the fitted phase against its half-beat alternative and keep
 * whichever puts more kick energy on the beats.
 *
 * @param lowEnvelope     Low-band flux envelope (one value per STFT frame).
 * @param framesPerSecond Envelope frame rate (sampleRate / hop).
 */
export function refineGridPhaseByKick(
  lowEnvelope: Float32Array,
  framesPerSecond: number,
  bpm: number,
  gridOffset: number,
): number {
  if (!(bpm > 0) || lowEnvelope.length === 0) return gridOffset;
  const beat = 60 / bpm;
  const durationSec = lowEnvelope.length / framesPerSecond;

  const kickScore = (phase: number): number => {
    let sum = 0;
    let n = 0;
    for (let t = phase; t < durationSec; t += beat) {
      // ±35ms window around the beat catches the attack even with the STFT
      // window's temporal smearing.
      const from = Math.max(0, Math.floor((t - 0.035) * framesPerSecond));
      const to = Math.min(lowEnvelope.length, Math.ceil((t + 0.035) * framesPerSecond));
      let peak = 0;
      for (let f = from; f < to; f++) if (lowEnvelope[f] > peak) peak = lowEnvelope[f];
      sum += peak;
      n++;
    }
    return n > 0 ? sum / n : 0;
  };

  const alternative = (gridOffset + beat / 2) % beat;
  const keep = kickScore(gridOffset);
  const flipped = kickScore(alternative);
  // Require a clear majority to flip: on parity-ambiguous tracks the fitted
  // phase stays (stability beats churn).
  return flipped > keep * 1.25 ? +alternative.toFixed(3) : gridOffset;
}
