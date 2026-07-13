/**
 * GROOVE MEASUREMENT — where inside the beat does THIS song put its notes?
 *
 * WHY THIS EXISTS. Every generator before this one placed notes on a fixed
 * half-beat grid: 8 slots per bar, beats and off-beats, nothing else. That is
 * a hidden assumption that the music divides its beat in TWO, and it is false
 * for most music. Measured against three hand-authored reference charts:
 *
 *   - 8bit Dungeon Boss divides the beat in two and four (straight 8ths and
 *     16ths). The half-beat grid can express it, and the hand chart and the
 *     generated chart AGREE on 71-77% of note placements.
 *   - Angevin B is compound: the beat divides in THREE (167ms triplet 8ths at
 *     120 BPM). Its drums autocorrelate POSITIVELY at beat/3 and beat*2/3 and
 *     NEGATIVELY at beat/2 and beat/4. On a half-beat grid every off-beat note
 *     lands 83ms from the nearest thing the music actually plays — inside the
 *     "ok" judgment window, so it registers as a hit while feeling wrong. This
 *     is exactly the reported "the notes happen while the music plays but are
 *     not in sync with the rhythm".
 *   - Cut and Run shuffles: its beat divides into a long-short pair (~58/42),
 *     so its notes sit near 0, 0.29, 0.5 and 0.79 of a beat. 82% of its
 *     melodic onsets are more than 40ms from ANY position a half-beat grid can
 *     address; the median is 113ms, a full judgment window away.
 *
 * So the subdivision is not a constant of the engine and not a per-genre
 * lookup — it is a PROPERTY OF THE TRACK, and it is measurable. Fold every
 * onset into a single beat, and the song tells you where its notes live.
 *
 * The output is a set of beat-relative positions (`fractions`), and everything
 * downstream — chart generation, and the editor's snap — places notes only
 * there. Same procedure for every track; three different answers.
 *
 * Deterministic: no randomness, no Date, no locale dependence.
 */

/** Positions within one beat that a song actually uses. Always starts at 0. */
export interface GrooveGrid {
  /** Beat-relative note positions in [0,1), ascending, `fractions[0] === 0`. */
  fractions: number[];
  /** Chance-corrected fit of the winning template, in [0,1]. */
  confidence: number;
  /** Which template won — for diagnostics and the registry. */
  name: GrooveName;
}

export type GrooveName =
  | 'binary-2'
  | 'binary-4'
  | 'ternary-3'
  | 'ternary-6'
  | 'swing-4';

/**
 * The grid every previous generator assumed. Also the fallback when the music
 * is too rhythmically vague to measure (see MIN_CONFIDENCE) — never guess a
 * fancy grid from weak evidence; an unmeasurable track is charted on the pulse.
 */
export const DEFAULT_GRID: readonly number[] = [0, 0.5];

/**
 * A candidate must beat chance by this much to be believed. Chance-corrected
 * fit is (observed - expected_by_chance) / (1 - expected_by_chance), so 0 means
 * "no better than scattering the onsets uniformly" and 1 means "every onset
 * lands on a template position".
 */
const MIN_CONFIDENCE = 0.12;

/**
 * A finer grid must beat a coarser one by this margin to be chosen. Chance
 * correction already punishes extra positions, but near-ties should resolve to
 * the SIMPLER grid: a coarse grid that is slightly wrong still yields a
 * playable pulse, while a spurious fine grid invites notes into slots the music
 * never plays.
 */
const COMPLEXITY_MARGIN = 0.04;

/**
 * Match tolerance around a template position, in seconds — a hair under half of
 * the tightest spacing any template uses (beat/6), so neighbouring positions of
 * even the finest grid can never both claim the same onset.
 */
function toleranceFor(beat: number): number {
  return Math.min(0.03, beat / 14);
}

/** Swing ratios probed for the shuffle template: the fraction of the half-beat
 * the long note takes. 0.5 is straight (identical to binary-4) and is excluded;
 * real shuffles run 0.55–0.70 (a hard 2:1 triplet swing is 0.667). */
const SWING_RATIOS = [0.55, 0.58, 0.61, 0.64, 0.67, 0.7] as const;

