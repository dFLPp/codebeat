import type { Grade } from '../core/types';

/** Half-widths of the judgment windows, in ms. Single source of truth. */
export const TIMING_WINDOWS_MS = {
  perfect: 40,
  great: 80,
  ok: 120,
} as const;

/** Grade for a signed timing error, or null when outside every window (no judgment). */
export function gradeForError(errorMs: number): Exclude<Grade, 'miss'> | null {
  const a = Math.abs(errorMs);
  if (a <= TIMING_WINDOWS_MS.perfect) return 'perfect';
  if (a <= TIMING_WINDOWS_MS.great) return 'great';
  if (a <= TIMING_WINDOWS_MS.ok) return 'ok';
  return null;
}
