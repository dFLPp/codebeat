// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MusicPicker, ProblemPicker } from './Pickers';
import type { FittingMusic, FittingProblem, PickerBody } from './types';

afterEach(cleanup);

const PROBLEM = (id: string, title: string, cells: number): FittingProblem => ({
  problem: { id, title, code: 'x = 1', lang: 'python' },
  cells,
  badge: { kind: 'perfect' },
  score: 1,
});

const MUSIC = (id: string, title: string, notes: number): FittingMusic => ({
  entry: {
    kind: 'bundled',
    meta: {
      id,
      title,
      artist: 'Kevin MacLeod',
      license: 'CC BY 4.0',
      licenseUrl: '',
      bpm: 128,
      gridOffset: 0,
      grid: [0, 0.5],
      durationSec: 100,
      audioUrl: `/tracks/${id}.mp3`,
    },
  },
  id,
  title,
  bpm: 128,
  durationSec: 100,
  notes,
  badge: { kind: 'perfect' },
  score: 1,
});

const ready = <T,>(options: T[]): PickerBody<T> => ({ kind: 'ready', options });

/**
 * The pairing pickers are MIRRORS: arrive from either half, choose the other.
 * What these tests hold down is that symmetry — same shell, same difficulty
 * control, same loading/error/empty states — plus the one asymmetry that earns
 * its keep: the music side leads with a one-click best fit.
 */
describe('ProblemPicker (music chosen → pick a problem)', () => {
  const base = {
    trackTitle: 'Bit Quest',
    notes: 400,
    difficulty: 'normal' as const,
    onDifficultyChange: vi.fn(),
    onPlay: vi.fn(),
    onCancel: vi.fn(),
  };

  it('lists the fitting problems and plays the one picked', () => {
    const onPlay = vi.fn();
    render(
      <ProblemPicker
        {...base}
        onPlay={onPlay}
        body={ready([PROBLEM('a', 'Binary Search', 120), PROBLEM('b', 'FizzBuzz', 90)])}
      />,
    );
    expect(screen.getByText('Bit Quest')).toBeTruthy();
    expect(document.querySelectorAll('.picker-row')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Play FizzBuzz' }));
    expect(onPlay).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }));
  });

  it('owns the difficulty — the tier decides which chart exists, so it re-lists in place', () => {
    const onDifficultyChange = vi.fn();
    render(
      <ProblemPicker
        {...base}
        onDifficultyChange={onDifficultyChange}
        body={ready([PROBLEM('a', 'Binary Search', 120)])}
      />,
    );
    const group = screen.getByRole('group', { name: 'Difficulty' });
    fireEvent.click(within(group).getByRole('button', { name: 'hard' }));
    expect(onDifficultyChange).toHaveBeenCalledWith('hard');
  });

  it('says WHY nothing fits rather than showing an empty list', () => {
    render(<ProblemPicker {...base} body={ready<FittingProblem>([])} />);
    expect(screen.getByRole('alert').textContent).toContain('too short for every problem');
  });

  it('surfaces a load error in place', () => {
    render(
      <ProblemPicker {...base} body={{ kind: 'error', message: 'audio is missing' }} />,
    );
    expect(screen.getByRole('alert').textContent).toContain('audio is missing');
  });

  it('cancels from the backdrop and from the button', () => {
    const onCancel = vi.fn();
    render(<ProblemPicker {...base} onCancel={onCancel} body={{ kind: 'loading' }} />);
    expect(screen.getByRole('status').textContent).toContain('Loading');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(document.querySelector('.picker-backdrop')!);
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it('does not cancel when the click lands INSIDE the dialog', () => {
    const onCancel = vi.fn();
    render(<ProblemPicker {...base} onCancel={onCancel} body={{ kind: 'loading' }} />);
    fireEvent.click(document.querySelector('.picker')!);
    expect(onCancel).not.toHaveBeenCalled();
  });
});

describe('MusicPicker (problem chosen → pick the music)', () => {
  const base = {
    problemTitle: 'Binary Search',
    problemLang: 'python',
    cells: 120,
    difficulty: 'normal' as const,
    onDifficultyChange: vi.fn(),
    onPlay: vi.fn(),
    onCancel: vi.fn(),
  };

  it('leads with a one-click best fit — the first option, not a separate ranking', () => {
    const onPlay = vi.fn();
    const options = [MUSIC('bit-quest', 'Bit Quest', 400), MUSIC('werq', 'Werq', 300)];
    render(<MusicPicker {...base} onPlay={onPlay} body={ready(options)} />);

    const best = document.querySelector('.picker-best')!;
    expect(best.textContent).toContain('Bit Quest');
    fireEvent.click(best);
    expect(onPlay).toHaveBeenCalledWith(options[0]);
  });

  it('lists every fitting track with what a player picks on: BPM, length, notes, fit', () => {
    render(<MusicPicker {...base} body={ready([MUSIC('werq', 'Werq', 300)])} />);
    const row = document.querySelector('.picker-row')!;
    expect(row.textContent).toContain('128 BPM');
    expect(row.textContent).toContain('300 notes');
    expect(row.textContent).toContain('perfect fit');
    expect(row.querySelector('.picker-art')).toBeTruthy();
  });

  it('names the coverage refusal instead of showing nothing', () => {
    render(<MusicPicker {...base} body={ready<FittingMusic>([])} />);
    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toContain('No music is long enough');
    expect(alert).toContain('120 keys');
    // No best-fit button when there is no best fit.
    expect(document.querySelector('.picker-best')).toBeNull();
  });

  it('carries the same difficulty control as its mirror', () => {
    const onDifficultyChange = vi.fn();
    render(
      <MusicPicker
        {...base}
        onDifficultyChange={onDifficultyChange}
        body={ready([MUSIC('werq', 'Werq', 300)])}
      />,
    );
    const group = screen.getByRole('group', { name: 'Difficulty' });
    fireEvent.click(within(group).getByRole('button', { name: 'easy' }));
    expect(onDifficultyChange).toHaveBeenCalledWith('easy');
  });
});
