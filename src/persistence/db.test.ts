// @vitest-environment jsdom
import 'fake-indexeddb/auto';

import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bestScore,
  deleteCustomSnippet,
  deleteTrack,
  evictOldestTrack,
  deleteChartOverride,
  getCachedBeatmap,
  getChartOverride,
  getTrackBlob,
  listChartOverrides,
  libraryFootprintBytes,
  listCustomSnippets,
  listTracks,
  recentScores,
  renameTrack,
  saveCachedBeatmap,
  saveChartOverride,
  saveCustomSnippet,
  saveScore,
  saveTrack,
  type CachedTrack,
  type CustomSnippet,
  type ScoreRecord,
} from './db';

const DB_NAME = 'codebeat';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error(`Deleting ${DB_NAME} was blocked`));
  });
}

function score(
  overrides: Partial<Omit<ScoreRecord, 'id'>> = {},
): Omit<ScoreRecord, 'id'> {
  return {
    trackId: 'track-a',
    difficulty: 'normal',
    snippetId: 'snippet-a',
    score: 12_345,
    accuracy: 0.95,
    letter: 'A',
    maxCombo: 42,
    counts: { perfect: 30, great: 8, ok: 3, miss: 1 },
    effectiveWpm: 73.2,
    quit: false,
    playedAt: 1_700_000_000_000,
    ...overrides,
  };
}

beforeEach(async () => {
  await deleteDatabase();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('score persistence', () => {
  it('creates the complete v4 schema and round-trips a score through bestScore', async () => {
    const record = score();
    const id = await saveScore(record);

    expect(id).toBe(1);
    await expect(bestScore('track-a', 'normal')).resolves.toEqual({ ...record, id });

    const request = indexedDB.open(DB_NAME, 4);
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    expect([...database.objectStoreNames]).toEqual([
      'audio',
      'beatmaps',
      'overrides',
      'scores',
      'snippets',
    ]);

    const transaction = database.transaction('scores', 'readonly');
    expect([...transaction.objectStore('scores').indexNames]).toEqual(['byTrack']);
    database.close();
  });

  it('preserves scores when upgrading an existing v1 database', async () => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      const scores = database.createObjectStore('scores', {
        keyPath: 'id',
        autoIncrement: true,
      });
      scores.createIndex('byTrack', ['trackId', 'difficulty']);
      database.createObjectStore('audio');
      database.createObjectStore('beatmaps');
      scores.add(score({ score: 7_777 }));
    };
    const oldDatabase = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    oldDatabase.close();

    await expect(bestScore('track-a', 'normal')).resolves.toMatchObject({ score: 7_777 });

    // The forward migration to v4 adds `snippets` and `overrides` without
    // dropping prior stores.
    const request2 = indexedDB.open(DB_NAME, 4);
    const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
      request2.onsuccess = () => resolve(request2.result);
      request2.onerror = () => reject(request2.error);
    });
    expect([...upgraded.objectStoreNames]).toEqual([
      'audio',
      'beatmaps',
      'overrides',
      'scores',
      'snippets',
    ]);
    upgraded.close();
  });

  it('ignores quit runs when finding a personal best', async () => {
    await saveScore(score({ score: 900, quit: false }));
    await saveScore(score({ score: 9_000, quit: true, playedAt: 1_700_000_000_001 }));

    await expect(bestScore('track-a', 'normal')).resolves.toMatchObject({
      score: 900,
      quit: false,
    });
  });

  it('returns the highest score for only the requested track and difficulty', async () => {
    await saveScore(score({ score: 1_000, playedAt: 1 }));
    await saveScore(score({ score: 4_000, playedAt: 2 }));
    await saveScore(score({ score: 2_000, playedAt: 3 }));
    await saveScore(score({ trackId: 'track-b', score: 8_000, playedAt: 4 }));
    await saveScore(score({ difficulty: 'hard', score: 9_000, playedAt: 5 }));

    await expect(bestScore('track-a', 'normal')).resolves.toMatchObject({ score: 4_000 });
    await expect(bestScore('missing', 'easy')).resolves.toBeNull();
  });

  it('returns recent scores newest first and respects the limit', async () => {
    await saveScore(score({ score: 100, playedAt: 100 }));
    await saveScore(score({ score: 300, playedAt: 300 }));
    await saveScore(score({ score: 200, playedAt: 200 }));

    await expect(recentScores()).resolves.toMatchObject([
      { score: 300 },
      { score: 200 },
      { score: 100 },
    ]);
    await expect(recentScores(2)).resolves.toMatchObject([{ score: 300 }, { score: 200 }]);
  });

  it('degrades safely when IndexedDB is unavailable', async () => {
    vi.stubGlobal('indexedDB', undefined);

    await expect(saveScore(score())).resolves.toBe(-1);
    await expect(bestScore('track-a', 'normal')).resolves.toBeNull();
    await expect(recentScores()).resolves.toEqual([]);
  });
});