interface Template {
  name: GrooveName;
  fractions: number[];
  /**
   * Model complexity: how many positions, PLUS one for a free parameter. Swing
   * carries a free ratio, so it can always shade itself onto a straight grid
   * and score a hair better — it has to pay for that flexibility or it wins
   * every track. (Measured: 8bit Dungeon Boss, which is straight, scored 0.9985
   * as a swing against ~0.99 as straight 16ths.)
   */
  complexity: number;
}

/** Every grid the measurement can return, cheapest first (see `complexity`). */
function templates(): Template[] {
  const out: Template[] = [
    { name: 'binary-2', fractions: [0, 1 / 2], complexity: 2 },
    { name: 'ternary-3', fractions: [0, 1 / 3, 2 / 3], complexity: 3 },
    { name: 'binary-4', fractions: [0, 1 / 4, 1 / 2, 3 / 4], complexity: 4 },
  ];
  for (const r of SWING_RATIOS) {
    // Long-short pairs inside each half-beat: the second note of each pair is
    // pushed late by the swing ratio.
    out.push({ name: 'swing-4', fractions: [0, r / 2, 1 / 2, (1 + r) / 2], complexity: 5 });
  }
  out.push({
    name: 'ternary-6',
    fractions: [0, 1 / 6, 1 / 3, 1 / 2, 2 / 3, 5 / 6],
    complexity: 6,
  });
  return out;
}

/** Every template's chance-corrected fit — diagnostics, and the regeneration report. */
export function grooveScores(
  onsetTimes: readonly number[],
  bpm: number,
  gridOffset: number,
): Array<{ name: GrooveName; complexity: number; score: number }> {
  const phases = beatPhases(onsetTimes, bpm, gridOffset);
  if (phases === null) return [];
  const tolFrac = toleranceFor(60 / bpm) / (60 / bpm);
  const seen = new Map<string, { name: GrooveName; complexity: number; score: number }>();
  for (const t of templates()) {
    const score = chanceCorrectedFit(phases, t.fractions, tolFrac);
    const prev = seen.get(t.name);
    if (prev === undefined || score > prev.score) {
      seen.set(t.name, { name: t.name, complexity: t.complexity, score: +score.toFixed(4) });
    }
  }
  return [...seen.values()].sort((a, b) => a.complexity - b.complexity);
}

/** Onset positions within the beat, or null when there is too little to measure. */
function beatPhases(
  onsetTimes: readonly number[],
  bpm: number,
  gridOffset: number,
): number[] | null {
  if (!Number.isFinite(bpm) || bpm <= 0 || onsetTimes.length < MIN_ONSETS) return null;
  const beat = 60 / bpm;
  const phases: number[] = [];
  for (const t of onsetTimes) {
    if (!Number.isFinite(t)) continue;
    const p = ((t - gridOffset) / beat) % 1;
    phases.push(p < 0 ? p + 1 : p);
  }
  return phases.length < MIN_ONSETS ? null : phases;
}

/** Below this many onsets a track has no measurable groove. */
const MIN_ONSETS = 16;

/** Circular distance between two beat fractions, in [0, 0.5]. */
function circDist(a: number, b: number): number {
  const d = Math.abs(a - b) % 1;
  return d > 0.5 ? 1 - d : d;
}

/**
 * Fraction of `phases` within `tol` of any template position, corrected for the
 * coverage a template gets by chance alone (more positions = more coverage, so
 * an uncorrected score would always pick the finest grid).
 */
function chanceCorrectedFit(
  phases: readonly number[],
  fractions: readonly number[],
  tolFrac: number,
): number {
  if (phases.length === 0) return 0;
  let hits = 0;
  for (const p of phases) {
    for (const f of fractions) {
      if (circDist(p, f) <= tolFrac) {
        hits++;
        break;
      }
    }
  }
  const observed = hits / phases.length;
  const chance = Math.min(1, fractions.length * 2 * tolFrac);
  if (chance >= 1) return 0;
  return Math.max(0, (observed - chance) / (1 - chance));
}

