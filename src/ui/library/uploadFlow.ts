/**
 * The library's music-tab upload controller.
 *
 * This wires the shared, pure {@link createUploadController} to the real
 * browser services (hashing, Web Audio decode, worker analysis, IndexedDB
 * cache) exactly as the standalone Upload screen does. The controller module
 * itself is untouched; only this construction is duplicated.
 *
 * NOTE(reconcile): `src/ui/screens/Upload.tsx` builds an identical controller
 * for the legacy standalone upload screen. Once App routes the library in
 * Upload's place, that screen (and its `uploadController` construction + the
 * `e2e/upload.spec.ts` that drives it) can be deleted, leaving this as the
 * single wiring. Left intact for now so the standalone screen keeps working.
 */

import { analyzeInWorker, decodeAudioFile } from '../../analysis/decode';
import { sha256Hex } from '../../game/hash';
import {
  getCachedBeatmap,
  listTracks,
  saveCachedBeatmap,
  saveTrack,
} from '../../persistence/db';
import {
  createUploadController,
  type UploadState,
} from '../screens/uploadController';

export const libraryUploadController = createUploadController({
  hash: sha256Hex,
  decode: decodeAudioFile,
  analyze: (decoded, onProgress) =>
    analyzeInWorker(decoded, (stage, pct) => {
      if (stage === 'onsets' || stage === 'tempo' || stage === 'generate') {
        onProgress(stage, pct);
      }
    }),
  listTracks,
  getCachedBeatmap,
  saveTrack,
  saveCachedBeatmap,
  now: Date.now,
});

/** Blank starting state — no message shown until an upload begins. */
export const IDLE_UPLOAD_STATE: UploadState = {
  phase: 'validating',
  message: '',
  progress: 0,
};

/** An upload is in flight (not idle, not settled) — used to disable inputs. */
export function isUploadBusy(state: UploadState): boolean {
  return state.phase !== 'done' && state.phase !== 'error' && state.message !== '';
}
