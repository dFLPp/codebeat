import { describe, expect, it, vi } from 'vitest';
import { createSession, type SessionDeps } from './session';

const dbCalls = vi.hoisted(() => ({ order: [] as string[] }));

vi.mock('../persistence/db', () => ({
  bestScore: vi.fn(() => {
    dbCalls.order.push('bestScore');
    return Promise.resolve(null);
  }),
  saveScore: vi.fn(() => {
    dbCalls.order.push('saveScore');
    return Promise.resolve(1);
  }),
}));

function deps(): SessionDeps {
  return {
    container: {} as HTMLElement,
    trackMeta: {
      id: 'edm-detection-mode',
      title: 'EDM Detection Mode',
      artist: 'Kevin MacLeod',
      license: 'CC BY 4.0',
      licenseUrl: '',
      bpm: 128,
      gridOffset: 0.016,
      grid: [0, 0.25, 0.5, 0.75],
      durationSec: 30,
      audioUrl: '/tracks/edm-detection-mode.mp3',
    },
    difficulty: 'normal',
    beatmap: { trackId: 'edm-detection-mode', difficulty: 'normal', notes: [] },
    snippetId: 'snippet',
    snippetTitle: 'Snippet',
    snippetCode: 'x',
    snippetLang: 'typescript',
    onHud: () => {},
    onFinish: () => {},
  };
}

describe('NEW BEST anti-race ordering (audit fix)', () => {
  it('captures the previous best at session creation, before any score write', () => {
    dbCalls.order.length = 0;

    const session = createSession(deps());

    // The documented race: if a refactor moved this capture to finish time,
    // the just-written score would be compared against itself and NEW BEST
    // would never (or always) fire. Creation-time capture is the invariant.
    expect(dbCalls.order).toEqual(['bestScore']);
    session.dispose();
    expect(dbCalls.order.filter((c) => c === 'bestScore')).toHaveLength(1);
  });
});
