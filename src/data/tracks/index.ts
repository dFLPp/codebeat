import type { Beatmap, Difficulty, TrackMeta } from '../../core/types';
import { parseBeatmap } from './loader';
import registryMeta from './registry-meta.json';

const ARTIST = 'Kevin MacLeod';
const LICENSE = 'CC BY 4.0';
const LICENSE_URL = 'https://creativecommons.org/licenses/by/4.0/';

/**
 * Where the bundled .mp3s live at RUNTIME.
 *
 * These are `public/` files fetched by URL at play time, not modules Vite can
 * see and rewrite — a bare '/tracks/x.mp3' would resolve against the domain
 * root and 404 on a GitHub Pages project site, which is served from
 * `/<repo>/`. `import.meta.env.BASE_URL` is the deploy-time base (see
 * vite.config.ts) and always ends in '/', so it is the one honest prefix:
 * '/' in dev and preview, '/<repo>/' on Pages.
 */
const trackUrl = (id: string): string => `${import.meta.env.BASE_URL}tracks/${id}.mp3`;

/** One row of the generated library metadata (scripts/generate-tracks.test.ts). */
interface RegistryEntry {
  id: string;
  bpm: number;
  gridOffset: number;
  /** The track's measured beat subdivision (see analysis/groove.ts). */
  grid: number[];
  groove: string;
  grooveConfidence: number;
  durationSec: number;
  confidence: number;
  easyNotes: number;
  normalNotes: number;
  hardNotes: number;
}

/**
 * Display titles for the generated library, keyed by slug. Kept here (rather
 * than in the registry JSON) because they are editorial, not analysis output.
 * Every id in `registry-meta.json` must appear here; unmapped ids fall back to
 * the slug so a missing entry is visible rather than silently swallowed.
 */
const TITLES: Record<string, string> = {
  '8bit-dungeon-boss': '8bit Dungeon Boss',
  'angevin-b': 'Angevin B',
  'bit-quest': 'Bit Quest',
  carefree: 'Carefree',
  'cheery-monday': 'Cheery Monday',
  cipher: 'Cipher',
  'cut-and-run': 'Cut and Run',
  'digital-lemonade': 'Digital Lemonade',
  'disco-con-tutti': 'Disco con Tutti',
  electrodoodle: 'Electrodoodle',
  exhilarate: 'Exhilarate',
  'fluffing-a-duck': 'Fluffing a Duck',
  'getting-it-done': 'Getting it Done',
  'gymnopedie-no-1': 'Gymnopédie No. 1',
  'latin-industries': 'Latin Industries',
  'life-of-riley': 'Life of Riley',
  'maple-leaf-rag': 'Maple Leaf Rag',
  'monkeys-spinning-monkeys': 'Monkeys Spinning Monkeys',
  ouroboros: 'Ouroboros',
  pamgaea: 'Pamgaea',
  'pixel-peeker-polka-faster': 'Pixel Peeker Polka (faster)',
  robobozo: 'Robobozo',
  'salty-ditty': 'Salty Ditty',
  'scheming-weasel-faster': 'Scheming Weasel (faster)',
  'sneaky-snitch': 'Sneaky Snitch',
  'space-fighter-loop': 'Space Fighter Loop',
  'spazzmatica-polka': 'Spazzmatica Polka',
  'the-entertainer': 'The Entertainer',
  'video-dungeon-crawl': 'Video Dungeon Crawl',
  voltaic: 'Voltaic',
  wallpaper: 'Wallpaper',
  werq: 'Werq',
};

/**
 * The flagship track: hand-authored charts and metadata, pinned to first in the
 * library and excluded from the generated registry. Its values are fixed (do
 * not re-derive from analysis).
 */
const EDM_DETECTION_MODE: TrackMeta = {
  id: 'edm-detection-mode',
  title: 'EDM Detection Mode',
  artist: ARTIST,
  license: LICENSE,
  licenseUrl: LICENSE_URL,
  bpm: 128,
  gridOffset: 0.016,
  // Four-on-the-floor EDM: straight 16ths, hand-verified against the DAW-exact
  // 128 BPM grid. Fixed like the rest of this track's metadata — the editor
  // snaps to it, so it is a stated fact about the music, not analysis output.
  grid: [0, 0.25, 0.5, 0.75],
  durationSec: 105.04,
  audioUrl: trackUrl('edm-detection-mode'),
};

const generated: TrackMeta[] = (registryMeta as RegistryEntry[])
  .map((entry) => ({
    id: entry.id,
    title: TITLES[entry.id] ?? entry.id,
    artist: ARTIST,
    license: LICENSE,
    licenseUrl: LICENSE_URL,
    bpm: entry.bpm,
    gridOffset: entry.gridOffset,
    grid: entry.grid,
    durationSec: entry.durationSec,
    audioUrl: trackUrl(entry.id),
  }))
  .sort((a, b) => a.id.localeCompare(b.id));

/** Library metadata: the flagship first, then the generated tracks A→Z. */
export const BUNDLED_TRACKS: TrackMeta[] = [EDM_DETECTION_MODE, ...generated];

interface ChartModule {
  default: unknown;
}

/**
 * Every chart JSON in this directory, parsed once at module load. The glob
 * pulls `<slug>.{easy,normal,hard}.json` (including the flagship's hand-authored
 * charts); `registry-meta.json` does not match the pattern and is ignored here.
 */
const chartModules = import.meta.glob<ChartModule>('./*.{easy,normal,hard}.json', { eager: true });

/** Beatmaps parsed once at module load, keyed by `${trackId}:${difficulty}`. */
const BEATMAPS: ReadonlyMap<string, Beatmap> = new Map(
  Object.values(chartModules).map((module) => {
    const beatmap = parseBeatmap(module.default);
    return [beatmapKey(beatmap.trackId, beatmap.difficulty), beatmap] as const;
  }),
);

function beatmapKey(trackId: string, difficulty: Difficulty): string {
  return `${trackId}:${difficulty}`;
}

/** Whether a bundled track/difficulty pair has a registered beatmap. */
export function hasBundledBeatmap(trackId: string, difficulty: Difficulty): boolean {
  return BEATMAPS.has(beatmapKey(trackId, difficulty));
}

/** Looks up a pre-parsed bundled beatmap. Throws on an unknown track/difficulty pair. */
export function getBundledBeatmap(trackId: string, difficulty: Difficulty): Beatmap {
  const beatmap = BEATMAPS.get(beatmapKey(trackId, difficulty));
  if (!beatmap) {
    throw new Error(`No bundled beatmap for track "${trackId}" difficulty "${difficulty}".`);
  }
  return beatmap;
}
