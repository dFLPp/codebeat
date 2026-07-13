import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Difficulty } from '../core/types';

export interface CachedTrack {
  fileHash: string;
  name: string;
  /**
   * Player-chosen display label, set via {@link renameTrack}. Absent until the
   * track is renamed; consumers fall back to `name` (the original file name).
   */
  displayName?: string;
  sizeBytes: number;
  durationSec: number;
  bpm: number;
  gridOffset: number;
  /**
   * Measured groove (see analysis/groove.ts and TrackMeta.grid). OPTIONAL, and
   * the optionality is load-bearing: records cached before groove measurement
   * existed genuinely do not have one, and a reader must re-analyze rather than
   * quietly assume half-beats — that assumption is the bug the grid exists to
   * fix. The beatmap cache version bump forces exactly that re-analysis on
   * first touch, which rewrites this record with a measured grid.
   */
  grid?: number[];
  confidence: number;
  addedAt: number;
  blob: Blob;
}

/**
 * A user-authored problem: pasted code stored in the library alongside the
 * bundled corpus. `id` is a stable, caller-supplied identifier (crypto-random
 * or a content hash); `addedAt` orders the list (newest first).
 */
export interface CustomSnippet {
  id: string;
  title: string;
  lang: string;
  code: string;
  addedAt: number;
}

export type RawNotes = Array<{ t: number; d?: number; accent?: boolean }>;

/**
 * A player-authored chart replacing the generated/bundled one for a track and
 * difficulty. Unlike the beatmap cache, overrides are never versioned out by
 * generator bumps — they are the player's work, not analysis output.
 */
export interface ChartOverride {
  notes: RawNotes;
  savedAt: number;
}

export interface ScoreRecord {
  id?: number;
  trackId: string;
  difficulty: Difficulty;
  snippetId: string;
  score: number;
  accuracy: number;
  letter: string;
  maxCombo: number;
  counts: { perfect: number; great: number; ok: number; miss: number };
  effectiveWpm: number;
  quit: boolean;
  playedAt: number;
}

interface CodeBeatDatabase extends DBSchema {
  scores: {
    key: number;
    value: ScoreRecord;
    indexes: { byTrack: [string, Difficulty] };
  };
  audio: {
    key: string;
    value: CachedTrack;
  };
  beatmaps: {
    key: [string, Difficulty];
    value: VersionedBeatmap;
  };
  snippets: {
    key: string;
    value: CustomSnippet;
  };
  overrides: {
    key: [string, Difficulty];
    value: ChartOverride;
  };
}

/**
 * Bump when the chart generator's grammar changes: cached charts from older
 * generators read as stale (null) and self-delete, so the upload flow
 * re-analyzes instead of serving outdated maps. Entries written before
 * versioning existed are bare arrays and count as stale too.
 *
 * v4: the bar's slots come from the track's MEASURED groove instead of a fixed
 * half-beat grid, and the rest gate hears the upper voices instead of total
 * energy. Every v3 chart was laid out on an assumption about the music rather
 * than a measurement of it, so all of them are stale.
 */
export const BEATMAP_CACHE_VERSION = 4;

interface VersionedBeatmap {
  v: number;
  notes: RawNotes;
}

const DATABASE_NAME = 'codebeat';
/**
 * v3 adds the `snippets` store for user-authored problems; v4 adds `overrides`
 * for player-edited charts. Every prior store is preserved: the upgrade only
 * creates stores that don't yet exist, so a v1/v2/v3 database migrates forward
 * without losing cached audio, charts, scores, or problems.
 */
const DATABASE_VERSION = 4;

let databasePromise: Promise<IDBPDatabase<CodeBeatDatabase>> | null = null;

function database(): Promise<IDBPDatabase<CodeBeatDatabase>> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable'));
  }

  if (databasePromise === null) {
    let openedDatabase: IDBPDatabase<CodeBeatDatabase> | null = null;
    const opening = openDB<CodeBeatDatabase>(DATABASE_NAME, DATABASE_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('scores')) {
          const scores = db.createObjectStore('scores', {
            keyPath: 'id',
            autoIncrement: true,
          });
          scores.createIndex('byTrack', ['trackId', 'difficulty']);
        }
        if (!db.objectStoreNames.contains('audio')) {
          db.createObjectStore('audio');
        }
        if (!db.objectStoreNames.contains('beatmaps')) {
          db.createObjectStore('beatmaps');
        }
        if (!db.objectStoreNames.contains('snippets')) {
          db.createObjectStore('snippets', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('overrides')) {
          db.createObjectStore('overrides');
        }
      },
      blocking() {
        openedDatabase?.close();
        if (databasePromise === opening) databasePromise = null;
      },
      terminated() {
        if (databasePromise === opening) databasePromise = null;
      },
    });

    databasePromise = opening;
    void opening.then(
      (db) => {
        openedDatabase = db;
      },
      () => {
        if (databasePromise === opening) databasePromise = null;
      },
    );
  }

  return databasePromise;
}

