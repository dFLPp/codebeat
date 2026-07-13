/**
 * The music↔snippet MATCHER (the coverage contract's selection layer).
 *
 * The contract: the music must COVER the code — a phase ends when the last
 * character is typed, and the chart must have at least as many notes as the
 * problem has keys (N ≥ C). Music never loops; a chart too short for a
 * problem is simply NOT a valid pairing, and the UI says so. Music longer
 * than the code fades out under the finish. The ideal pairing covers the
 * code with up to ~60% headroom, ending near the music's natural arc.
 *
 * Pure and deterministic: same inputs ⇒ same ranking (ties break on id).
 */

/** Chart-note headroom over the cell count still considered a natural fit. */
export const PERFECT_FIT_MAX_RATIO = 1.6;

export type FitBadge =
  | { kind: 'perfect' }
  | { kind: 'tooShort' }
  | { kind: 'fade' };

/** How a pairing plays out under the coverage contract. */
export function fitBadge(cells: number, notes: number): FitBadge {
  if (notes < cells) return { kind: 'tooShort' };
  if (notes <= cells * PERFECT_FIT_MAX_RATIO) return { kind: 'perfect' };
  return { kind: 'fade' };
}

/** A pairing is playable only when the chart covers every key. */
export function fits(cells: number, notes: number): boolean {
  return cells > 0 && notes >= cells;
}

/**
 * Fit quality: 0 for UNPLAYABLE pairings (chart shorter than the code — the
 * contract forbids them), 1 inside the perfect band, decaying with fade
 * length beyond it.
 */
export function fitScore(cells: number, notes: number): number {
  if (cells <= 0 || notes <= 0) return 0;
  if (notes < cells) return 0;
  const ratio = notes / cells;
  if (ratio <= PERFECT_FIT_MAX_RATIO) return 1;
  return Math.max(0.1, PERFECT_FIT_MAX_RATIO / ratio);
}

export interface MatchCandidate {
  /** Stable identifier (track id / file hash) — deterministic tiebreak. */
  id: string;
  /** Chart note count for the difficulty being played. */
  notes: number;
}

export interface MatchResult<T extends MatchCandidate> {
  candidate: T;
  score: number;
  badge: FitBadge;
}

/**
 * Rank candidates for a snippet of `cells` keys: best fit first, ties by id.
 * Returns [] only for an empty candidate list.
 */
export function rankMatches<T extends MatchCandidate>(
  cells: number,
  candidates: readonly T[],
): Array<MatchResult<T>> {
  return candidates
    .map((candidate) => ({
      candidate,
      score: fitScore(cells, candidate.notes),
      badge: fitBadge(cells, candidate.notes),
    }))
    .sort((a, b) => b.score - a.score || a.candidate.id.localeCompare(b.candidate.id));
}

/** The auto-match pick, or null when the library is empty. */
export function matchTrack<T extends MatchCandidate>(
  cells: number,
  candidates: readonly T[],
): MatchResult<T> | null {
  return rankMatches(cells, candidates)[0] ?? null;
}
