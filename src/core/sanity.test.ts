import { describe, expect, it } from 'vitest';

describe('toolchain sanity', () => {
  it('runs TypeScript tests', () => {
    const n: number = 2 + 2;
    expect(n).toBe(4);
  });
});