export async function saveScore(record: Omit<ScoreRecord, 'id'>): Promise<number> {
  try {
    return await (await database()).add('scores', record);
  } catch {
    return -1;
  }
}

export async function bestScore(
  trackId: string,
  difficulty: Difficulty,
): Promise<ScoreRecord | null> {
  try {
    const records = await (await database()).getAllFromIndex('scores', 'byTrack', [
      trackId,
      difficulty,
    ]);
    const completed = records.filter((record) => !record.quit);
    completed.sort(
      (a, b) =>
        b.score - a.score || b.playedAt - a.playedAt || (b.id ?? 0) - (a.id ?? 0),
    );
    return completed[0] ?? null;
  } catch {
    return null;
  }
}

export async function recentScores(limit?: number): Promise<ScoreRecord[]> {
  try {
    const records = await (await database()).getAll('scores');
    records.sort((a, b) => b.playedAt - a.playedAt || (b.id ?? 0) - (a.id ?? 0));
    return limit === undefined
      ? records
      : records.slice(0, Math.max(0, Math.floor(limit)));
  } catch {
    return [];
  }
}

const CACHE_DIFFICULTIES: Difficulty[] = ['easy', 'normal', 'hard'];

/** Removes a cached track, all of its cached beatmaps, and its chart overrides. */
export async function deleteTrack(fileHash: string): Promise<void> {
  try {
    const db = await database();
    await db.delete('audio', fileHash);
    for (const difficulty of CACHE_DIFFICULTIES) {
      await db.delete('beatmaps', [fileHash, difficulty]);
      await db.delete('overrides', [fileHash, difficulty]);
    }
  } catch {
    // Cache deletes are best-effort; a failure leaves the cache as-is.
  }
}

/**
 * Evicts the least-recently-added cached track (excluding `keepFileHash`).
 * Returns true when something was evicted.
 */
export async function evictOldestTrack(keepFileHash?: string): Promise<boolean> {
  try {
    const records = await (await database()).getAll('audio');
    const candidates = records
      .filter((rec) => rec.fileHash !== keepFileHash)
      .sort((a, b) => a.addedAt - b.addedAt);
    const oldest = candidates[0];
    if (oldest === undefined) return false;
    await deleteTrack(oldest.fileHash);
    return true;
  } catch {
    return false;
  }
}

function isQuotaError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'QuotaExceededError';
}

/**
 * Upserts a cached track, PRESERVING the player's rename.
 *
 * `saveTrack` is not only the upload path: a generator-version bump makes every
 * cached chart stale, and the re-analysis that follows writes a freshly built
 * record straight over the old one. That record is analysis output and carries
 * no `displayName`, so a plain `put` silently reverted every renamed track to
 * its file name — the player's own label, deleted by a background refresh they
 * never asked for. Analysis owns the analysis fields; the player owns the name.
 */
export async function saveTrack(rec: CachedTrack): Promise<void> {
  const write = async (): Promise<void> => {
    const db = await database();
    const existing = await db.get('audio', rec.fileHash);
    const merged: CachedTrack =
      rec.displayName === undefined && existing?.displayName !== undefined
        ? { ...rec, displayName: existing.displayName }
        : rec;
    await db.put('audio', merged, rec.fileHash);
  };
  try {
    await write();
  } catch (error) {
    // On quota exhaustion, free the oldest cached track and retry once so the
    // cache stays useful instead of failing every future write. (The quota
    // branch is untestable under fake-indexeddb, which enforces no quota;
    // eviction itself is covered by the evictOldestTrack tests.)
    if (isQuotaError(error) && (await evictOldestTrack(rec.fileHash))) {
      try {
        await write();
      } catch {
        // Still failing: cache writes are optional, gameplay proceeds.
      }
      return;
    }
    // Cache writes are optional and must not interrupt gameplay.
  }
}

export async function listTracks(): Promise<Omit<CachedTrack, 'blob'>[]> {
  try {
    const records = await (await database()).getAll('audio');
    records.sort((a, b) => b.addedAt - a.addedAt);
    return records.map(({ blob: _blob, ...metadata }) => metadata);
  } catch {
    return [];
  }
}

export async function getTrackBlob(fileHash: string): Promise<Blob | null> {
  try {
    const record = await (await database()).get('audio', fileHash);
    return record?.blob ?? null;
  } catch {
    return null;
  }
}

/** Display-name bounds: a rename is trimmed, then clamped to this length. */
const MAX_DISPLAY_NAME = 60;

