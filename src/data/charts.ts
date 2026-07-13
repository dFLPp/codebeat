import type { Beatmap, Difficulty } from '../core/types';
import { getChartOverride, type RawNotes } from '../persistence/db';
import { getBundledBeatmap, hasBundledBeatmap } from './tracks';
import { parseBeatmap } from './tracks/loader';

/**
 * Override-aware chart resolution: the player's edited chart (IndexedDB
 * `overrides` store) always wins over the shipped/generated default. Every
 * play path — Quick Play, problem-first matching, track-first picker, the
 * Learn endless cycle — resolves charts through here or applies the same rule.
 */

/** Parsed `Beatmap` notes → the raw JSON note shape the editor works on. */
export function beatmapToRaw(beatmap: Beatmap): RawNotes {
  return beatmap.notes.map((note) => ({
    t: note.time,
    ...(note.duration > 0 ? { d: note.duration } : {}),
    ...(note.accent ? { accent: true } : {}),
  }));
}

/** The shipped default chart of a bundled track, or null when the tier has none. */
export function bundledDefaultRaw(trackId: string, difficulty: Difficulty): RawNotes | null {
  if (!hasBundledBeatmap(trackId, difficulty)) return null;
  return beatmapToRaw(getBundledBeatmap(trackId, difficulty));
}

/**
 * The chart a bundled track actually plays with: the player's override when
 * one exists, else the shipped default, else null (that difficulty is
 * unplayable). A corrupt override — impossible via the editor, but IndexedDB
 * is user-writable — logs and falls back to the default rather than crashing
 * the play path.
 */
export async function resolveBundledBeatmap(
  trackId: string,
  difficulty: Difficulty,
): Promise<Beatmap | null> {
  const override = await getChartOverride(trackId, difficulty);
  if (override !== null) {
    try {
      return parseBeatmap({ trackId, difficulty, notes: override });
    } catch (error) {
      console.warn(
        `Ignoring corrupt chart override for ${trackId}/${difficulty}; playing the default chart.`,
        error,
      );
    }
  }
  return hasBundledBeatmap(trackId, difficulty) ? getBundledBeatmap(trackId, difficulty) : null;
}
