// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Credits } from './Credits';
import { BUNDLED_TRACKS } from '../../data/tracks';

afterEach(cleanup);

/**
 * These are LICENCE tests, not cosmetic ones.
 *
 * CC BY 4.0 is satisfied by attribution that travels with the work. A README does
 * not travel with a deployed page; this screen does. So the things asserted here
 * — every track named, the creator named, the licence linked, and modifications
 * declared — are the terms under which the audio may be redistributed at all. If
 * one of these breaks, the fix is not "update the test".
 */
describe('Credits', () => {
  it('names every bundled track (CC BY: attribution travels with the work)', () => {
    render(<Credits onBack={vi.fn()} />);
    for (const track of BUNDLED_TRACKS) {
      expect(screen.getByText(`“${track.title}”`, { exact: false })).toBeTruthy();
    }
    expect(document.querySelectorAll('.credits-row')).toHaveLength(BUNDLED_TRACKS.length);
  });

  it('credits the creator and links the licence', () => {
    render(<Credits onBack={vi.fn()} />);
    expect(screen.getByRole('link', { name: 'Kevin MacLeod' })).toBeTruthy();
    const license = screen.getByRole('link', {
      name: /Creative Commons: By Attribution 4.0/,
    });
    expect(license.getAttribute('href')).toBe('https://creativecommons.org/licenses/by/4.0/');
  });

  it('declares the modified track — CC BY requires changes to be indicated', () => {
    render(<Credits onBack={vi.fn()} />);
    // The flagship was trimmed, faded and re-encoded (public/tracks/LICENSE.md).
    const modified = document.querySelectorAll('.credits-modified');
    expect(modified).toHaveLength(1);
    expect(modified[0]!.textContent).toContain('trimmed to the first 105 seconds');

    // ...and the count of unmodified files is stated, not implied.
    expect(screen.getByText(/32 of the 33 files are unmodified originals/)).toBeTruthy();
  });

  it('goes back', () => {
    const onBack = vi.fn();
    render(<Credits onBack={onBack} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back to menu' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