/**
 * Measure the beat-relative positions this track's notes occupy.
 *
 * @param onsetTimes Every picked onset, in seconds (full-band ∪ per-band is
 *                   ideal — the more of the mix that votes, the sharper the
 *                   template).
 * @param bpm        Fitted tempo.
 * @param gridOffset Phase of the beat grid, in seconds (kick-anchored). The
 *                   onsets and this phase MUST come from the same detector, so
 *                   that detector latency cancels and position 0 really is the
 *                   beat.
 */
export function measureGroove(
  onsetTimes: readonly number[],
  bpm: number,
  gridOffset: number,
): GrooveGrid {
  const fallback: GrooveGrid = {
    fractions: [...DEFAULT_GRID],
    confidence: 0,
    name: 'binary-2',
  };
  const phases = beatPhases(onsetTimes, bpm, gridOffset);
  if (phases === null) return fallback;

  const beat = 60 / bpm;
  const tolFrac = toleranceFor(beat) / beat;

  // Cheapest-first walk. A MORE COMPLEX grid must clear the incumbent by
  // COMPLEXITY_MARGIN to replace it; an equal-or-simpler one only has to beat
  // it. So near-ties resolve to the simpler grid, and a fine (or swung) grid is
  // adopted only when the music genuinely plays there.
  let best: { template: Template; score: number } | null = null;
  for (const template of templates()) {
    const score = chanceCorrectedFit(phases, template.fractions, tolFrac);
    if (best === null) {
      best = { template, score };
      continue;
    }
    const costlier = template.complexity > best.template.complexity;
    if (score > best.score + (costlier ? COMPLEXITY_MARGIN : 0)) {
      best = { template, score };
    }
  }
  if (best === null || best.score < MIN_CONFIDENCE) return fallback;

  return {
    fractions: refine(phases, best.template.fractions, tolFrac).map((f) => +f.toFixed(4)),
    confidence: +best.score.toFixed(4),
    name: best.template.name,
  };
}

/** Supporting onsets a position needs before its measured mean is trusted. */
const REFINE_MIN_SUPPORT = 8;

/**
 * Pull each template position onto the onsets it actually captured.
 *
 * The template family is a coarse quantization of groove space — the swing
 * ratios are probed in steps the match tolerance cannot even resolve, so the
 * winning template's nominal position can sit a few milliseconds off the notes
 * it matched. Since the generator PLACES notes at these positions and the
 * editor SNAPS to them, "a few milliseconds off the music" is exactly the error
 * this whole module exists to remove. Position 0 stays pinned: it is the beat,
 * and its phase is the grid's own reference (fitted upstream against the kick).
 */
function refine(
  phases: readonly number[],
  fractions: readonly number[],
  tolFrac: number,
): number[] {
  return fractions.map((f, i) => {
    if (i === 0) return 0;
    let sum = 0;
    let n = 0;
    for (const p of phases) {
      // Signed circular offset of this onset from the position, in [-0.5, 0.5).
      let d = (p - f) % 1;
      if (d >= 0.5) d -= 1;
      if (d < -0.5) d += 1;
      if (Math.abs(d) <= tolFrac) {
        sum += d;
        n++;
      }
    }
    if (n < REFINE_MIN_SUPPORT) return f;
    const refined = (f + sum / n) % 1;
    return refined < 0 ? refined + 1 : refined;
  });
}

/** Nearest grid position to `t`, in seconds. The editor's snap and the
 * generator's slot times must agree exactly, so both go through this. */
export function snapToGrid(
  t: number,
  bpm: number,
  gridOffset: number,
  fractions: readonly number[],
): number {
  if (!Number.isFinite(bpm) || bpm <= 0 || fractions.length === 0) return Math.max(0, t);
  const beat = 60 / bpm;
  const beatIndex = Math.floor((t - gridOffset) / beat);
  let best = Math.max(0, t);
  let bestDist = Infinity;
  // Probe the neighbouring beats too: the nearest position to a note late in
  // beat k may be position 0 of beat k+1.
  for (let k = beatIndex - 1; k <= beatIndex + 1; k++) {
    for (const f of fractions) {
      const candidate = gridOffset + (k + f) * beat;
      if (candidate < 0) continue;
      const d = Math.abs(candidate - t);
      if (d < bestDist) {
        bestDist = d;
        best = candidate;
      }
    }
  }
  return best;
}
