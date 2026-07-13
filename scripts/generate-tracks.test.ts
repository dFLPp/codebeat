/**
 * Controller-run library generator (NOT part of the regular suite — gated by
 * GENERATE_DIR). For each `<slug>.f32` (f32le mono 22050) in GENERATE_DIR it
 * runs the in-app analysis pipeline and, for every track that clears the
 * quality gate, writes `src/data/tracks/<slug>.{easy,normal,hard}.json` and an
 * entry in `src/data/tracks/registry-meta.json` (combined, sorted by id).
 *
 * Duration is derived from the PCM length (samples / 22050); no manifest is
 * needed. Tracks that throw ("no steady tempo") or miss the gate (easy >= 40,
 * normal >= 80 notes, confidence >= 0.5) are skipped: their MP3 is deleted from
 * `public/tracks/` and any stale chart JSON is removed so the registry stays in
 * sync. `edm-detection-mode` is never processed here (no f32 for it) and keeps
 * its hand-authored charts and metadata in `src/data/tracks/index.ts`.
 *
 * Run: GENERATE_DIR=/path/to/f32s npx vitest run scripts/generate-tracks.test.ts
 */
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';
import { runPipeline } from '../src/analysis/pipeline';
import type { RawNote } from '../src/analysis/generate';

const dir = process.env.GENERATE_DIR;

const SAMPLE_RATE = 22050;
const TRACKS_DIR = fileURLToPath(new URL('../src/data/tracks', import.meta.url));
const PUBLIC_TRACKS_DIR = fileURLToPath(new URL('../public/tracks', import.meta.url));
const REGISTRY_META = join(TRACKS_DIR, 'registry-meta.json');

/** Quality gate — a track must clear all of these to be kept. */
const MIN_EASY_NOTES = 40;
const MIN_NORMAL_NOTES = 80;
const MIN_CONFIDENCE = 0.5;

const DIFFICULTIES = ['easy', 'normal', 'hard'] as const;

interface RegistryEntry {
  id: string;
  bpm: number;
  gridOffset: number;
  /** Measured beat subdivision (see analysis/groove.ts). */
  grid: number[];
  /** Which groove template won, and how well — diagnostics for the report. */
  groove: string;
  grooveConfidence: number;
  durationSec: number;
  confidence: number;
  easyNotes: number;
  normalNotes: number;
  hardNotes: number;
}

function round(x: number, digits: number): number {
  return +x.toFixed(digits);
}

/** Delete a track's chart JSONs (if present) — used when a track is dropped. */
function removeCharts(slug: string): void {
  for (const d of DIFFICULTIES) {
    const p = join(TRACKS_DIR, `${slug}.${d}.json`);
    if (existsSync(p)) rmSync(p);
  }
}

describe.skipIf(!dir)('bundled library generation (controller)', () => {
  it('analyzes every .f32 and writes charts + registry-meta.json', () => {
    const root = dir as string;
    const files = readdirSync(root)
      .filter((f) => f.endsWith('.f32'))
      .sort();

    const kept: RegistryEntry[] = [];
    const dropped: Array<{ slug: string; reason: string }> = [];
    const table: string[] = [];

    for (const f of files) {
      const slug = f.replace(/\.f32$/, '');
      const buf = readFileSync(join(root, f));
      const pcm = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
      const durationSec = pcm.length / SAMPLE_RATE;

      let drop: string | null = null;
      try {
        const r = runPipeline(pcm, SAMPLE_RATE, durationSec);
        const easyN = r.beatmaps.easy.length;
        const normalN = r.beatmaps.normal.length;
        const hardN = r.beatmaps.hard.length;

        if (r.confidence < MIN_CONFIDENCE) {
          drop = `low confidence ${r.confidence.toFixed(3)}`;
        } else if (easyN < MIN_EASY_NOTES) {
          drop = `easy ${easyN} < ${MIN_EASY_NOTES}`;
        } else if (normalN < MIN_NORMAL_NOTES) {
          drop = `normal ${normalN} < ${MIN_NORMAL_NOTES}`;
        }

        if (!drop) {
          for (const d of DIFFICULTIES) {
            const notes: RawNote[] = r.beatmaps[d].map((n) => {
              const out: RawNote = { t: round(n.t, 3) };
              if (n.d !== undefined && n.d > 0) out.d = round(n.d, 3);
              if (n.accent) out.accent = true;
              return out;
            });
            writeFileSync(
              join(TRACKS_DIR, `${slug}.${d}.json`),
              JSON.stringify({ trackId: slug, difficulty: d, notes }),
            );
          }
          kept.push({
            id: slug,
            bpm: round(r.bpm, 2),
            gridOffset: round(r.gridOffset, 4),
            grid: r.groove.fractions,
            groove: r.groove.name,
            grooveConfidence: r.groove.confidence,
            durationSec: round(durationSec, 2),
            confidence: round(r.confidence, 4),
            easyNotes: easyN,
            normalNotes: normalN,
            hardNotes: hardN,
          });
          table.push(
            `${slug.padEnd(28)} ${durationSec.toFixed(1).padStart(6)}s  bpm ${r.bpm
              .toFixed(1)
              .padStart(6)}  conf ${r.confidence.toFixed(3)}  ${r.groove.name.padEnd(10)} ` +
              `[${r.groove.fractions.map((f) => f.toFixed(2)).join(' ')}]`.padEnd(30) +
              `e/n/h ${easyN}/${normalN}/${hardN}`,
          );
        }
      } catch (err) {
        drop = `pipeline: ${err instanceof Error ? err.message : String(err)}`;
      }

      if (drop) {
        dropped.push({ slug, reason: drop });
        removeCharts(slug);
        // NEVER delete the MP3. Charts are derived and disposable; audio is
        // not. A past tuning pass that briefly thinned the charts deleted 15
        // source MP3s here, leaving a registry full of silent tracks and a
        // Quick Play that failed to boot half the time. A dropped track's
        // orphaned MP3 is harmless; a kept track's missing MP3 is a broken
        // game.
      }
    }

    kept.sort((a, b) => a.id.localeCompare(b.id));
    // Refuse to register a silent track: every kept id must have its audio.
    for (const entry of kept) {
      const mp3 = join(PUBLIC_TRACKS_DIR, `${entry.id}.mp3`);
      if (!existsSync(mp3)) {
        throw new Error(
          `Refusing to write registry: kept track "${entry.id}" has no MP3 at ${mp3}.`,
        );
      }
    }
    writeFileSync(REGISTRY_META, `${JSON.stringify(kept, null, 2)}\n`);

    // eslint-disable-next-line no-console
    console.log(
      `\n=== KEPT ${kept.length} ===\n${table.sort().join('\n')}\n\n=== DROPPED ${
        dropped.length
      } ===\n${dropped.map((d) => `${d.slug}: ${d.reason}`).join('\n')}\n`,
    );
  }, 600_000);
});
