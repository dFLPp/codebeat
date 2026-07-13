import { describe, expect, it } from 'vitest';
import type { Difficulty, Snippet } from '../../core/types';
import type { CachedTrack, RawNotes } from '../../persistence/db';
import {
  createCycler,
  loadCachedTrackEntries,
  matchingSnippets,
  topicUnion,
  type CachedTrackSource,
  type EndlessTrack,
  type LearnFilters,
} from './learn';

function snip(overrides: Partial<Snippet> = {}): Snippet {
  return {
    id: 'id',
    lang: 'python',
    topics: ['arrays'],
    difficulty: 2,
    title: 'Title',
    code: 'x = 1',
    ...overrides,
  };
}

describe('topicUnion', () => {
  it('returns the sorted, de-duplicated union of every snippet topic', () => {
    const snippets = [
      snip({ id: 'a', topics: ['graph', 'bfs'] }),
      snip({ id: 'b', topics: ['arrays', 'graph'] }),
      snip({ id: 'c', topics: ['bfs'] }),
    ];
    expect(topicUnion(snippets)).toEqual(['arrays', 'bfs', 'graph']);
  });

  it('does not mutate the input snippets', () => {
    const snippets = [snip({ topics: ['z', 'a'] })];
    const before = JSON.stringify(snippets);
    topicUnion(snippets);
    expect(JSON.stringify(snippets)).toBe(before);
  });

  it('returns an empty list for an empty corpus', () => {
    expect(topicUnion([])).toEqual([]);
  });
});

describe('matchingSnippets', () => {
  const corpus = [
    snip({ id: 'py-easy', lang: 'python', topics: ['arrays'], difficulty: 1 }),
    snip({ id: 'py-hard', lang: 'python', topics: ['graph', 'bfs'], difficulty: 5 }),
    snip({ id: 'js-mid', lang: 'javascript', topics: ['arrays'], difficulty: 3 }),
    snip({ id: 'cpp-mid', lang: 'cpp', topics: ['graph'], difficulty: 3 }),
  ];

  function match(filters: Partial<LearnFilters>): string[] {
    return matchingSnippets(
      { lang: 'all', topic: null, maxDifficulty: 5, ...filters },
      corpus,
    ).map((s) => s.id);
  }

  it("treats lang 'all' as no language filter", () => {
    expect(match({ lang: 'all' })).toEqual(['py-easy', 'py-hard', 'js-mid', 'cpp-mid']);
  });

  it('filters by a specific language', () => {
    expect(match({ lang: 'python' })).toEqual(['py-easy', 'py-hard']);
  });

  it('treats a null topic as no topic filter and filters by a specific topic', () => {
    expect(match({ topic: null }).length).toBe(4);
    expect(match({ topic: 'graph' })).toEqual(['py-hard', 'cpp-mid']);
  });

  it('caps by max difficulty inclusively', () => {
    expect(match({ maxDifficulty: 3 })).toEqual(['py-easy', 'js-mid', 'cpp-mid']);
    expect(match({ maxDifficulty: 1 })).toEqual(['py-easy']);
  });

  it('combines language, topic, and difficulty filters', () => {
    expect(match({ lang: 'python', topic: 'graph', maxDifficulty: 5 })).toEqual(['py-hard']);
    expect(match({ lang: 'python', topic: 'graph', maxDifficulty: 4 })).toEqual([]);
  });
});

describe('createCycler', () => {
  it('returns null forever for an empty pool without shuffling', () => {
    let calls = 0;
    const shuffle = <T,>(items: readonly T[]): T[] => {
      calls++;
      return [...items];
    };
    const next = createCycler<number>([], shuffle);
    expect(next()).toBeNull();
    expect(next()).toBeNull();
    expect(calls).toBe(1); // shuffled once at construction
  });

  it('walks the shuffled order, then reshuffles on wrap and never returns null', () => {
    // Deterministic "shuffle" that alternates identity / reverse per call, so
    // each pass proves the freshly-shuffled order is the one being walked.
    let calls = 0;
    const shuffle = <T,>(items: readonly T[]): T[] =>
      calls++ % 2 === 0 ? [...items] : [...items].reverse();
    const next = createCycler<number>([1, 2, 3], shuffle);
    // First pass: identity order.
    expect([next(), next(), next()]).toEqual([1, 2, 3]);
    expect(calls).toBe(1);
    // Wrap reshuffles (reversed this time) and keeps going — never null.
    expect([next(), next(), next()]).toEqual([3, 2, 1]);
    expect(calls).toBe(2);
    expect(next()).not.toBeNull();
  });

  it('emits every pool member exactly once per cycle', () => {
    const shuffle = <T,>(items: readonly T[]): T[] => [...items];
    const next = createCycler<string>(['a', 'b', 'c', 'd'], shuffle);
    const seen = new Set([next(), next(), next(), next()]);
    expect(seen).toEqual(new Set(['a', 'b', 'c', 'd']));
  });
});

