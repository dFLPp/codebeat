/** Small, pure formatters shared across the library UI. */

/** `123` seconds -> `"2:03"`. Negatives and fractions are clamped/rounded. */
export function formatDuration(durationSec: number): string {
  const totalSeconds = Math.max(0, Math.round(durationSec));
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

/** Human-readable byte size: `"0 B"`, `"940 KB"`, `"3.2 MB"`. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}
