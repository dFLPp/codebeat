/**
 * Dedicated worker entry for the analysis pipeline.
 *
 * Two jobs, both heavy enough that the UI thread must not do them:
 *
 *  - `chart`: the full {@link runPipeline} — onsets, tempo, groove, beatmaps.
 *  - `candidates`: onset analysis only, returning the LEAD-VOICE onsets for the
 *    chart editor to draw as ghost notes. The editor needs where the melody
 *    attacks, not a chart; running the generator for that would be waste, and
 *    running the STFT on the main thread would freeze the timeline.
 *
 * Streams `{type:'progress'}` posts per stage and ends with exactly one
 * `{type:'done'}`, `{type:'candidates'}` or `{type:'error'}`.
 *
 * Kept intentionally thin: every analysis decision lives in `pipeline.ts` and
 * `onsets.ts`.
 */

import { analyzeOnsets } from './onsets';
import { runPipeline } from './pipeline';
import type { AnalysisResult, PipelineStage } from './pipeline';

/** Message posted to the worker to start work (PCM buffer transferred). */
export interface AnalysisRequest {
  /** `chart` runs the whole pipeline; `candidates` returns lead-voice onsets. */
  kind: 'chart' | 'candidates';
  pcm: Float32Array;
  sampleRate: number;
  durationSec: number;
}

/** Messages the worker posts back to the main thread. */
export type WorkerMessage =
  | { type: 'progress'; stage: PipelineStage; pct: number }
  | { type: 'done'; result: AnalysisResult }
  | { type: 'candidates'; onsets: Array<{ t: number; s: number }> }
  | { type: 'error'; message: string };

// `self` is the DedicatedWorkerGlobalScope at runtime; the project's tsconfig
// ships the DOM lib rather than the WebWorker lib, so we reach `postMessage`
// through the structurally-compatible `Worker` type instead of pulling in the
// WebWorker lib (which collides with DOM globals).
const post = (message: WorkerMessage): void => {
  (self as unknown as Worker).postMessage(message);
};

self.onmessage = (event: MessageEvent<AnalysisRequest>): void => {
  const { kind, pcm, sampleRate, durationSec } = event.data;
  try {
    if (kind === 'candidates') {
      const analysis = analyzeOnsets(pcm, sampleRate, (pct) => {
        post({ type: 'progress', stage: 'onsets', pct });
      });
      post({ type: 'candidates', onsets: analysis.leadOnsets });
      return;
    }
    const result = runPipeline(pcm, sampleRate, durationSec, (stage, pct) => {
      post({ type: 'progress', stage, pct });
    });
    post({ type: 'done', result });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : 'Analysis failed.' });
  }
};
