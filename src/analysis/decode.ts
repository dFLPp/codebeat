/**
 * Main-thread audio decode + worker glue for the analysis pipeline.
 *
 * `decodeToMono22050` runs on the UI thread via `OfflineAudioContext` (async,
 * non-blocking) to turn encoded audio bytes into mono 22050 Hz PCM;
 * `decodeAudioFile` wraps it with the UPLOAD limits and their user-facing
 * messages. `analyzeInWorker` and `findCandidatesInWorker` then hand that PCM to
 * the dedicated worker (transferring the buffer) and resolve with the analysis
 * result, or with the lead-voice onsets the chart editor draws as ghost notes.
 *
 * Browser-only (Web Audio + Worker); covered by e2e, not node unit tests.
 */

import AnalysisWorker from './analysis.worker?worker';
import type { AnalysisResult } from './pipeline';
import type { AnalysisRequest, WorkerMessage } from './analysis.worker';

/** Target analysis sample rate: mono, 22050 Hz. */
const TARGET_SAMPLE_RATE = 22050;
/** Maximum upload size, in bytes (15 MB). */
const MAX_FILE_BYTES = 15 * 1024 * 1024;
/** Maximum track duration, in seconds (8 minutes). */
const MAX_DURATION_SEC = 480;

/** Decoded mono PCM at the fixed analysis sample rate. */
export interface DecodedAudio {
  pcm: Float32Array;
  sampleRate: 22050;
  durationSec: number;
}

/**
 * Decode encoded audio bytes to mono 22050 Hz PCM — the one sample rate every
 * analysis stage is tuned for (STFT window, band edges, hop).
 *
 * NOTE: `decodeAudioData` DETACHES `bytes`. Callers that still need the encoded
 * bytes (the chart editor decodes them a second time for playback) must pass a
 * copy.
 *
 * @throws Error when the bytes are not decodable audio.
 */
export async function decodeToMono22050(bytes: ArrayBuffer): Promise<DecodedAudio> {
  // Decode at the target rate; decodeAudioData resamples to the context rate,
  // but channel count is preserved until the render below mixes to mono.
  const decodeCtx = new OfflineAudioContext(1, 1, TARGET_SAMPLE_RATE);
  let decoded: AudioBuffer;
  try {
    decoded = await decodeCtx.decodeAudioData(bytes);
  } catch {
    throw new Error(
      "That file couldn't be decoded as audio. Please upload a valid audio file (MP3, WAV, OGG, or M4A).",
    );
  }

  // Render through a mono, target-rate context to mix down and resample cleanly.
  const frames = Math.max(1, Math.ceil(decoded.duration * TARGET_SAMPLE_RATE));
  const renderCtx = new OfflineAudioContext(1, frames, TARGET_SAMPLE_RATE);
  const source = renderCtx.createBufferSource();
  source.buffer = decoded;
  source.connect(renderCtx.destination);
  source.start();
  const rendered = await renderCtx.startRendering();

  // Copy channel 0 into a standalone ArrayBuffer so it can be transferred to the
  // worker without detaching the rendered AudioBuffer's internal storage.
  const channel = rendered.getChannelData(0);
  const pcm = new Float32Array(channel.length);
  pcm.set(channel);

  return { pcm, sampleRate: TARGET_SAMPLE_RATE, durationSec: pcm.length / TARGET_SAMPLE_RATE };
}

/**
 * Decode an UPLOADED audio file to mono 22050 Hz PCM.
 *
 * Enforces the upload limits with distinct, user-facing messages (surfaced in
 * the UI): the file must be <= 15 MB, decodable as audio, and <= 480s long.
 * These are limits on what a player may ADD to the library — bundled tracks and
 * already-cached audio go straight through {@link decodeToMono22050}.
 *
 * @throws Error with a distinct message for each of: file too large, undecodable
 *         audio, or track too long.
 */
export async function decodeAudioFile(file: File): Promise<DecodedAudio> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('That file is too large. Please upload an audio file of 15 MB or less.');
  }
  const decoded = await decodeToMono22050(await file.arrayBuffer());
  if (decoded.durationSec > MAX_DURATION_SEC) {
    throw new Error('That track is too long. Please upload audio of 8 minutes (480s) or less.');
  }
  return decoded;
}

/**
 * Run the analysis pipeline for `decoded` in a dedicated worker.
 *
 * Transfers the PCM buffer (zero-copy) to the worker, forwards each progress
 * post to `onProgress`, and resolves with the {@link AnalysisResult} on
 * `done` or rejects with the worker's error message. The worker is terminated
 * once settled.
 *
 * @param decoded    Mono PCM from {@link decodeAudioFile}. Its backing buffer is
 *                   transferred and becomes unusable on the calling thread.
 * @param onProgress Progress callback `(stage, pct)`; `pct` is in [0,1].
 */
export function analyzeInWorker(
  decoded: DecodedAudio,
  onProgress: (stage: string, pct: number) => void,
): Promise<AnalysisResult> {
  return runInWorker(decoded, 'chart', onProgress, (message) =>
    message.type === 'done' ? message.result : null,
  );
}

/**
 * Lead-voice onsets for `decoded` — where the melody and the things playing over
 * the bass attack — computed in the worker.
 *
 * These are the chart editor's GHOST NOTES: the player sees exactly where the
 * music strikes and clicks the ones they want charted, instead of tapping them
 * in real time through ~150ms of motor and output latency. It is the mechanical
 * half of charting (finding the attacks) handed to the machine, with the half
 * that actually needs ears (which attacks belong in the chart) left to the
 * player — which is the whole thesis of the editor.
 *
 * @param decoded Mono PCM; its backing buffer is transferred and becomes
 *                unusable on the calling thread.
 */
export function findCandidatesInWorker(
  decoded: DecodedAudio,
  onProgress?: (pct: number) => void,
): Promise<Array<{ t: number; s: number }>> {
  return runInWorker(
    decoded,
    'candidates',
    (_stage, pct) => onProgress?.(pct),
    (message) => (message.type === 'candidates' ? message.onsets : null),
  );
}

/**
 * Shared worker plumbing: post the PCM (transferred), stream progress, settle on
 * the first terminal message `resolveWith` recognizes, and always terminate.
 */
function runInWorker<T>(
  decoded: DecodedAudio,
  kind: AnalysisRequest['kind'],
  onProgress: (stage: string, pct: number) => void,
  resolveWith: (message: WorkerMessage) => T | null,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new AnalysisWorker();

    worker.onmessage = (event: MessageEvent<WorkerMessage>): void => {
      const message = event.data;
      if (message.type === 'progress') {
        onProgress(message.stage, message.pct);
        return;
      }
      if (message.type === 'error') {
        worker.terminate();
        reject(new Error(message.message));
        return;
      }
      const value = resolveWith(message);
      if (value !== null) {
        worker.terminate();
        resolve(value);
      }
    };

    worker.onerror = (event: ErrorEvent): void => {
      worker.terminate();
      reject(new Error(event.message || 'The analysis worker crashed unexpectedly.'));
    };

    const request: AnalysisRequest = {
      kind,
      pcm: decoded.pcm,
      sampleRate: decoded.sampleRate,
      durationSec: decoded.durationSec,
    };
    worker.postMessage(request, [request.pcm.buffer as ArrayBuffer]);
  });
}
