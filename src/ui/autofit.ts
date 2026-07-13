/**
 * Two-axis font auto-fit: pick the largest font size at which the active
 * snippet fits the container BOTH horizontally (longest line) and vertically
 * (line count at the play line-height) — the play screen never scrolls while
 * notes are live. That no-scroll guarantee is absolute and outranks the
 * comfortable-size target: on small viewports with tall snippets the size
 * degrades toward HARD_MIN_FONT_PX rather than ever overflowing the view.
 * Pure so the sizing policy is unit-testable without Monaco.
 */

/** Comfortable floor — the corpus gate guarantees this on a 1080p viewport. */
export const TARGET_MIN_FONT_PX = 16;
/**
 * Below this size, whole-snippet fitting is abandoned in favor of WINDOWED
 * mode: the code renders big and the view page-turns as the player advances
 * (playtest verdict: a small font hurts flow more than paged scrolling).
 */
export const COMFORT_MIN_FONT_PX = 22;
/** Absolute floor — legibility limit, reached only on small windows. */
export const HARD_MIN_FONT_PX = 10;
export const MAX_FONT_PX = 34;
/**
 * Play line-height ratio. Deliberately airy (editor default is ~1.35): the
 * interline strip is the ball's flight channel, so it must fit an arc apex
 * plus the trajectory line without ever overlapping glyphs.
 */
export const LINE_HEIGHT_RATIO = 1.9;
/** Breathing room kept to the right of the longest line, in px. */
const RIGHT_MARGIN_PX = 16;

export interface FitInput {
  /** Editor container CSS size. */
  containerWidth: number;
  containerHeight: number;
  /** Px reserved left of the code content (decorations margin). */
  contentLeft: number;
  /** Longest line of the active snippet, in characters. */
  maxCols: number;
  /** Line count of the active snippet. */
  lineCount: number;
  /**
   * Measured monospace advance ratio: typicalHalfwidthCharacterWidth divided
   * by the font size it was measured at. ~0.55 for Consolas.
   */
  charWidthRatio: number;
  /**
   * User cap from settings: the effective size is min(fitted, cap). A cap can
   * shrink the code but can never break the no-scroll fit.
   */
  fontCap?: number | null;
}

export interface Fit {
  fontSize: number;
  lineHeight: number;
  /** Extra px between characters (gives targets separation at any size). */
  letterSpacing: number;
  /** Vertical padding that centers the fitted block in the container. */
  paddingTop: number;
  paddingBottom: number;
  /**
   * True when the snippet cannot fit whole at a comfortable size: the code
   * renders at a width-fitted big font and the editor page-turns (bottom
   * padding leaves room to park the last lines at the page target).
   */
  windowed: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function letterSpacingFor(fontSize: number): number {
  // 0.5px steps so Monaco's measurer stays stable across zoom levels.
  return clamp(Math.round(fontSize * 0.04 * 2) / 2, 0.5, 1.5);
}

export function lineHeightFor(fontSize: number): number {
  return Math.round(fontSize * LINE_HEIGHT_RATIO);
}

function fitsAt(fontSize: number, input: FitInput): boolean {
  const charWidth = fontSize * input.charWidthRatio + letterSpacingFor(fontSize);
  const codeWidth = input.contentLeft + input.maxCols * charWidth + RIGHT_MARGIN_PX;
  if (codeWidth > input.containerWidth) return false;
  const lineHeight = lineHeightFor(fontSize);
  // Reserve one line-height of vertical breathing (half above, half below).
  return input.lineCount * lineHeight + lineHeight <= input.containerHeight;
}

/** Largest size that fits the WIDTH only (windowed mode ignores height). */
function widthFit(input: FitInput): number {
  for (let size = MAX_FONT_PX; size > HARD_MIN_FONT_PX; size--) {
    const charWidth = size * input.charWidthRatio + letterSpacingFor(size);
    if (input.contentLeft + input.maxCols * charWidth + 16 <= input.containerWidth) {
      return size;
    }
  }
  return HARD_MIN_FONT_PX;
}

export function fitFont(input: FitInput): Fit {
  let fontSize = HARD_MIN_FONT_PX;
  const usable =
    input.containerWidth > 0 &&
    input.containerHeight > 0 &&
    input.maxCols > 0 &&
    input.lineCount > 0 &&
    input.charWidthRatio > 0;

  if (usable) {
    for (let size = MAX_FONT_PX; size > HARD_MIN_FONT_PX; size--) {
      if (fitsAt(size, input)) {
        fontSize = size;
        break;
      }
    }
  }

  // Whole-snippet fit only below the comfort floor → windowed mode: big
  // width-fitted font, page-turn scrolling, room below for the final page.
  const windowed = usable && fontSize < COMFORT_MIN_FONT_PX;
  if (windowed) {
    // Comfort is the goal, width the constraint: a narrow window may hold
    // the font below the comfort floor, but it must never overflow a line.
    fontSize = clamp(widthFit(input), HARD_MIN_FONT_PX, MAX_FONT_PX);
  }

  const cap = input.fontCap;
  if (typeof cap === 'number' && Number.isFinite(cap)) {
    fontSize = Math.min(fontSize, clamp(Math.round(cap), HARD_MIN_FONT_PX, MAX_FONT_PX));
  }

  const lineHeight = lineHeightFor(fontSize);
  if (windowed) {
    return {
      fontSize,
      lineHeight,
      letterSpacing: letterSpacingFor(fontSize),
      paddingTop: 12,
      paddingBottom: Math.ceil(input.containerHeight * 0.75),
      windowed: true,
    };
  }

  const leftover = input.containerHeight - input.lineCount * lineHeight;
  const paddingTop = Math.max(0, Math.floor(leftover / 2));

  return {
    fontSize,
    lineHeight,
    letterSpacing: letterSpacingFor(fontSize),
    paddingTop,
    // Symmetric bottom padding keeps the block centered; harmless when the
    // document later grows (endless), since play-time scrolling is discrete.
    paddingBottom: paddingTop,
    windowed: false,
  };
}

/** Dimensions of a code block, for fitting. Pure helper shared with tests. */
export function codeDims(code: string): { maxCols: number; lineCount: number } {
  const lines = code.split('\n');
  let maxCols = 0;
  for (const line of lines) {
    if (line.length > maxCols) maxCols = line.length;
  }
  return { maxCols, lineCount: lines.length };
}
