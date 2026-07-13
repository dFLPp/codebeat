// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionResult } from '../../game/session';
import { beatSyncPct, Results } from './Results';

const bestScoreMock = vi.hoisted(() => vi.fn());
vi.mock('../../persistence/db', () => ({
  bestScore: bestScoreMock,
}));

function makeResult(overrides: Partial<SessionResult> = {}): SessionResult {
  return {
    score: {
      score: 800,
      combo: 0,
      maxCombo: 12,
      counts: { perfect: 5, great: 3, ok: 1, miss: 2 },
    },
    accuracy: 0.85,
    letter: 'B',
    effectiveWpm: 24.5,
    elapsedSec: 61,
    quit: false,
    endless: false,
    songsPlayed: 1,
    snippetsCompleted: 0,
    ...overrides,
  };
}

function renderResults(props: {
  result?: SessionResult;
  previousBest?: number | null;
  persistenceOk?: boolean;
  storedBest?: number | null;
}) {
  bestScoreMock.mockReset();
  bestScoreMock.mockResolvedValue(
    props.storedBest == null ? null : { score: props.storedBest },
  );
  return render(
    <Results
      result={props.result ?? makeResult()}
      trackId="edm-detection-mode"
      difficulty="normal"
      trackTitle="EDM Detection Mode"
      snippetTitle="Binary search"
      previousBest={props.previousBest ?? null}
      scoreSaved={Promise.resolve(1)}
      persistenceOk={props.persistenceOk ?? true}
      onExit={() => {}}
      onRecalibrate={() => {}}
    />,
  );
}

afterEach(cleanup);

describe('Results personal best display', () => {
  it('shows the stored numeric personal best after the save settles', async () => {
    renderResults({ previousBest: 500, storedBest: 800 });
    await waitFor(() =>
      expect(screen.getByText('Personal best: 800')).toBeDefined(),
    );
  });

  it('shows NEW BEST when the run beats the previous best', async () => {
    renderResults({ previousBest: 500, storedBest: 800 }); // run scored 800 >= 500
    await waitFor(() => expect(screen.getByText('NEW BEST!')).toBeDefined());
  });

  it('shows NEW BEST on a first-ever completed run with working persistence', async () => {
    renderResults({ previousBest: null, storedBest: 800 });
    await waitFor(() => expect(screen.getByText('NEW BEST!')).toBeDefined());
  });

  it('hides NEW BEST on a zero-score run even when it is the first ever', async () => {
    // A run where nothing was hit persists (baseline 0) but celebrates nothing.
    renderResults({
      previousBest: null,
      storedBest: 0,
      result: makeResult({
        score: { score: 0, combo: 0, maxCombo: 0, counts: { perfect: 0, great: 0, ok: 0, miss: 35 } },
        accuracy: 0,
        letter: 'D',
      }),
    });
    await waitFor(() => expect(screen.getByText('Personal best: 0')).toBeDefined());
    expect(screen.queryByText('NEW BEST!')).toBeNull();
  });

  it('hides NEW BEST when the previous best is higher', async () => {
    renderResults({ previousBest: 900, storedBest: 900 }); // run scored 800 < 900
    await waitFor(() =>
      expect(screen.getByText('Personal best: 900')).toBeDefined(),
    );
    expect(screen.queryByText('NEW BEST!')).toBeNull();
  });

  it('hides NEW BEST on quit runs', async () => {
    renderResults({
      result: makeResult({ quit: true }),
      previousBest: null,
      storedBest: null,
    });
    await waitFor(() =>
      expect(screen.getByText('Personal best: —')).toBeDefined(),
    );
    expect(screen.queryByText('NEW BEST!')).toBeNull();
    expect(screen.getByText('(quit early)')).toBeDefined();
  });

  it('hides NEW BEST and shows a dash when persistence is unavailable', async () => {
    renderResults({ previousBest: null, persistenceOk: false, storedBest: null });
    await waitFor(() =>
      expect(screen.getByText('Personal best: —')).toBeDefined(),
    );
    expect(screen.queryByText('NEW BEST!')).toBeNull();
  });
});

describe('Results endless aggregate display', () => {
  it('shows songs/snippets and hides per-track PB + NEW BEST for endless runs', () => {
    render(
      <Results
        result={makeResult({
          endless: true,
          songsPlayed: 4,
          snippetsCompleted: 7,
          quit: false,
        })}
        trackId="edm-detection-mode"
        difficulty="normal"
        trackTitle="4 songs"
        snippetTitle="7 snippets"
        previousBest={null}
        scoreSaved={Promise.resolve(-1)}
        persistenceOk={false}
        onExit={() => {}}
      onRecalibrate={() => {}}
      />,
    );
    expect(screen.getByText('Songs played')).toBeDefined();
    expect(screen.getByText('4')).toBeDefined();
    expect(screen.getByText('Snippets completed')).toBeDefined();
    expect(screen.getByText('7')).toBeDefined();
    expect(screen.queryByText(/Personal best/)).toBeNull();
    expect(screen.queryByText('NEW BEST!')).toBeNull();
  });
});

describe('beat sync and recalibration (audit fixes)', () => {
  it('computes beatSyncPct as perfect over all judged notes, misses included', () => {
    expect(beatSyncPct({ perfect: 5, great: 3, ok: 1, miss: 2 })).toBeCloseTo(
      (5 / 11) * 100,
      5,
    );
    expect(beatSyncPct({ perfect: 0, great: 0, ok: 0, miss: 0 })).toBe(0);
    expect(beatSyncPct({ perfect: 4, great: 0, ok: 0, miss: 0 })).toBe(100);
  });

  it('renders the beat-sync row and a working recalibrate link', () => {
    const onRecalibrate = vi.fn();
    bestScoreMock.mockReset();
    bestScoreMock.mockResolvedValue(null);
    render(
      <Results
        result={makeResult()}
        trackId="edm-detection-mode"
        difficulty="normal"
        trackTitle="EDM Detection Mode"
        snippetTitle="Binary search"
        previousBest={null}
        scoreSaved={Promise.resolve(1)}
        persistenceOk={true}
        onExit={() => {}}
        onRecalibrate={onRecalibrate}
      />,
    );
    // makeResult counts: perfect 5 / 11 judged = 45.5%
    expect(screen.getByText('Beat sync')).toBeTruthy();
    expect(screen.getByText('45.5%')).toBeTruthy();
    screen.getByRole('button', { name: 'Feels off? Recalibrate' }).click();
    expect(onRecalibrate).toHaveBeenCalledTimes(1);
  });
});