/**
 * Metadata-only rename of a cached track: updates `displayName` while preserving
 * the audio blob and every other field. The label is trimmed and, on an empty
 * result, ignored (rename is a no-op) so a track never loses its name; longer
 * labels are clamped to {@link MAX_DISPLAY_NAME} characters. A missing record is
 * a silent no-op.
 */
export async function renameTrack(fileHash: string, displayName: string): Promise<void> {
  const trimmed = displayName.trim();
  if (trimmed.length === 0) return;
  const label = trimmed.slice(0, MAX_DISPLAY_NAME);
  try {
    const db = await database();
    const record = await db.get('audio', fileHash);
    if (record === undefined) return;
    await db.put('audio', { ...record, displayName: label }, fileHash);
  } catch {
    // Metadata writes are best-effort; a failure leaves the record unchanged.
  }
}

/** Total bytes of every cached audio blob (0 on any failure). */
export async function libraryFootprintBytes(): Promise<number> {
  try {
    const records = await (await database()).getAll('audio');
    return records.reduce((sum, record) => sum + (record.sizeBytes || 0), 0);
  } catch {
    return 0;
  }
}

/** Persists a user-authored problem, keyed by its `id` (upsert). */
export async function saveCustomSnippet(snippet: CustomSnippet): Promise<void> {
  try {
    await (await database()).put('snippets', snippet);
  } catch {
    // Custom-problem writes are optional; a failure leaves the store as-is.
  }
}

/** Lists user-authored problems, newest first (tiebreak by id for stability). */
export async function listCustomSnippets(): Promise<CustomSnippet[]> {
  try {
    const records = await (await database()).getAll('snippets');
    records.sort((a, b) => b.addedAt - a.addedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    return records;
  } catch {
    return [];
  }
}

/** Removes a user-authored problem by id (silent no-op when absent). */
export async function deleteCustomSnippet(id: string): Promise<void> {
  try {
    await (await database()).delete('snippets', id);
  } catch {
    // Deletes are best-effort.
  }
}

export async function saveCachedBeatmap(
  fileHash: string,
  difficulty: Difficulty,
  notes: RawNotes,
): Promise<void> {
  try {
    await (await database()).put(
      'beatmaps',
      { v: BEATMAP_CACHE_VERSION, notes },
      [fileHash, difficulty],
    );
  } catch {
    // Cache writes are optional and must not interrupt gameplay.
  }
}

/**
 * Persists a player-edited chart for a track/difficulty. Unlike cache writes,
 * a failure here THROWS: losing the player's edits silently is not acceptable —
 * the editor surfaces the error instead of pretending the save happened.
 */
export async function saveChartOverride(
  trackId: string,
  difficulty: Difficulty,
  notes: RawNotes,
): Promise<void> {
  await (await database()).put(
    'overrides',
    { notes, savedAt: Date.now() },
    [trackId, difficulty],
  );
}

/** The player-edited chart for a track/difficulty, or null when none exists. */
export async function getChartOverride(
  trackId: string,
  difficulty: Difficulty,
): Promise<RawNotes | null> {
  try {
    const record = await (await database()).get('overrides', [trackId, difficulty]);
    return record?.notes ?? null;
  } catch {
    return null;
  }
}

/**
 * Removes a player-edited chart (reset to default). THROWS on failure — a
 * silently-surviving override would keep applying while the UI claims it's gone.
 */
export async function deleteChartOverride(
  trackId: string,
  difficulty: Difficulty,
): Promise<void> {
  await (await database()).delete('overrides', [trackId, difficulty]);
}

/** Every (trackId, difficulty) pair with a player-edited chart ([] on failure). */
export async function listChartOverrides(): Promise<
  Array<{ trackId: string; difficulty: Difficulty }>
> {
  try {
    const keys = await (await database()).getAllKeys('overrides');
    return keys.map(([trackId, difficulty]) => ({ trackId, difficulty }));
  } catch {
    return [];
  }
}

export async function getCachedBeatmap(
  fileHash: string,
  difficulty: Difficulty,
): Promise<RawNotes | null> {
  try {
    const record: unknown = await (await database()).get('beatmaps', [fileHash, difficulty]);
    if (record == null) return null;
    if (
      typeof record === 'object' &&
      !Array.isArray(record) &&
      (record as VersionedBeatmap).v === BEATMAP_CACHE_VERSION
    ) {
      return (record as VersionedBeatmap).notes;
    }
    // Stale (pre-versioning array or older generator): drop it so the caller
    // takes the re-analysis path instead of playing an outdated chart.
    await (await database()).delete('beatmaps', [fileHash, difficulty]);
    return null;
  } catch {
    return null;
  }
}
