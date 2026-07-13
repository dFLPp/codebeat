// @vitest-environment jsdom
import 'fake-indexeddb/auto';

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Library } from './Library';
import type { Difficulty } from '../../core/types';
import { BUNDLED_TRACKS } from '../../data/tracks';
import { saveChartOverride } from '../../persistence/db';
import type { LibraryEntry, PlayableProblem } from './types';

const DB_NAME = 'codebeat';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => resolve();
  });
}

beforeEach(async () => {
  await deleteDatabase();
});

afterEach(cleanup);

function renderLibrary() {
  const props = {
    difficulty: 'normal' as const,
    onDifficultyChange: vi.fn<(d: Difficulty) => void>(),
    onBack: vi.fn(),
    onPlayEntry: vi.fn<(e: LibraryEntry) => void>(),
    onEditChart: vi.fn<(e: LibraryEntry) => void>(),
    onPlayProblem: vi.fn<(p: PlayableProblem) => void>(),
  };
  render(<Library {...props} />);
  return props;
}

/** The tab now lands on the CORPUS — the authoring form is folded away. */
async function openProblemsTab(): Promise<void> {
  fireEvent.click(screen.getByRole('tab', { name: 'Problems' }));
  await screen.findByRole('heading', { name: /Corpus \(/ });
}

/** Unfold the "+ New problem" form (idempotent). */
function openProblemForm(): void {
  const toggle = screen.getByRole('button', { name: '+ New problem' });
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
}

describe('Library', () => {
  it('shows the music empty-state CTA by default', async () => {
    renderLibrary();
    // Empty state onboarding CTA around the file input.
    expect(await screen.findByText('Add a new track')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Music' }).getAttribute('aria-selected')).toBe(
      'true',
    );
  });

  it('offers the chart tier in the header and reports changes', async () => {
    const { onDifficultyChange } = renderLibrary();
    const group = await screen.findByRole('group', { name: 'Chart difficulty' });
    // The tier the Play buttons will use — the same state as the Play menu's.
    expect(
      within(group).getByRole('button', { name: 'normal' }).getAttribute('aria-pressed'),
    ).toBe('true');

    fireEvent.click(within(group).getByRole('button', { name: 'hard' }));
    expect(onDifficultyChange).toHaveBeenCalledWith('hard');
  });

  it('lists every bundled track with Play and Edit chart actions', async () => {
    const { onPlayEntry, onEditChart } = renderLibrary();
    const heading = await screen.findByRole('heading', { name: /Bundled library \(\d+\)/ });
    expect(heading.textContent).toContain(`(${BUNDLED_TRACKS.length})`);

    const cards = document.querySelectorAll('.lib-bundled-card');
    expect(cards).toHaveLength(BUNDLED_TRACKS.length);

    const flagship = BUNDLED_TRACKS[0];
    fireEvent.click(screen.getByRole('button', { name: `Play ${flagship.title}` }));
    expect(onPlayEntry).toHaveBeenCalledWith({ kind: 'bundled', meta: flagship });

    fireEvent.click(screen.getByRole('button', { name: `Edit chart ${flagship.title}` }));
    expect(onEditChart).toHaveBeenCalledWith({ kind: 'bundled', meta: flagship });
  });

  it('marks bundled tracks that have a player-edited chart', async () => {
    await saveChartOverride(BUNDLED_TRACKS[0].id, 'hard', [{ t: 1 }]);
    await saveChartOverride(BUNDLED_TRACKS[0].id, 'easy', [{ t: 2 }]);
    renderLibrary();

    const badge = await screen.findByText('edited: easy, hard');
    expect(badge.className).toContain('lib-badge-edited');
  });

  it('switches to the problems tab and lists the corpus', async () => {
    renderLibrary();
    await openProblemsTab();
    // The bundled corpus is non-empty.
    expect(screen.getByRole('heading', { name: /Corpus \(/ })).toBeTruthy();
    const cards = screen.getAllByRole('button', { name: /^Play / });
    expect(cards.length).toBeGreaterThan(0);
  });

  it('plays a corpus problem through onPlayProblem', async () => {
    const { onPlayProblem } = renderLibrary();
    await openProblemsTab();
    const corpus = screen.getByRole('heading', { name: /Corpus \(/ }).parentElement!;
    const firstPlay = within(corpus).getAllByRole('button', { name: /^Play / })[0]!;
    fireEvent.click(firstPlay);
    expect(onPlayProblem).toHaveBeenCalledTimes(1);
    const arg = onPlayProblem.mock.calls[0]![0];
    expect(arg.code.length).toBeGreaterThan(0);
    expect(arg.id.length).toBeGreaterThan(0);
  });

  it('opens on the problems, not on a form — search and filters are folded away', async () => {
    renderLibrary();
    await openProblemsTab();

    // Nothing but the toolbar and the lists: no code textarea, no chip walls.
    expect(screen.queryByLabelText('Problem code')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Topic' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Filters/ }));
    expect(screen.getByRole('group', { name: 'Topic' })).toBeTruthy();

    openProblemForm();
    expect(screen.getByLabelText('Problem code')).toBeTruthy();
  });

  it('narrows the corpus by search text', async () => {
    renderLibrary();
    await openProblemsTab();
    const countOf = (): number =>
      Number(/Corpus \((\d+)/.exec(screen.getByRole('heading', { name: /Corpus \(/ }).textContent ?? '')?.[1] ?? '0');
    const all = countOf();
    expect(all).toBeGreaterThan(1);

    fireEvent.change(screen.getByLabelText('Search problems'), {
      target: { value: 'zzz-matches-nothing' },
    });
    expect(screen.getByText(/No problems match/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search problems'), { target: { value: '' } });
    expect(countOf()).toBe(all);
  });

  it('disables Save and shows an error for an over-long paste', async () => {
    renderLibrary();
    await openProblemsTab();
    openProblemForm();
    const code = Array.from({ length: 121 }, (_, i) => `x = ${i}`).join('\n');
    fireEvent.change(screen.getByLabelText('Problem title'), {
      target: { value: 'Too Tall' },
    });
    fireEvent.change(screen.getByLabelText('Problem code'), { target: { value: code } });

    expect(screen.getByRole('alert').textContent).toContain('lines');
    expect(
      (screen.getByRole('button', { name: 'Save problem' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('creates a custom problem, then deletes it', async () => {
    const { onPlayProblem } = renderLibrary();
    await openProblemsTab();
    openProblemForm();

    fireEvent.change(screen.getByLabelText('Problem title'), {
      target: { value: 'My Custom' },
    });
    fireEvent.change(screen.getByLabelText('Problem code'), {
      target: { value: 'def f(x):\n    return x + 1\n' },
    });

    const save = screen.getByRole('button', { name: 'Save problem' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    // The saved problem appears as a custom card, and the form folds away again.
    const playButton = await screen.findByRole('button', { name: 'Play My Custom' });
    expect(screen.queryByLabelText('Problem code')).toBeNull();
    fireEvent.click(playButton);
    expect(onPlayProblem).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'My Custom', lang: 'python' }),
    );

    // Delete it — the card, and with it the whole section, disappears.
    fireEvent.click(screen.getByRole('button', { name: 'Delete problem My Custom' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Play My Custom' })).toBeNull(),
    );
    expect(screen.queryByRole('heading', { name: /Your problems/ })).toBeNull();
  });
});
