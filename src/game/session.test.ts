import { describe, expect, it, vi } from 'vitest';
import { buildResult, createSession } from './session';
import type { SessionDeps } from './session';
import { createScoreState, applyGrade } from './scoring';

describe('buildResult', () => {
  it('assembles letter, accuracy, wpm', () => {
    const s = createScoreState();
    for (let i = 0; i < 10; i++) applyGrade(s, 'perfect');
    const r = buildResult(s, 50, 60, false);
    expect(r.letter).toBe('S');
    expect(r.accuracy).toBe(1);
    expect(r.effectiveWpm).toBe(10); // 50 chars = 10 words in 1 min
    expect(r.quit).toBe(false);
  });

  it('zero elapsed → zero wpm, no division blowup', () => {
    const r = buildResult(createScoreState(), 0, 0, true);
    expect(r.effectiveWpm).toBe(0);
    expect(r.quit).toBe(true);
  });

  // Characterizes the exact result quit() emits when the player quits while
  // start() is still loading (fresh score state, nothing typed, no song time).
  // The wiring itself — quit-during-load firing onFinish — needs a DOM,
  // Monaco, and an AudioContext, so it lives in e2e territory.
  it('quit during load → empty quit result', () => {
    const r = buildResult(createScoreState(), 0, 0, true);
    expect(r.elapsedSec).toBe(0);
    expect(r.score.score).toBe(0);
    expect(r.score.maxCombo).toBe(0);
    expect(r.accuracy).toBe(1); // no judgments yet — nothing failed
    expect(r.effectiveWpm).toBe(0);
    expect(r.quit).toBe(true);
  });

  it('disposes caller-owned resources exactly once', () => {
    const onDispose = vi.fn();
    const deps = {
      container: {} as HTMLElement,
      trackMeta: {
        id: 'uploaded',
        title: 'Uploaded',
        artist: 'Local upload',
        license: 'User provided',
        licenseUrl: '',
        bpm: 120,
        gridOffset: 0,
        grid: [0, 0.5],
        durationSec: 30,
        audioUrl: 'blob:test',
      },
      difficulty: 'normal',
      beatmap: { trackId: 'uploaded', difficulty: 'normal', notes: [] },
      snippetId: 'snippet',
      snippetTitle: 'Snippet',
      snippetCode: 'x',
      snippetLang: 'typescript',
      onHud: () => {},
      onFinish: () => {},
      onDispose,
    } satisfies SessionDeps;

    const session = createSession(deps);
    session.dispose();
    session.dispose();

    expect(onDispose).toHaveBeenCalledOnce();
  });
});
