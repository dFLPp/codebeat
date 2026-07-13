import { describe, expect, it } from 'vitest';
import { computeDifficulty } from './snippetMeta';

describe('computeDifficulty', () => {
  it('scores all-alphanumeric code as zero', () => {
    expect(computeDifficulty('abc123')).toBe(0);
  });

  it('combines symbol density, shifted cells, and nesting with exact arithmetic', () => {
    // "a(": symbol density 1/2, shift ratio 1/2, nesting contribution 1/6.
    expect(computeDifficulty('a(')).toBe(13 / 30);
  });

  it('caps nesting depth at six levels', () => {
    expect(computeDifficulty('(((((((((a')).toBe(0.4 * (9 / 10) + 0.4 * (9 / 10) + 0.2);
  });

  it('is deterministic and stays in range for empty input', () => {
    expect(computeDifficulty('')).toBe(0);
    expect(computeDifficulty('')).toBe(computeDifficulty(''));
  });
});
