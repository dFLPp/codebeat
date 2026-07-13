/**
 * Controller-run Phase 3 acceptance harness (NOT part of the regular suite —
 * gated by VALIDATE_DIR). For each <name>.f32 (f32le mono 22050) in
 * VALIDATE_DIR, runs the in-app pipeline and writes <name>.app.json plus a
 * combined summary.json comparing against <name>.ref.json (reference tool
 * output). Report-only: assertions never fail on quality metrics.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { runPipeline } from '../src/analysis/pipeline';

const dir = process.env.VALIDATE_DIR;

const CAPS: Record<string, number> = { easy: 2.5, normal: 3.5, hard: 6.0 };

function capViolations(notes: Array<{ t: number }>, cap: number): number {
  let violations = 0;
  for (let i = 0; i < notes.length; i++) {
    const w = notes.filter((n) => n.t >= notes[i].t && n.t < notes[i].t + 1);
    if (w.length > cap) violations++;
  }
  return violations;
}

describe.skipIf(!dir)('five-track validation (controller acceptance)', () => {
  it('runs the in-app pipeline on every .f32 and writes summary.json', () => {
    const root = dir as string;
    const files = readdirSync(root).filter((f) => f.endsWith('.f32'));
    const summary: Record<string, unknown> = {};
    for (const f of files) {
      const base = f.replace(/\.f32$/, '');
      const buf = readFileSync(join(root, f));
      const pcm = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
      const durationSec = pcm.length / 22050;
      let result: Record<string, unknown>;
      try {
        const r = runPipeline(pcm, 22050, durationSec);
        const ref = JSON.parse(readFileSync(join(root, `${base}.ref.json`), 'utf8')) as {
          bpm: number;
          gridOffset: number;
        };
        const caps = Object.fromEntries(
          Object.entries(r.beatmaps).map(([d, notes]) => [
            d,
            { notes: notes.length, capViolations: capViolations(notes, CAPS[d] ?? 3.5) },
          ]),
        );
        result = {
          appBpm: r.bpm,
          refBpm: ref.bpm,
          bpmDelta: +Math.abs(r.bpm - ref.bpm).toFixed(2),
          appOffset: r.gridOffset,
          refOffset: ref.gridOffset,
          confidence: +r.confidence.toFixed(4),
          durationSec: +durationSec.toFixed(1),
          charts: caps,
          pass:
            Math.abs(r.bpm - ref.bpm) <= 1 &&
            r.confidence >= 0.55 &&
            Object.values(caps).every((c) => c.capViolations === 0),
        };
        writeFileSync(join(root, `${base}.app.json`), JSON.stringify(r.beatmaps));
      } catch (err) {
        result = { error: err instanceof Error ? err.message : String(err), pass: false };
      }
      summary[base] = result;
    }
    writeFileSync(join(root, 'summary.json'), JSON.stringify(summary, null, 2));
  }, 600_000);
});
