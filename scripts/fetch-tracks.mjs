#!/usr/bin/env node
/**
 * Downloads the bundled music library from Kevin MacLeod's incompetech
 * (CC BY 4.0, instrumental). Each candidate is fetched to
 * `public/tracks/<slug>.mp3`; existing files are skipped and every download is
 * verified to exceed 500 KB. The existing `edm-detection-mode.mp3` is never
 * touched (it is not in the candidate list).
 *
 * Usage: node scripts/fetch-tracks.mjs
 *
 * The candidate list here is the single source of truth for which tracks the
 * library pulls in. `scripts/generate-tracks.test.ts` analyzes whatever MP3s
 * land in `public/tracks/`, and `src/data/tracks/index.ts` carries the matching
 * slug -> display-title map.
 */
import { createWriteStream } from 'node:fs';
import { mkdir, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT_DIR = join(ROOT, 'public', 'tracks');
const BASE = 'https://incompetech.com/music/royalty-free/mp3-royaltyfree';
const MIN_BYTES = 500 * 1024;

/** kebab-case a display string: lowercase, non-alphanumerics -> single hyphen. */
export function slugify(s) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Candidate library. `remote` is the exact incompetech title (used to build the
 * URL and, when omitted, the slug/display). `display` overrides the shown title
 * where the remote filename is not what we want to present (e.g. "Cipher2").
 */
export const CANDIDATES = [
  // --- Electronic / EDM / chiptune ---
  { remote: 'Cipher2', slug: 'cipher', display: 'Cipher' },
  { remote: 'Electrodoodle' },
  { remote: 'Voltaic' },
  { remote: 'Exhilarate' },
  { remote: 'Disco con Tutti' },
  { remote: 'Funkorama' },
  { remote: 'Deadly Roulette' },
  { remote: 'Bit Quest' },
  { remote: '8bit Dungeon Boss' },
  { remote: 'Video Dungeon Crawl' },
  { remote: 'Blip Stream' },
  { remote: 'Pamgaea' },
  { remote: 'Ouroboros' },
  { remote: 'Digital Lemonade' },
  { remote: 'Overworld' },
  { remote: 'Space Fighter Loop' },
  { remote: 'Getting it Done' },
  { remote: 'Robobozo' },
  { remote: 'Werq' },
  { remote: 'Cut and Run' },
  { remote: 'The Complex' },
  { remote: 'Latin Industries' },
  { remote: 'Raving Energy' },
  { remote: 'Salty Ditty' },
  { remote: 'Spazzmatica Polka' },
  { remote: 'Pixel Peeker Polka - faster', slug: 'pixel-peeker-polka-faster', display: 'Pixel Peeker Polka (faster)' },
  // --- Piano / classical / rag ---
  { remote: 'Gymnopedie No 1', display: 'Gymnopédie No. 1' },
  { remote: 'Canon in D Major' },
  { remote: 'Fig Leaf Rag' },
  { remote: 'Maple Leaf Rag' },
  { remote: 'The Entertainer' },
  { remote: 'Frost Waltz' },
  { remote: 'Angevin B' },
  { remote: 'Wholesome' },
  { remote: 'Carefree' },
  { remote: 'Cheery Monday' },
  { remote: 'Life of Riley' },
  { remote: 'Happy Alley' },
  { remote: 'Fluffing a Duck' },
  { remote: 'Thatched Villagers' },
  { remote: 'Silly Fun' },
  { remote: 'Sneaky Snitch' },
  { remote: 'Scheming Weasel faster', slug: 'scheming-weasel-faster', display: 'Scheming Weasel (faster)' },
  { remote: 'Monkeys Spinning Monkeys' },
  { remote: 'Wallpaper' },
].map((c) => ({
  ...c,
  slug: c.slug ?? slugify(c.remote),
  display: c.display ?? c.remote,
}));

async function fileSize(path) {
  try {
    return (await stat(path)).size;
  } catch {
    return -1;
  }
}

async function download(candidate) {
  const dest = join(OUT_DIR, `${candidate.slug}.mp3`);
  const existing = await fileSize(dest);
  if (existing > MIN_BYTES) {
    return { ...candidate, status: 'skip', bytes: existing };
  }
  const url = `${BASE}/${encodeURIComponent(candidate.remote)}.mp3`;
  const res = await fetch(url);
  if (!res.ok || !res.body) {
    return { ...candidate, status: `http ${res.status}`, bytes: 0 };
  }
  await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
  const bytes = await fileSize(dest);
  if (bytes < MIN_BYTES) {
    await unlink(dest).catch(() => {});
    return { ...candidate, status: `too small (${bytes}B)`, bytes };
  }
  return { ...candidate, status: 'ok', bytes };
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const results = [];
  for (const c of CANDIDATES) {
    // eslint-disable-next-line no-await-in-loop
    const r = await download(c).catch((err) => ({
      ...c,
      status: `error: ${err instanceof Error ? err.message : String(err)}`,
      bytes: 0,
    }));
    results.push(r);
    process.stdout.write(
      `${r.status.padEnd(14)} ${r.slug.padEnd(28)} ${(r.bytes / 1024).toFixed(0).padStart(6)} KB\n`,
    );
  }
  const ok = results.filter((r) => r.status === 'ok' || r.status === 'skip');
  const failed = results.filter((r) => r.status !== 'ok' && r.status !== 'skip');
  console.log(`\n${ok.length}/${results.length} available; ${failed.length} failed`);
  if (failed.length) {
    console.log('Failed:', failed.map((f) => `${f.slug} (${f.status})`).join(', '));
  }
}

// Only run when invoked directly (not when imported for its CANDIDATES map).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