function track(overrides: Partial<CachedTrack> = {}): CachedTrack {
  return {
    fileHash: 'hash-a',
    name: 'Track A',
    sizeBytes: 3,
    durationSec: 120,
    bpm: 128,
    gridOffset: 0.125,
    confidence: 0.9,
    addedAt: 100,
    blob: new NodeBlob(['abc'], { type: 'audio/mpeg' }) as Blob,
    ...overrides,
  };
}

describe('audio caching', () => {
  it('round-trips an audio blob by file hash', async () => {
    const record = track();

    await saveTrack(record);

    const blob = await getTrackBlob(record.fileHash);
    expect(blob).not.toBeNull();
    expect(blob?.type).toBe('audio/mpeg');
    await expect(blob?.text()).resolves.toBe('abc');
    await expect(getTrackBlob('missing')).resolves.toBeNull();
  });

  it('lists tracks newest first without returning blobs', async () => {
    await saveTrack(track({ fileHash: 'old', name: 'Old', addedAt: 10 }));
    await saveTrack(track({ fileHash: 'new', name: 'New', addedAt: 30 }));
    await saveTrack(track({ fileHash: 'middle', name: 'Middle', addedAt: 20 }));

    const records = await listTracks();

    expect(records.map(({ fileHash }) => fileHash)).toEqual(['new', 'middle', 'old']);
    expect(records).toHaveLength(3);
    for (const record of records) {
      expect(record).not.toHaveProperty('blob');
    }
  });
});

describe('cache eviction', () => {
  it('deleteTrack removes the audio record, cached beatmaps, and chart overrides', async () => {
    const record = track({ fileHash: 'gone' });
    await saveTrack(record);
    await saveCachedBeatmap('gone', 'normal', [{ t: 1 }]);
    await saveCachedBeatmap('gone', 'hard', [{ t: 2, d: 0.5 }]);
    await saveChartOverride('gone', 'easy', [{ t: 0.5 }]);

    await deleteTrack('gone');

    await expect(getTrackBlob('gone')).resolves.toBeNull();
    await expect(getCachedBeatmap('gone', 'normal')).resolves.toBeNull();
    await expect(getCachedBeatmap('gone', 'hard')).resolves.toBeNull();
    await expect(getChartOverride('gone', 'easy')).resolves.toBeNull();
  });

  it('evictOldestTrack removes the least-recently-added track, honoring keepFileHash', async () => {
    await saveTrack(track({ fileHash: 'old', addedAt: 10 }));
    await saveTrack(track({ fileHash: 'new', addedAt: 30 }));
    await saveCachedBeatmap('old', 'normal', [{ t: 1 }]);

    await expect(evictOldestTrack()).resolves.toBe(true);
    await expect(getTrackBlob('old')).resolves.toBeNull();
    await expect(getCachedBeatmap('old', 'normal')).resolves.toBeNull();
    await expect(getTrackBlob('new')).resolves.not.toBeNull();

    // keepFileHash protects the only remaining candidate.
    await expect(evictOldestTrack('new')).resolves.toBe(false);
    await expect(getTrackBlob('new')).resolves.not.toBeNull();
  });

  it('evictOldestTrack returns false on an empty cache', async () => {
    await expect(evictOldestTrack()).resolves.toBe(false);
  });
});

describe('beatmap caching', () => {
  it('returns cached notes for an exact file hash and difficulty hit', async () => {
    const notes = [
      { t: 0.5, accent: true },
      { t: 1, d: 0.25 },
    ];

    await saveCachedBeatmap('hash-a', 'hard', notes);

    await expect(getCachedBeatmap('hash-a', 'hard')).resolves.toEqual(notes);
  });

  it('returns null for file hash or difficulty cache misses', async () => {
    await saveCachedBeatmap('hash-a', 'normal', [{ t: 1 }]);

    await expect(getCachedBeatmap('missing', 'normal')).resolves.toBeNull();
    await expect(getCachedBeatmap('hash-a', 'hard')).resolves.toBeNull();
  });
});

describe('cache degradation', () => {
  it('degrades safely when IndexedDB is unavailable', async () => {
    vi.stubGlobal('indexedDB', undefined);

    await expect(saveTrack(track())).resolves.toBeUndefined();
    await expect(listTracks()).resolves.toEqual([]);
    await expect(getTrackBlob('hash-a')).resolves.toBeNull();
    await expect(saveCachedBeatmap('hash-a', 'normal', [{ t: 1 }])).resolves.toBeUndefined();
    await expect(getCachedBeatmap('hash-a', 'normal')).resolves.toBeNull();
  });
});

