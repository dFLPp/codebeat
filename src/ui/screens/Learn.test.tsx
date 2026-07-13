// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Learn } from './Learn';
import type { GameSelection } from './Game';
import { ALL_SNIPPETS } from '../../data/snippets';
import { buildQueue } from '../../game/queue';
import { BUNDLED_TRACKS, getBundledBeatmap } from '../../data/tracks';

afterEach(cleanup);

function renderLearn(onStart: (selection: GameSelection) => void = vi.fn()) {
  const onBack = vi.fn();
  render(<Learn difficulty="normal" onBack={onBack} onStart={onStart} />);
  return { onBack, onStart };
}

function chip(group: string, name: RegExp | string): HTMLElement {
  const region = screen.getByRole('group', { name: group });
  return within(region).getByRole('button', { name });
}

function countText(): string {
  return screen.getByText(/match$/).textContent ?? '';
}

function startButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement;
}

describe('Learn screen', () => {
  it('shows the full-corpus match count by default', () => {
    renderLearn();
    // The bundled corpus has 32 snippets and every default filter is permissive.
    expect(countText()).toBe('32 snippets match');
  });

  it('narrows the count when a language is selected', () => {
    renderLearn();
    fireEvent.click(chip('Language', 'Java'));
    expect(countText()).toBe('5 snippets match');
  });

  it('disables Start when no snippet matches and re-enables when it does', async () => {
    renderLearn();
    // The track pool resolves asynchronously (override-aware); Start enables
    // once at least one bundled entry lands.
    await waitFor(() => expect(startButton().disabled).toBe(false));
    // Java has no "algorithms" snippet -> zero matches.
    fireEvent.click(chip('Language', 'Java'));
    fireEvent.click(chip('Topic', 'algorithms'));
    expect(countText()).toBe('0 snippets match');
    expect(startButton().disabled).toBe(true);
    // Clearing the topic brings matches back.
    fireEvent.click(chip('Topic', 'All'));
    expect(startButton().disabled).toBe(false);
  });

  it('starts a FLOW selection by default: matched track + phase provider', async () => {
    const onStart = vi.fn<(selection: GameSelection) => void>();
    renderLearn(onStart);
    fireEvent.click(chip('Language', 'Python'));
    await waitFor(() => expect(startButton().disabled).toBe(false));
    fireEvent.click(startButton());

    expect(onStart).toHaveBeenCalledTimes(1);
    const selection = onStart.mock.calls[0]![0];
    expect(selection.flow).toBeDefined();
    expect(selection.endless).toBeUndefined();
    expect(selection.snippet?.lang).toBe('python');
    // The provider yields one phase per COVERABLE python snippet (coverage
    // contract: only problems the bundled normal chart can cover — notes ≥
    // cells — are playable; the rest are skipped), then ends.
    const chartNotes = Math.max(
      ...BUNDLED_TRACKS.map((t) => getBundledBeatmap(t.id, 'normal').notes.length),
    );
    const coverable = ALL_SNIPPETS.filter(
      (s) => s.lang === 'python' && buildQueue(s.code).cells.length <= chartNotes,
    ).length;
    expect(coverable).toBeGreaterThanOrEqual(3); // stock corpus stays playable
    let next = selection.flow!.next();
    let phases = 1;
    while (next !== null && phases < 50) {
      phases++;
      expect(next.snippet).toBeDefined();
      next = next.flow!.next();
    }
    expect(phases).toBe(coverable);
  });

  it('starts an endless selection with a first snippet and both providers', async () => {
    const onStart = vi.fn<(selection: GameSelection) => void>();
    renderLearn(onStart);
    fireEvent.click(chip('Language', 'Python'));
    fireEvent.click(chip('Mode', '∞ Endless')); // flow is the default mode
    await waitFor(() => expect(startButton().disabled).toBe(false));
    fireEvent.click(startButton());

    expect(onStart).toHaveBeenCalledTimes(1);
    const selection = onStart.mock.calls[0]![0];
    expect(selection.difficulty).toBe('normal');
    expect(selection.audio).toEqual({ kind: 'url', url: expect.any(String) });
    expect(selection.snippet?.lang).toBe('python');
    expect(selection.endless).toBeDefined();
    // Providers are live closures over the filtered set / bundled tracks.
    const nextSnippet = selection.endless!.snippetProvider();
    expect(nextSnippet?.lang).toBe('python');
    const nextTrack = selection.endless!.trackProvider();
    // The bundled track's audio is a durable static URL (no object URL yet).
    expect(nextTrack?.audio).toEqual({ kind: 'url', url: expect.any(String) });
    expect(nextTrack?.beatmap.notes.length).toBeGreaterThan(0);
  });
});
