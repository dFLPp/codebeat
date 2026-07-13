import { describe, expect, it } from 'vitest';
import {
  codeDims,
  COMFORT_MIN_FONT_PX,
  fitFont,
  letterSpacingFor,
  lineHeightFor,
  HARD_MIN_FONT_PX,
  LINE_HEIGHT_RATIO,
  MAX_FONT_PX,
  TARGET_MIN_FONT_PX,
  type FitInput,
} from './autofit';

const BASE: FitInput = {
  containerWidth: 1600,
  containerHeight: 800,
  contentLeft: 16,
  maxCols: 40,
  lineCount: 12,
  charWidthRatio: 0.55,
};

/** 1080p-class game area (window minus header/HUD/progress chrome). */
const DESKTOP_1080 = { containerWidth: 1900, containerHeight: 960, contentLeft: 16 };

function widthNeeded(fontSize: number, input: FitInput): number {
  return (
    input.contentLeft +
    input.maxCols * (fontSize * input.charWidthRatio + letterSpacingFor(fontSize)) +
    16
  );
}

describe('fitFont', () => {
  it('fits a short corpus snippet on a large desktop viewport well above the target minimum', () => {
    const fit = fitFont(BASE);
    expect(fit.fontSize).toBeGreaterThanOrEqual(24);
    expect(fit.fontSize).toBeLessThanOrEqual(MAX_FONT_PX);
    expect(fit.lineHeight).toBe(Math.round(fit.fontSize * LINE_HEIGHT_RATIO));
  });

  it('the chosen size fits both axes and the next size up would not', () => {
    const fit = fitFont(BASE);
    expect(widthNeeded(fit.fontSize, BASE)).toBeLessThanOrEqual(BASE.containerWidth);
    expect(BASE.lineCount * fit.lineHeight + fit.lineHeight).toBeLessThanOrEqual(
      BASE.containerHeight,
    );
    if (fit.fontSize < MAX_FONT_PX) {
      const up = fit.fontSize + 1;
      const wide = widthNeeded(up, BASE) > BASE.containerWidth;
      const tall =
        BASE.lineCount * lineHeightFor(up) + lineHeightFor(up) > BASE.containerHeight;
      expect(wide || tall).toBe(true);
    }
  });

  it('is width-constrained for long lines and height-constrained for tall snippets', () => {
    const wide = fitFont({ ...BASE, maxCols: 90 });
    const narrow = fitFont({ ...BASE, maxCols: 30 });
    expect(wide.fontSize).toBeLessThan(narrow.fontSize);

    // Height constrains within the comfort band; very tall snippets go
    // windowed instead (covered below).
    const tall = fitFont({ ...BASE, lineCount: 14 });
    const short = fitFont({ ...BASE, lineCount: 8 });
    expect(tall.windowed).toBe(false);
    expect(tall.fontSize).toBeLessThan(short.fontSize);
  });

  it('goes WINDOWED (big font, paged) when whole-fit lands under the comfort floor', () => {
    // 31-line snippet on a 720p-class area cannot be ≥22px AND fully visible:
    // instead of shrinking, render big and page-turn.
    const fit = fitFont({ ...BASE, containerWidth: 1280, containerHeight: 660, lineCount: 31 });
    expect(fit.windowed).toBe(true);
    expect(fit.fontSize).toBeGreaterThanOrEqual(COMFORT_MIN_FONT_PX);
    // Width still fits at the chosen size.
    expect(widthNeeded(fit.fontSize, { ...BASE, containerWidth: 1280 })).toBeLessThanOrEqual(1280);
    // Room below to park the final page at the page target.
    expect(fit.paddingBottom).toBeGreaterThanOrEqual(Math.floor(660 * 0.7));
  });

  it('windowed mode still respects the width constraint on narrow windows', () => {
    const fit = fitFont({ ...BASE, containerWidth: 320, containerHeight: 200, lineCount: 60 });
    expect(fit.windowed).toBe(true);
    expect(widthNeeded(fit.fontSize, { ...BASE, containerWidth: 320 })).toBeLessThanOrEqual(340);
  });

  it('whole-fit snippets are NOT windowed', () => {
    expect(fitFont(BASE).windowed).toBe(false);
  });

  it('pins corpus-gate shapes on a 1080p viewport: worst shape ≥15px, typical ≥ target floor', () => {
    // Corpus gate bounds (see snippets index test): ≤32 lines, ≤76 cols.
    const worst = fitFont({ ...DESKTOP_1080, maxCols: 76, lineCount: 32, charWidthRatio: 0.55 });
    expect(worst.fontSize).toBeGreaterThanOrEqual(TARGET_MIN_FONT_PX - 1);
    const typical = fitFont({ ...DESKTOP_1080, maxCols: 60, lineCount: 24, charWidthRatio: 0.55 });
    expect(typical.fontSize).toBeGreaterThanOrEqual(TARGET_MIN_FONT_PX);
  });

  it('applies the user cap as min(fitted, cap) so a cap can never break the fit', () => {
    const fitted = fitFont(BASE).fontSize;
    expect(fitFont({ ...BASE, fontCap: 20 }).fontSize).toBe(Math.min(20, fitted));
    expect(fitFont({ ...BASE, fontCap: 99 }).fontSize).toBe(fitted);
    expect(fitFont({ ...BASE, fontCap: 8 }).fontSize).toBe(HARD_MIN_FONT_PX);
    expect(fitFont({ ...BASE, fontCap: Number.NaN }).fontSize).toBe(fitted);
    expect(fitFont({ ...BASE, fontCap: null }).fontSize).toBe(fitted);
  });

  it('centers the block vertically via symmetric padding', () => {
    const fit = fitFont(BASE);
    const leftover = BASE.containerHeight - BASE.lineCount * fit.lineHeight;
    expect(fit.paddingTop).toBe(Math.floor(leftover / 2));
    expect(fit.paddingBottom).toBe(fit.paddingTop);
    expect(fit.paddingTop).toBeGreaterThanOrEqual(0);
  });

  it('degenerate inputs (empty container or snippet) fall back to the hard floor', () => {
    expect(fitFont({ ...BASE, containerWidth: 0 }).fontSize).toBe(HARD_MIN_FONT_PX);
    expect(fitFont({ ...BASE, lineCount: 0 }).fontSize).toBe(HARD_MIN_FONT_PX);
    expect(fitFont({ ...BASE, charWidthRatio: 0 }).fontSize).toBe(HARD_MIN_FONT_PX);
  });

  it('letter spacing scales with font size within 0.5..1.5px in half-px steps', () => {
    expect(letterSpacingFor(16)).toBe(0.5);
    expect(letterSpacingFor(26)).toBe(1);
    expect(letterSpacingFor(34)).toBe(1.5);
    for (let f = HARD_MIN_FONT_PX; f <= MAX_FONT_PX; f++) {
      const ls = letterSpacingFor(f);
      expect(ls * 2).toBe(Math.round(ls * 2));
    }
  });
});

describe('codeDims', () => {
  it('measures the longest line and line count', () => {
    expect(codeDims('def f():\n    return 42')).toEqual({ maxCols: 13, lineCount: 2 });
    expect(codeDims('x')).toEqual({ maxCols: 1, lineCount: 1 });
  });
});
