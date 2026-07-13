/**
 * One-off controller harness (NOT part of the regular suite — gated by
 * INSPECT_F32): runs the in-app pipeline on a single f32le mono 22050 file
 * and writes the full AnalysisResult JSON next to it, so a user's cached
 * beatmap can be reproduced and audited outside the browser.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import { analyzeOnsets } from '../src/analysis/onsets';
import { runPipeline } from '../src/analysis/pipeline';

const file = process.env.INSPECT_F32;

describe.skipIf(!file)('user-track pipeline reproduction', () => {
  it('runs the pipeline and dumps the analysis result + generator inputs', () => {
    const buf = readFileSync(file as string);
    const pcm = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
    const durationSec = pcm.length / 22050;
    const result = runPipeline(pcm, 22050, durationSec);
    writeFileSync(`${file}.analysis.json`, JSON.stringify(result));
    // Generator-input fixture (onsets with band strengths + energy) so chart
    // grammar can be regression-tested against human tap references.
    const onsetAnalysis = analyzeOnsets(pcm, 22050);
    writeFileSync(
      `${file}.geninput.json`,
      JSON.stringify({
        bpm: result.bpm,
        gridOffset: result.gridOffset,
        durationSec: +durationSec.toFixed(3),
        onsets: onsetAnalysis.onsets,
        bandOnsets: onsetAnalysis.bandOnsets,
        energy: onsetAnalysis.energy,
      }),
    );
    console.log(
      `bpm=${result.bpm} gridOffset=${result.gridOffset} confidence=${result.confidence} ` +
        `notes: easy=${result.beatmaps.easy.length} normal=${result.beatmaps.normal.length} hard=${result.beatmaps.hard.length}`,
    );
  });
});