describe('loadCachedTrackEntries', () => {
  const RAW: RawNotes = [{ t: 0 }, { t: 1 }];

  function meta(fileHash: string): Omit<CachedTrack, 'blob'> {
    return {
      fileHash,
      name: `Track ${fileHash}`,
      sizeBytes: 1234,
      durationSec: 90,
      bpm: 120,
      gridOffset: 0.01,
      confidence: 0.8,
      addedAt: 1,
    };
  }

  /** A configurable fake of the IndexedDB surface. */
  function source(config: {
    metas: Array<Omit<CachedTrack, 'blob'>>;
    blobs?: Record<string, Blob | null>;
    beatmaps?: Record<string, Partial<Record<Difficulty, RawNotes | null>>>;
    overrides?: Record<string, Partial<Record<Difficulty, RawNotes | null>>>;
    onGetBeatmap?: (hash: string, d: Difficulty) => void;
  }): CachedTrackSource {
    return {
      listTracks: () => Promise.resolve(config.metas),
      getTrackBlob: (hash) =>
        Promise.resolve(
          config.blobs && hash in config.blobs ? config.blobs[hash]! : new Blob([hash]),
        ),
      getCachedBeatmap: (hash, d) => {
        config.onGetBeatmap?.(hash, d);
        return Promise.resolve(config.beatmaps?.[hash]?.[d] ?? null);
      },
      getChartOverride: (hash, d) => Promise.resolve(config.overrides?.[hash]?.[d] ?? null),
    };
  }

  it('materializes each cached track into a blob-backed, parsed pool entry', async () => {
    const entries = await loadCachedTrackEntries(
      'normal',
      source({
        metas: [meta('h1')],
        beatmaps: { h1: { normal: RAW } },
      }),
    );
    expect(entries).toHaveLength(1);
    const [entry] = entries as [EndlessTrack];
    expect(entry.meta.id).toBe('h1');
    expect(entry.meta.title).toBe('Track h1');
    expect(entry.meta.artist).toBe('Local upload');
    expect(entry.audio.kind).toBe('blob');
    expect(entry.audio).toHaveProperty('blob');
    expect(entry.beatmap.trackId).toBe('h1');
    expect(entry.beatmap.difficulty).toBe('normal');
    expect(entry.beatmap.notes).toHaveLength(2);
  });

  it('prefers the requested difficulty, then falls back to any available', async () => {
    const asked: Difficulty[] = [];
    // Only `hard` is cached; requesting `normal` must fall back to it.
    const entries = await loadCachedTrackEntries(
      'normal',
      source({
        metas: [meta('h1')],
        beatmaps: { h1: { hard: RAW } },
        onGetBeatmap: (_h, d) => asked.push(d),
      }),
    );
    expect(entries[0]!.beatmap.difficulty).toBe('hard');
    // Probed the requested tier first, before falling back.
    expect(asked[0]).toBe('normal');
  });

  it('uses the requested difficulty when it is cached', async () => {
    const entries = await loadCachedTrackEntries(
      'hard',
      source({ metas: [meta('h1')], beatmaps: { h1: { normal: RAW, hard: RAW } } }),
    );
    expect(entries[0]!.beatmap.difficulty).toBe('hard');
  });

  it('skips tracks whose blob is missing', async () => {
    const entries = await loadCachedTrackEntries(
      'normal',
      source({
        metas: [meta('h1'), meta('h2')],
        blobs: { h1: null },
        beatmaps: { h1: { normal: RAW }, h2: { normal: RAW } },
      }),
    );
    expect(entries.map((e) => e.meta.id)).toEqual(['h2']);
  });

  it('skips tracks with no cached beatmap in any difficulty', async () => {
    const entries = await loadCachedTrackEntries(
      'normal',
      source({ metas: [meta('h1')], beatmaps: { h1: {} } }),
    );
    expect(entries).toEqual([]);
  });

  it('prefers a player-edited override over the generated cache for the same tier', async () => {
    const EDITED: RawNotes = [{ t: 0.25 }, { t: 0.75 }, { t: 1.25 }];
    const entries = await loadCachedTrackEntries(
      'normal',
      source({
        metas: [meta('h1')],
        beatmaps: { h1: { normal: RAW } },
        overrides: { h1: { normal: EDITED } },
      }),
    );
    expect(entries[0]!.beatmap.notes.map((n) => n.time)).toEqual([0.25, 0.75, 1.25]);
  });

  it('falls back past a corrupt beatmap to a valid tier', async () => {
    const CORRUPT = [{ t: -1 }] as unknown as RawNotes; // negative t -> parseBeatmap throws
    const entries = await loadCachedTrackEntries(
      'normal',
      source({ metas: [meta('h1')], beatmaps: { h1: { normal: CORRUPT, easy: RAW } } }),
    );
    expect(entries[0]!.beatmap.difficulty).toBe('easy');
  });

  it('returns [] when persistence is unavailable (no cached tracks)', async () => {
    const entries = await loadCachedTrackEntries('normal', source({ metas: [] }));
    expect(entries).toEqual([]);
  });

  it('places cached entries into the round-robin cycle alongside bundled tracks', async () => {
    const cached = await loadCachedTrackEntries(
      'normal',
      source({ metas: [meta('h1'), meta('h2')], beatmaps: { h1: { normal: RAW }, h2: { normal: RAW } } }),
    );
    const bundled = { meta: { id: 'bundled' } } as unknown as EndlessTrack;
    const pool: EndlessTrack[] = [bundled, ...cached];
    const shuffle = <T,>(items: readonly T[]): T[] => [...items];
    const next = createCycler<EndlessTrack>(pool, shuffle);
    const ids = [next(), next(), next()].map((e) => e!.meta.id);
    expect(new Set(ids)).toEqual(new Set(['bundled', 'h1', 'h2']));
  });
});

