import type { Beatmap, Difficulty, Snippet, TrackMeta } from '../../core/types';
import { parseBeatmap } from '../tracks/loader';
import type { CachedTrack, RawNotes } from '../../persistence/db';
import { ALL_SNIPPETS } from './index';

/** Language chips shown on the Learn screen; 'all' means no language filter. */
export const LEARN_LANGS = ['all', 'python', 'javascript', 'java', 'cpp'] as const;
export type LearnLang = (typeof LEARN_LANGS)[number];

/** Snippet difficulty cap: snippets scoring above this are excluded. */
export type DifficultyCap = 1 | 2 | 3 | 4 | 5;

/** Learn screen filter selection. */
export interface LearnFilters {
  lang: LearnLang;
  /** A single topic to require, or null for "all topics". */
  topic: string | null;
  /** Inclusive upper bound on snippet difficulty (1..5). */
  maxDifficulty: DifficultyCap;
}

/**
 * Sorted, de-duplicated union of every topic present in the corpus. Pure over
 * the passed snippets (defaults to the bundled corpus) so it is unit-testable.
 */
export function topicUnion(snippets: readonly Snippet[] = ALL_SNIPPETS): string[] {
  const topics = new Set<string>();
  for (const snippet of snippets) {
    for (const topic of snippet.topics) topics.add(topic);
  }
  return [...topics].sort();
}

/**
 * Snippets matching the Learn filters. Pure over the passed snippets (defaults
 * to the bundled corpus). `lang: 'all'` and `topic: null` disable those axes;
 * `maxDifficulty` is an inclusive cap.
 */
export function matchingSnippets(
  filters: LearnFilters,
  snippets: readonly Snippet[] = ALL_SNIPPETS,
): Snippet[] {
  return snippets.filter(
    (snippet) =>
      (filters.lang === 'all' || snippet.lang === filters.lang) &&
      (filters.topic === null || snippet.topics.includes(filters.topic)) &&
      snippet.difficulty <= filters.maxDifficulty,
  );
}

/**
 * Builds an endless provider over `pool`: it walks a shuffled order and, on each
 * wrap, reshuffles and continues — so the stream never ends while the pool is
 * non-empty. Returns null only for an empty pool (nothing to hand out), which
 * lets an endless session drain gracefully.
 *
 * `shuffle` is injected (deterministic in tests; `Math.random`-based in the UI)
 * and must return a new array without mutating its input.
 */
export function createCycler<T>(
  pool: readonly T[],
  shuffle: <U>(items: readonly U[]) => U[],
): () => T | null {
  let order: T[] = shuffle(pool);
  let cursor = 0;
  return () => {
    if (pool.length === 0) return null;
    if (cursor >= order.length) {
      order = shuffle(pool);
      cursor = 0;
    }
    return order[cursor++] ?? null;
  };
}

/**
 * One entry in the Learn soundtrack cycle. Audio is kept in a durable form
 * (a static bundled URL, or an uploaded Blob) rather than a pre-created object
 * URL: the consuming game screen mints and revokes object URLs per mount, which
 * keeps the lifecycle StrictMode-safe (matching the single-track upload path).
 */
export interface EndlessTrack {
  meta: Omit<TrackMeta, 'audioUrl'>;
  beatmap: Beatmap;
  audio: { kind: 'url'; url: string } | { kind: 'blob'; blob: Blob };
}

/** Injectable IndexedDB surface for {@link loadCachedTrackEntries} (fakeable in tests). */
export interface CachedTrackSource {
  listTracks(): Promise<Array<Omit<CachedTrack, 'blob'>>>;
  getTrackBlob(fileHash: string): Promise<Blob | null>;
  getCachedBeatmap(fileHash: string, difficulty: Difficulty): Promise<RawNotes | null>;
  /** Player-edited chart for a tier — beats the generated cache when present. */
  getChartOverride(trackId: string, difficulty: Difficulty): Promise<RawNotes | null>;
}

/**
 * Difficulty preference order for a cached track's beatmap: the session's rhythm
 * difficulty first (so a fully-cached upload matches the bundled charts), then
 * `normal`, then the remaining tiers — "pick normal, fall back to any available".
 */
