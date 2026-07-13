/**
 * Validation for user-authored problems. A custom problem must be typeable and
 * must fit the play screen's no-scroll budget, so we gate the pasted code
 * against the same limits the bundled corpus honors before it can be saved:
 *
 * - non-empty,
 * - only tab / LF / printable-ASCII characters (anything else can't be produced
 *   by a single keypress, so the judge could never match it),
 * - at most {@link MAX_LINES} lines and {@link MAX_COLS} columns (auto-fit's
 *   comfort floor), measured on the normalized code the game actually plays,
 * - at least {@link MIN_CELLS} keystrokes, so a phase has real work to do.
 *
 * Pure and clock-free: the same input always yields the same verdict.
 */

import { codeDims } from '../autofit';
import { buildQueue } from '../../game/queue';

/** Free-pick languages for a custom problem (label only; no charting impact). */
export const CUSTOM_LANGS = [
  'python',
  'javascript',
  'java',
  'cpp',
  'plaintext',
] as const;
export type CustomLang = (typeof CUSTOM_LANGS)[number];

/** Line ceiling — matches the corpus fit gate / auto-fit vertical budget. */
// Raised from the whole-fit era's 32: windowed mode (paged auto-scroll)
// handles long code; the cap now only guards against absurd pastes.
export const MAX_LINES = 120;
/** Column ceiling — the longest typeable line at the comfort floor. */
export const MAX_COLS = 76;
/** Minimum keystrokes for a worthwhile phase. */
export const MIN_CELLS = 10;

export type CustomCodeValidation =
  | { ok: true; dims: { maxCols: number; lineCount: number }; cells: number }
  | { ok: false; reason: string };

/** True for tab, LF, or printable ASCII (0x20–0x7e) — the typeable charset. */
function isTypeableCharCode(code: number): boolean {
  return code === 0x09 || code === 0x0a || (code >= 0x20 && code <= 0x7e);
}

export function validateCustomCode(code: string): CustomCodeValidation {
  if (code.trim() === '') {
    return { ok: false, reason: 'Paste some code to type.' };
  }

  for (let i = 0; i < code.length; i++) {
    if (!isTypeableCharCode(code.charCodeAt(i))) {
      return {
        ok: false,
        reason: 'Only tabs, line breaks, and printable ASCII can be typed — remove the rest.',
      };
    }
  }

  // buildQueue normalizes (LF, trims trailing whitespace/blank lines); measure
  // the fit gate on what actually gets played. Guarded in case a future queue
  // change makes an unmappable input throw.
  let cells: number;
  let normalized: string;
  try {
    const queue = buildQueue(code);
    cells = queue.cells.length;
    normalized = queue.code;
  } catch {
    return { ok: false, reason: "This code has characters that can't be typed." };
  }

  const dims = codeDims(normalized);
  if (dims.lineCount > MAX_LINES) {
    return {
      ok: false,
      reason: `Too many lines (${dims.lineCount}); the limit is ${MAX_LINES}.`,
    };
  }
  if (dims.maxCols > MAX_COLS) {
    return {
      ok: false,
      reason: `A line is too long (${dims.maxCols} columns); the limit is ${MAX_COLS}.`,
    };
  }
  if (cells < MIN_CELLS) {
    return {
      ok: false,
      reason: `Too short (${cells} keystrokes); needs at least ${MIN_CELLS}.`,
    };
  }

  return { ok: true, dims, cells };
}
