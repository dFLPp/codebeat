import { describe, expect, it } from 'vitest';
import {
  MAX_COLS,
  MAX_LINES,
  MIN_CELLS,
  validateCustomCode,
} from './customProblems';

describe('validateCustomCode', () => {
  it('accepts a small, well-formed snippet', () => {
    const result = validateCustomCode('def f(x):\n    return x + 1\n');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.cells).toBeGreaterThanOrEqual(MIN_CELLS);
      expect(result.dims.lineCount).toBe(2);
      expect(result.dims.maxCols).toBeGreaterThan(0);
    }
  });

  it('rejects empty or whitespace-only code', () => {
    expect(validateCustomCode('')).toMatchObject({ ok: false });
    expect(validateCustomCode('   \n\n  ')).toMatchObject({ ok: false });
  });

  it('rejects code shorter than the keystroke minimum', () => {
    const result = validateCustomCode('ab');
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.reason).toContain('keystrokes');
  });

  it('rejects more than the line limit', () => {
    const code = Array.from({ length: MAX_LINES + 1 }, (_, i) => `x = ${i}`).join('\n');
    const result = validateCustomCode(code);
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.reason).toContain('lines');
  });

  it('accepts exactly the line limit', () => {
    const code = Array.from({ length: MAX_LINES }, (_, i) => `x = ${i}`).join('\n');
    expect(validateCustomCode(code).ok).toBe(true);
  });

  it('rejects a line longer than the column limit', () => {
    const result = validateCustomCode(`x = "${'a'.repeat(MAX_COLS + 5)}"`);
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.reason).toContain('columns');
  });

  it('rejects non-typeable characters (non-ASCII / emoji)', () => {
    const result = validateCustomCode('const s = "café ☕ résumé value";');
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.reason).toContain('printable ASCII');
  });

  it('measures the fit gate on normalized code (ignores trailing blank lines)', () => {
    const result = validateCustomCode('print(1)\nprint(2)\n\n\n');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.dims.lineCount).toBe(2);
  });
});