function beatmapDifficultyOrder(preferred: Difficulty): Difficulty[] {
  const order: Difficulty[] = [preferred, 'normal', 'easy', 'hard'];
  return order.filter((d, i) => order.indexOf(d) === i);
}

/**
 * Materializes cached uploads into endless-cycle track entries, so Learn cycles
 * "bundled + cached uploads, round-robin". For each cached track it loads the
 * audio Blob and the best available beatmap (preferring `difficulty`, then
 * normal/easy/hard), parsed through the shared {@link parseBeatmap}. Tracks whose
 * blob or every beatmap is missing/corrupt are skipped. Returns `[]` when
 * persistence is unavailable — the db helpers already degrade to empty/null, so
 * Learn falls back to bundled-only silently.
 */
export async function loadCachedTrackEntries(
  difficulty: Difficulty,
  source: CachedTrackSource,
): Promise<EndlessTrack[]> {
  const metas = await source.listTracks();
  const entries: EndlessTrack[] = [];
  for (const meta of metas) {
    const blob = await source.getTrackBlob(meta.fileHash);
    if (blob === null) continue;
    let beatmap: Beatmap | null = null;
    for (const tier of beatmapDifficultyOrder(difficulty)) {
      const raw =
        (await source.getChartOverride(meta.fileHash, tier)) ??
        (await source.getCachedBeatmap(meta.fileHash, tier));
      if (raw === null) continue;
      try {
        beatmap = parseBeatmap({ trackId: meta.fileHash, difficulty: tier, notes: raw });
        break;
      } catch {
        // Corrupt cached beatmap for this tier — try the next difficulty.
      }
    }
    if (beatmap === null) continue;
    entries.push({
      meta: {
        id: meta.fileHash,
        title: meta.name,
        artist: 'Local upload',
        license: 'User-provided audio',
        licenseUrl: '',
        bpm: meta.bpm,
        gridOffset: meta.gridOffset,
        // Endless play never re-quantizes anything — notes carry absolute
        // times — so a pre-groove record with no measured grid can still be
        // PLAYED on the pulse. Editing it is what needs the real grid, and the
        // editor re-analyzes rather than accepting this fallback.
        grid: meta.grid ?? [0, 0.5],
        durationSec: meta.durationSec,
      },
      beatmap,
      audio: { kind: 'blob', blob },
    });
  }
  return entries;
}

/**
 * A user-authored problem lifted into the Learn pool. Custom problems carry
 * no topics and derive a 1–5 difficulty from computed typing complexity, so
 * the same filters apply to them as to the corpus.
 */
export interface CustomPoolEntry {
  id: string;
  title: string;
  code: string;
  lang: string;
  /** Derived band, 1..5 (see customDifficultyBand). */
  difficulty: DifficultyCap;
}

/** Map a computeDifficulty score [0,1] onto the corpus's 1..5 bands. */
export function customDifficultyBand(score: number): DifficultyCap {
  const clamped = Math.min(1, Math.max(0, score));
  return (Math.min(5, Math.max(1, Math.ceil(clamped * 5))) || 1) as DifficultyCap;
}

/**
 * Custom problems matching the Learn filters. Topics: customs have none, so
 * they match only the "all topics" state — a topic filter means the player
 * wants that corpus slice specifically.
 */
export function matchingCustoms(
  customs: readonly CustomPoolEntry[],
  filters: LearnFilters,
): CustomPoolEntry[] {
  return customs.filter((custom) => {
    if (filters.lang !== 'all' && custom.lang !== filters.lang) return false;
    if (filters.topic !== null) return false;
    return custom.difficulty <= filters.maxDifficulty;
  });
}

/**
 * FLOW-mode phase queue: the player's own problems come first (they authored
 * them to play them), then the shuffled corpus slice. One finite pass — the
 * run ends when the queue does (or on quit).
 */
export function buildFlowQueue<T>(
  customs: readonly T[],
  corpus: readonly T[],
  shuffle: (items: readonly T[]) => T[],
): T[] {
  return [...shuffle(customs), ...shuffle(corpus)];
}