describe('custom problems in the Learn pool', () => {
  const custom = (id: string, lang: string, difficulty: 1 | 2 | 3 | 4 | 5) => ({
    id,
    title: id,
    code: 'x = 1',
    lang,
    difficulty,
  });

  it('customDifficultyBand maps [0,1] onto 1..5', async () => {
    const { customDifficultyBand } = await import('./learn');
    expect(customDifficultyBand(0)).toBe(1);
    expect(customDifficultyBand(0.15)).toBe(1);
    expect(customDifficultyBand(0.21)).toBe(2);
    expect(customDifficultyBand(0.9)).toBe(5);
    expect(customDifficultyBand(1)).toBe(5);
    expect(customDifficultyBand(Number.NaN)).toBe(1);
  });

  it('matchingCustoms honors lang + difficulty cap and hides under topic filters', async () => {
    const { matchingCustoms } = await import('./learn');
    const pool = [custom('a', 'python', 1), custom('b', 'javascript', 4)];
    expect(
      matchingCustoms(pool, { lang: 'all', topic: null, maxDifficulty: 5 }).map((c) => c.id),
    ).toEqual(['a', 'b']);
    expect(
      matchingCustoms(pool, { lang: 'python', topic: null, maxDifficulty: 5 }).map((c) => c.id),
    ).toEqual(['a']);
    expect(
      matchingCustoms(pool, { lang: 'all', topic: null, maxDifficulty: 2 }).map((c) => c.id),
    ).toEqual(['a']);
    expect(matchingCustoms(pool, { lang: 'all', topic: 'sorting', maxDifficulty: 5 })).toEqual([]);
  });

  it('buildFlowQueue puts custom problems first, corpus after, both shuffled', async () => {
    const { buildFlowQueue } = await import('./learn');
    const reverse = <T,>(items: readonly T[]): T[] => [...items].reverse();
    expect(buildFlowQueue([1, 2], [3, 4, 5], reverse)).toEqual([2, 1, 5, 4, 3]);
  });
});
