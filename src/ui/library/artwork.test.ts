import { describe, expect, it } from 'vitest';
import { artworkStyle } from './artwork';

describe('artworkStyle', () => {
  it('is deterministic: the same id yields the same style', () => {
    expect(artworkStyle('track-abc')).toEqual(artworkStyle('track-abc'));
  });

  it('produces a linear-gradient with two distinct hues and an angle', () => {
    const { background } = artworkStyle('some-file-hash');
    const match = background.match(
      /^linear-gradient\((\d+)deg, hsl\((\d+) 68% 46%\), hsl\((\d+) 62% 34%\)\)$/,
    );
    expect(match).not.toBeNull();
    const [, angle, hue1, hue2] = match!;
    expect(Number(angle)).toBeGreaterThanOrEqual(0);
    expect(Number(angle)).toBeLessThan(360);
    expect(Number(hue1)).not.toBe(Number(hue2));
  });

  it('gives different ids different styles', () => {
    const styles = new Set(
      ['a', 'b', 'c', 'track-1', 'track-2', 'x'.repeat(64)].map(
        (id) => artworkStyle(id).background,
      ),
    );
    expect(styles.size).toBe(6);
  });

  it('handles the empty string without throwing', () => {
    expect(() => artworkStyle('')).not.toThrow();
    expect(artworkStyle('').background).toMatch(/^linear-gradient/);
  });
});