describe('chart overrides', () => {
  it('round-trips a player-edited chart by track and difficulty', async () => {
    const notes = [{ t: 0.5, accent: true }, { t: 1.25 }, { t: 2, d: 0.8 }];

    await saveChartOverride('bit-quest', 'hard', notes);

    await expect(getChartOverride('bit-quest', 'hard')).resolves.toEqual(notes);
    await expect(getChartOverride('bit-quest', 'normal')).resolves.toBeNull();
    await expect(getChartOverride('other-track', 'hard')).resolves.toBeNull();
  });

  it('upserts: a second save replaces the first chart', async () => {
    await saveChartOverride('werq', 'easy', [{ t: 1 }]);
    await saveChartOverride('werq', 'easy', [{ t: 2 }, { t: 3 }]);

    await expect(getChartOverride('werq', 'easy')).resolves.toEqual([{ t: 2 }, { t: 3 }]);
  });

  it('deleteChartOverride resets a single difficulty, leaving the others', async () => {
    await saveChartOverride('werq', 'easy', [{ t: 1 }]);
    await saveChartOverride('werq', 'hard', [{ t: 2 }]);

    await deleteChartOverride('werq', 'easy');

    await expect(getChartOverride('werq', 'easy')).resolves.toBeNull();
    await expect(getChartOverride('werq', 'hard')).resolves.toEqual([{ t: 2 }]);
  });

  it('lists every overridden (track, difficulty) pair', async () => {
    await expect(listChartOverrides()).resolves.toEqual([]);

    await saveChartOverride('werq', 'hard', [{ t: 1 }]);
    await saveChartOverride('bit-quest', 'easy', [{ t: 2 }]);

    const listed = await listChartOverrides();
    expect(listed).toHaveLength(2);
    expect(listed).toContainEqual({ trackId: 'werq', difficulty: 'hard' });
    expect(listed).toContainEqual({ trackId: 'bit-quest', difficulty: 'easy' });
  });

  it('save/delete THROW when IndexedDB is unavailable; reads degrade', async () => {
    vi.stubGlobal('indexedDB', undefined);

    // Player-authored data must never fail silently.
    await expect(saveChartOverride('werq', 'easy', [{ t: 1 }])).rejects.toThrow();
    await expect(deleteChartOverride('werq', 'easy')).rejects.toThrow();
    // Reads fall back to the default chart path.
    await expect(getChartOverride('werq', 'easy')).resolves.toBeNull();
    await expect(listChartOverrides()).resolves.toEqual([]);
  });
});

describe('track rename', () => {
  it('sets displayName without disturbing the blob or other metadata', async () => {
    await saveTrack(track({ fileHash: 'r1', name: 'original.mp3' }));

    await renameTrack('r1', '  My Anthem  ');

    const [listed] = await listTracks();
    expect(listed?.displayName).toBe('My Anthem');
    expect(listed?.name).toBe('original.mp3');
    // The audio blob survives a metadata-only rename.
    await expect((await getTrackBlob('r1'))?.text()).resolves.toBe('abc');
  });

  it('ignores an all-whitespace label (a track never loses its name)', async () => {
    await saveTrack(track({ fileHash: 'r2', name: 'keep.mp3' }));
    await renameTrack('r2', 'Named');
    await renameTrack('r2', '   ');

    const [listed] = await listTracks();
    expect(listed?.displayName).toBe('Named');
  });

  it('clamps an over-long label to 60 characters', async () => {
    await saveTrack(track({ fileHash: 'r3' }));
    await renameTrack('r3', 'x'.repeat(200));

    const [listed] = await listTracks();
    expect(listed?.displayName).toHaveLength(60);
  });

  it('is a no-op on a missing record', async () => {
    await expect(renameTrack('absent', 'Whatever')).resolves.toBeUndefined();
    await expect(listTracks()).resolves.toEqual([]);
  });

  it('SURVIVES a re-analysis: saveTrack refreshes the analysis, never the name', async () => {
    // A generator-version bump makes every cached chart stale, and the
    // re-analysis that follows writes a freshly built record over the old one.
    // That record is analysis output and carries no displayName — so a plain
    // put would silently revert the player's rename in a background refresh
    // they never asked for. Analysis owns the analysis fields; the player owns
    // the name.
    await saveTrack(track({ fileHash: 'r4', name: 'original.mp3', bpm: 100 }));
    await renameTrack('r4', 'My Anthem');

    await saveTrack(track({ fileHash: 'r4', name: 'original.mp3', bpm: 128, grid: [0, 1 / 3, 2 / 3] }));

    const [listed] = await listTracks();
    expect(listed?.displayName).toBe('My Anthem');
    expect(listed?.bpm).toBe(128); // the analysis DID refresh
    expect(listed?.grid).toEqual([0, 1 / 3, 2 / 3]);
  });

  it('still lets an explicit displayName in the record win', async () => {
    await saveTrack(track({ fileHash: 'r5' }));
    await renameTrack('r5', 'Old');
    await saveTrack(track({ fileHash: 'r5', displayName: 'New' }));

    const [listed] = await listTracks();
    expect(listed?.displayName).toBe('New');
  });

  it('degrades safely when IndexedDB is unavailable', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await expect(renameTrack('r1', 'Name')).resolves.toBeUndefined();
  });
});

