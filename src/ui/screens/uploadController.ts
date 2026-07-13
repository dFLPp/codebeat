import type { DecodedAudio } from '../../analysis/decode';
import type { AnalysisResult, PipelineStage } from '../../analysis/pipeline';
import type { Difficulty } from '../../core/types';
import type { CachedTrack, RawNotes } from '../../persistence/db';

const DIFFICULTIES = ['easy', 'normal', 'hard'] as const satisfies readonly Difficulty[];
const MAX_FILE_BYTES = 15 * 1024 * 1024;

export type UploadPhase =
  | 'validating'
  | 'hashing'
  | 'decoding'
  | 'analyzing'
  | 'cached'
  | 'saving'
  | 'done'
  | 'error';

export interface UploadState {
  phase: UploadPhase;
  message: string;
  /** Overall progress in [0, 1]. Indeterminate phases use 0. */
  progress: number;
  stage?: PipelineStage;
}

export interface UploadReady extends Omit<CachedTrack, 'blob'> {
  blob: Blob;
  /**
   * Always present, unlike on the persisted record: a cache hit that lacks a
   * measured groove is treated as a MISS and re-analyzed (see `process`). The
   * editor snaps to this grid, and half-beats are exactly the wrong guess.
   */
  grid: number[];
  beatmaps: Record<Difficulty, RawNotes>;
  cached: boolean;
  cacheWarning?: string;
}

export interface UploadControllerDeps {
  hash(bytes: ArrayBuffer): Promise<string>;
  decode(file: File): Promise<DecodedAudio>;
  analyze(
    decoded: DecodedAudio,
    onProgress: (stage: PipelineStage, pct: number) => void,
  ): Promise<AnalysisResult>;
  listTracks(): Promise<Array<Omit<CachedTrack, 'blob'>>>;
  getCachedBeatmap(fileHash: string, difficulty: Difficulty): Promise<RawNotes | null>;
  saveTrack(track: CachedTrack): Promise<void>;
  saveCachedBeatmap(
    fileHash: string,
    difficulty: Difficulty,
    notes: RawNotes,
  ): Promise<void>;
  now(): number;
}

export interface UploadController {
  process(file: File, onState: (state: UploadState) => void): Promise<UploadReady>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function analysisProgress(stage: PipelineStage, pct: number): number {
  const bounded = Math.min(1, Math.max(0, pct));
  switch (stage) {
    case 'onsets':
      return bounded * 0.6;
    case 'tempo':
      return 0.6 + bounded * 0.12;
    case 'groove':
      return 0.72 + bounded * 0.03;
    case 'generate':
      return 0.75 + bounded * 0.25;
  }
}

function analysisLabel(stage: PipelineStage): string {
  switch (stage) {
    case 'onsets':
      return 'Finding beats...';
    case 'tempo':
      return 'Detecting tempo...';
    case 'groove':
      return 'Measuring the groove...';
    case 'generate':
      return 'Generating beatmaps...';
  }
}

function notesRecord(notes: Array<RawNotes | null>): Record<Difficulty, RawNotes> | null {
  if (notes.some((entry) => entry === null)) return null;
  return {
    easy: notes[0]!,
    normal: notes[1]!,
    hard: notes[2]!,
  };
}

export function createUploadController(deps: UploadControllerDeps): UploadController {
  return {
    async process(file, onState) {
      const emit = (
        phase: UploadPhase,
        message: string,
        progress = 0,
        stage?: PipelineStage,
      ): void => onState({ phase, message, progress, ...(stage ? { stage } : {}) });

      try {
        emit('validating', 'Validating audio...');
        if (file.size > MAX_FILE_BYTES) {
          throw new Error(
            'That file is too large. Please upload an audio file of 15 MB or less.',
          );
        }

        emit('hashing', 'Checking local cache...');
        const fileHash = await deps.hash(await file.arrayBuffer());
        let cacheWarning: string | undefined;
        let tracks: Array<Omit<CachedTrack, 'blob'>> = [];
        try {
          tracks = await deps.listTracks();
        } catch (error) {
          cacheWarning = `Local storage could not be read: ${errorMessage(error)}`;
        }

        const cachedTrack = tracks.find((track) => track.fileHash === fileHash);
        if (cachedTrack) {
          let cachedNotes: Array<RawNotes | null> = [];
          try {
            cachedNotes = await Promise.all(
              DIFFICULTIES.map((difficulty) =>
                deps.getCachedBeatmap(fileHash, difficulty),
              ),
            );
          } catch (error) {
            cacheWarning = `Local storage could not be read: ${errorMessage(error)}`;
          }
          const beatmaps = notesRecord(cachedNotes);
          // A track cached before groove measurement existed carries no grid,
          // and there is no honest way to invent one — so it is a cache MISS,
          // not a hit with a default. Re-analyzing costs one pass; guessing
          // half-beats costs every note the player later edits.
          const grid = cachedTrack.grid;
          if (beatmaps && grid !== undefined && grid.length > 0) {
            emit('cached', 'Cached analysis found.', 1);
            const ready: UploadReady = {
              ...cachedTrack,
              grid,
              blob: file,
              beatmaps,
              cached: true,
              ...(cacheWarning ? { cacheWarning } : {}),
            };
            emit('done', 'Ready to play (cached).', 1);
            return ready;
          }
        }

        emit('decoding', 'Decoding...');
        const decoded = await deps.decode(file);
        const analysis = await deps.analyze(decoded, (stage, pct) => {
          emit('analyzing', analysisLabel(stage), analysisProgress(stage, pct), stage);
        });

        const track: CachedTrack = {
          fileHash,
          name: file.name,
          sizeBytes: file.size,
          durationSec: analysis.durationSec,
          bpm: analysis.bpm,
          gridOffset: analysis.gridOffset,
          grid: [...analysis.groove.fractions],
          confidence: analysis.confidence,
          addedAt: deps.now(),
          blob: file,
        };

        emit('saving', 'Saving to local cache...', 1);
        const writes = await Promise.allSettled([
          deps.saveTrack(track),
          ...DIFFICULTIES.map((difficulty) =>
            deps.saveCachedBeatmap(fileHash, difficulty, analysis.beatmaps[difficulty]),
          ),
        ]);
        const failedWrite = writes.find(
          (result): result is PromiseRejectedResult => result.status === 'rejected',
        );
        if (failedWrite) {
          cacheWarning = `Track is ready, but local storage failed: ${errorMessage(failedWrite.reason)}`;
        }

        const ready: UploadReady = {
          ...track,
          grid: [...analysis.groove.fractions],
          beatmaps: analysis.beatmaps,
          cached: false,
          ...(cacheWarning ? { cacheWarning } : {}),
        };
        emit('done', 'Analysis complete.', 1);
        return ready;
      } catch (error) {
        const message = errorMessage(error);
        emit('error', message);
        throw error;
      }
    },
  };
}
