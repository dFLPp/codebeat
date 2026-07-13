import { describe, expect, it } from 'vitest';
import { TIMING_WINDOWS_MS, gradeForError } from './judge';

describe('gradeForError', () => {
  it('grades by absolute error with inclusive boundaries', () => {
    expect(gradeForError(0)).toBe('perfect');
    expect(gradeForError(40)).toBe('perfect');
    expect(gradeForError(-40)).toBe('perfect');
    expect(gradeForError(41)).toBe('great');
    expect(gradeForError(80)).toBe('great');
    expect(gradeForError(-80)).toBe('great');
    expect(gradeForError(81)).toBe('ok');
    expect(gradeForError(120)).toBe('ok');
    expect(gradeForError(-120)).toBe('ok');
  });

  it('returns null outside every window', () => {
    expect(gradeForError(121)).toBeNull();
    expect(gradeForError(-121)).toBeNull();
    expect(gradeForError(10_000)).toBeNull();
  });

  it('exposes the window constants', () => {
    expect(TIMING_WINDOWS_MS).toEqual({ perfect: 40, great: 80, ok: 120 });
  });
});
