import type { Beatmap, Difficulty, Note } from '../../core/types';
import { TIMING_WINDOWS_MS } from '../../game/judge';

const DIFFICULTIES: readonly Difficulty[] = ['easy', 'normal', 'hard'];
/** Minimum silence after a hold ends before the next note may start. */
export const HOLD_OVERLAP_BUFFER_SEC = (TIMING_WINDOWS_MS.ok * 2) / 1000;

/** Raw JSON schema for beatmap files. */
export interface RawBeatmap {
  trackId: string;
  difficulty: string;
  notes: Array<{ t: number; d?: number; accent?: boolean }>;
}

function isDifficulty(value: unknown): value is Difficulty {
  return typeof value === 'string' && (DIFFICULTIES as readonly string[]).includes(value);
}

/**
 * Validates and converts a raw beatmap JSON object into a `Beatmap`. Throws
 * `Error` on any schema violation — see inline checks for the exact rules.
 */
export function parseBeatmap(raw: unknown): Beatmap {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Beatmap must be a JSON object.');
  }

  const obj = raw as Record<string, unknown>;

  if (typeof obj.trackId !== 'string' || obj.trackId.length === 0) {
    throw new Error('Beatmap trackId must be a non-empty string.');
  }

  if (!isDifficulty(obj.difficulty)) {
    throw new Error(
      `Beatmap difficulty must be one of ${DIFFICULTIES.join(', ')}; got ${JSON.stringify(obj.difficulty)}.`,
    );
  }

  if (!Array.isArray(obj.notes)) {
    throw new Error('Beatmap notes must be an array.');
  }

  const notes: Note[] = [];
  let prevTime = -Infinity;

  obj.notes.forEach((rawNote: unknown, index: number) => {
    if (typeof rawNote !== 'object' || rawNote === null || Array.isArray(rawNote)) {
      throw new Error(`Beatmap note at index ${index} must be an object.`);
    }
    const n = rawNote as Record<string, unknown>;

    const t = n.t;
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new Error(`Beatmap note at index ${index} has a non-finite t: ${String(t)}.`);
    }
    if (t < 0) {
      throw new Error(`Beatmap note at index ${index} has a negative t: ${t}.`);
    }
    if (t < prevTime) {
      throw new Error(
        `Beatmap notes must be sorted ascending by t; note at index ${index} (t=${t}) precedes note at index ${index - 1} (t=${prevTime}).`,
      );
    }
    prevTime = t;

    const dRaw = n.d;
    let duration = 0;
    if (dRaw !== undefined) {
      if (typeof dRaw !== 'number' || !Number.isFinite(dRaw)) {
        throw new Error(`Beatmap note at index ${index} has a non-finite d: ${String(dRaw)}.`);
      }
      if (dRaw < 0) {
        throw new Error(`Beatmap note at index ${index} has a negative d: ${dRaw}.`);
      }
      duration = dRaw;
    }

    notes.push({
      id: index,
      kind: duration > 0 ? 'hold' : 'tap',
      time: t,
      duration,
      accent: n.accent === true,
    });
  });

  for (let i = 0; i < notes.length - 1; i++) {
    const note = notes[i];
    const next = notes[i + 1];
    if (
      note.duration > 0 &&
      next.time < note.time + note.duration + HOLD_OVERLAP_BUFFER_SEC
    ) {
      throw new Error(`hold overlap at index ${i}`);
    }
  }

  return {
    trackId: obj.trackId,
    difficulty: obj.difficulty,
    notes,
  };
}
