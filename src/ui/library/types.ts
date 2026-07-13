import type { TrackMeta } from '../../core/types';
import type { FitBadge } from '../../game/match';
import type { CachedTrack } from '../../persistence/db';

/** A cached track's metadata without its audio blob — the library card model. */
export type LibraryTrackSummary = Omit<CachedTrack, 'blob'>;

/**
 * Anything the library can play or chart-edit: a shipped track (static URL
 * audio, charts in the bundle) or a player upload (blob audio, charts in the
 * generated cache). Chart overrides apply to both, keyed by `meta.id` /
 * `track.fileHash` respectively.
 */
export type LibraryEntry =
  | { kind: 'bundled'; meta: TrackMeta }
  | { kind: 'upload'; track: LibraryTrackSummary };

/** The minimal problem shape handed to the play handler (corpus or custom). */
export interface PlayableProblem {
  id: string;
  title: string;
  code: string;
  lang: string;
}

/**
 * A problem whose keys a given chart can COVER, with how well it fits (see
 * game/match.ts). What the "pick a problem" side of a pairing offers.
 */
export interface FittingProblem {
  problem: PlayableProblem;
  cells: number;
  badge: FitBadge;
  score: number;
}

/**
 * A track whose chart covers a given problem, with how well it fits. The mirror
 * of {@link FittingProblem}: what the "pick your music" side offers.
 */
export interface FittingMusic {
  entry: LibraryEntry;
  /** Track id (bundled) or file hash (upload) — the stable tiebreak. */
  id: string;
  title: string;
  bpm: number;
  durationSec: number;
  /** Notes in the chart AT THE SELECTED TIER (override-aware). */
  notes: number;
  badge: FitBadge;
  score: number;
}

/**
 * What a picker is showing right now. Both pickers re-resolve their options
 * whenever the difficulty changes, so they have a genuine loading state — and a
 * genuine failure state, because a tier may have no chart at all.
 */
export type PickerBody<T> =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; options: T[] };