describe('library footprint', () => {
  it('sums the byte sizes of every cached audio blob', async () => {
    await saveTrack(track({ fileHash: 'f1', sizeBytes: 100 }));
    await saveTrack(track({ fileHash: 'f2', sizeBytes: 250 }));

    await expect(libraryFootprintBytes()).resolves.toBe(350);
  });

  it('is 0 for an empty cache and when IndexedDB is unavailable', async () => {
    await expect(libraryFootprintBytes()).resolves.toBe(0);
    vi.stubGlobal('indexedDB', undefined);
    await expect(libraryFootprintBytes()).resolves.toBe(0);
  });
});

function customSnippet(overrides: Partial<CustomSnippet> = {}): CustomSnippet {
  return {
    id: 'cs-a',
    title: 'My Problem',
    lang: 'python',
    code: 'print(1)\nprint(2)\n',
    addedAt: 100,
    ...overrides,
  };
}

describe('custom snippets', () => {
  it('round-trips a saved custom problem', async () => {
    const snippet = customSnippet();
    await saveCustomSnippet(snippet);

    await expect(listCustomSnippets()).resolves.toEqual([snippet]);
  });

  it('lists custom problems newest first', async () => {
    await saveCustomSnippet(customSnippet({ id: 'old', addedAt: 10 }));
    await saveCustomSnippet(customSnippet({ id: 'new', addedAt: 30 }));
    await saveCustomSnippet(customSnippet({ id: 'mid', addedAt: 20 }));

    await expect(listCustomSnippets()).resolves.toMatchObject([
      { id: 'new' },
      { id: 'mid' },
      { id: 'old' },
    ]);
  });

  it('upserts by id and deletes by id', async () => {
    await saveCustomSnippet(customSnippet({ id: 'x', title: 'First' }));
    await saveCustomSnippet(customSnippet({ id: 'x', title: 'Second', addedAt: 200 }));

    const afterUpsert = await listCustomSnippets();
    expect(afterUpsert).toHaveLength(1);
    expect(afterUpsert[0]?.title).toBe('Second');

    await deleteCustomSnippet('x');
    await expect(listCustomSnippets()).resolves.toEqual([]);
    // Deleting an absent id is a silent no-op.
    await expect(deleteCustomSnippet('absent')).resolves.toBeUndefined();
  });

  it('degrades safely when IndexedDB is unavailable', async () => {
    vi.stubGlobal('indexedDB', undefined);

    await expect(saveCustomSnippet(customSnippet())).resolves.toBeUndefined();
    await expect(listCustomSnippets()).resolves.toEqual([]);
    await expect(deleteCustomSnippet('cs-a')).resolves.toBeUndefined();
  });
});

describe('beatmap cache versioning', () => {
  it('round-trips current-version charts', async () => {
    await saveCachedBeatmap('vhash', 'easy', [{ t: 1, accent: true }]);
    await expect(getCachedBeatmap('vhash', 'easy')).resolves.toEqual([
      { t: 1, accent: true },
    ]);
  });

  it('treats pre-versioning bare-array entries as stale and deletes them', async () => {
    // Let the module create its stores first, then seed a legacy record
    // exactly as the pre-versioning code wrote it.
    await saveCachedBeatmap('bootstrap', 'easy', [{ t: 0 }]);
    const { openDB } = await import('idb');
    const db = await openDB(DB_NAME, 4);
    await db.put('beatmaps', [{ t: 2 }], ['legacy', 'normal']);
    db.close();

    await expect(getCachedBeatmap('legacy', 'normal')).resolves.toBeNull();
    // Self-cleaned: the stale record is gone, not just ignored.
    const db2 = await openDB(DB_NAME, 4);
    await expect(db2.get('beatmaps', ['legacy', 'normal'])).resolves.toBeUndefined();
    db2.close();
  });
});
