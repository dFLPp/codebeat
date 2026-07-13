import { File as NodeFile } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import type { AnalysisResult } from '../../analysis/pipeline';
import type { Difficulty } from '../../core/types';
import type { CachedTrack, RawNotes } from '../../persistence/db';
import {
  createUploadController,
  type UploadControllerDeps,
  type UploadPhase,
} from './uploadController';

const NOTES: Record<'easy' | 'normal' | 'hard', RawNotes> = {
  easy: [{ t: 1 }],
  normal: [{ t: 0.5 }, { t: 1 }],
  hard: [{ t: 0.5 }, { t: 0.75 }, { t: 1 }],
};

const ANALYSIS: AnalysisResult = {
  bpm: 128,
  gridOffset: 0.125,
  confidence: 0.82,
  groove: { fractions: [0, 0.25, 0.5, 0.75], confidence: 0.91, name: 'binary-4' },
  durationSec: 90,
  beatmaps: NOTES,
};

function audioFile(size = 4): File {
  return new NodeFile([new Uint8Array(size)], 'local-track.mp3', {
    type: 'audio/mpeg',
  }) as unknown as File;
}

function dependencies(
  overrides: Partial<UploadControllerDeps> = {},
): UploadControllerDeps {
  return {
    hash: vi.fn().mockResolvedValue('file-hash'),
    decode: vi.fn().mockResolvedValue({
      pcm: new Float32Array([0, 1]),
      sampleRate: 22050 as const,
      durationSec: 90,
    }),
    analyze: vi.fn().mockImplementation(async (_decoded, onProgress) => {
      onProgress('onsets', 0.5);
      onProgress('tempo', 1);
      onProgress('generate', 1);
      return ANALYSIS;
    }),
    listTracks: vi.fn().mockResolvedValue([]),
    getCachedBeatmap: vi.fn().mockResolvedValue(null),
    saveTrack: vi.fn().mockResolvedValue(undefined),
    saveCachedBeatmap: vi.fn().mockResolvedValue(undefined),
    now: () => 1_700_000_000_000,
    ...overrides,
  };
}

function phaseRecorder(): {
  phases: UploadPhase[];
  onState: (state: { phase: UploadPhase }) => void;
} {
  const phases: UploadPhase[] = [];
  return { phases, onState: (state) => phases.push(state.phase) };
}

describe('upload controller', () => {
  it('validates, hashes, decodes, analyzes, caches, and completes a fresh upload', async () => {
    const deps = dependencies();
    const { phases, onState } = phaseRecorder();

    const ready = await createUploadController(deps).process(audioFile(), onState);

    expect(ready.cached).toBe(false);
    expect(ready.fileHash).toBe('file-hash');
    expect(ready.beatmaps).toEqual(NOTES);
    expect(ready.addedAt).toBe(1_700_000_000_000);
    expect(phases).toEqual([
      'validating',
      'hashing',
      'decoding',
      'analyzing',
      'analyzing',
      'analyzing',
      'saving',
      'done',
    ]);
    expect(deps.decode).toHaveBeenCalledOnce();
    expect(deps.analyze).toHaveBeenCalledOnce();
    expect(deps.saveTrack).toHaveBeenCalledWith(
      expect.objectContaining({ fileHash: 'file-hash', blob: expect.anything() }),
    );
    expect(deps.saveCachedBeatmap).toHaveBeenCalledTimes(3);
  });

  const cachedTrack = (
    overrides: Partial<Omit<CachedTrack, 'blob'>> = {},
  ): Omit<CachedTrack, 'blob'> => ({
    fileHash: 'file-hash',
    name: 'Previously cached.mp3',
    sizeBytes: 123,
    durationSec: 90,
    bpm: 128,
    gridOffset: 0.125,
    grid: [0, 0.25, 0.5, 0.75],
    confidence: 0.82,
    addedAt: 100,
    ...overrides,
  });

  const cacheHitDeps = (
    track: Omit<CachedTrack, 'blob'>,
  ): Partial<UploadControllerDeps> => ({
    listTracks: vi.fn().mockResolvedValue([track]),
    getCachedBeatmap: vi
      .fn()
      .mockImplementation(async (_hash: string, difficulty: Difficulty) => NOTES[difficulty]),
  });

  it('uses a complete cache hit and skips decode and analysis', async () => {
    const deps = dependencies(cacheHitDeps(cachedTrack()));
    const { phases, onState } = phaseRecorder();

    const ready = await createUploadController(deps).process(audioFile(), onState);

    expect(ready.cached).toBe(true);
    expect(ready.name).toBe('Previously cached.mp3');
    expect(ready.blob).toBeInstanceOf(Blob);
    expect(ready.grid).toEqual([0, 0.25, 0.5, 0.75]);
    expect(phases).toEqual(['validating', 'hashing', 'cached', 'done']);
    expect(deps.decode).not.toHaveBeenCalled();
    expect(deps.analyze).not.toHaveBeenCalled();
    expect(deps.saveTrack).not.toHaveBeenCalled();
  });

  it('re-analyzes a cached track that predates groove measurement', async () => {
    // Charts can be cached and current while the RECORD is old — it was written
    // before tracks carried a measured grid. There is no honest way to invent
    // one, and the editor snaps to it, so this is a cache MISS: re-analyze and
    // rewrite the record. Guessing half-beats here is the very bug the groove
    // measurement exists to remove.
    const deps = dependencies(cacheHitDeps(cachedTrack({ grid: undefined })));
    const { phases, onState } = phaseRecorder();

    const ready = await createUploadController(deps).process(audioFile(), onState);

    expect(ready.cached).toBe(false);
    expect(ready.grid).toEqual(ANALYSIS.groove.fractions);
    expect(phases).toContain('decoding');
    expect(deps.analyze).toHaveBeenCalledOnce();
    expect(deps.saveTrack).toHaveBeenCalledWith(
      expect.objectContaining({ grid: ANALYSIS.groove.fractions }),
    );
  });

  it('rejects an oversized file before hashing and surfaces an error state', async () => {
    const deps = dependencies();
    const states: Array<{ phase: UploadPhase; message: string }> = [];

    await expect(
      createUploadController(deps).process(
        audioFile(15 * 1024 * 1024 + 1),
        (state) => states.push({ phase: state.phase, message: state.message }),
      ),
    ).rejects.toThrow('15 MB or less');

    expect(states.map(({ phase }) => phase)).toEqual(['validating', 'error']);
    expect(states.at(-1)?.message).toContain('15 MB or less');
    expect(deps.hash).not.toHaveBeenCalled();
  });

  it('surfaces decode and analysis failures as inline-ready error states', async () => {
    for (const overrides of [
      { decode: vi.fn().mockRejectedValue(new Error('Audio could not be decoded.')) },
      { analyze: vi.fn().mockRejectedValue(new Error('No steady tempo found.')) },
    ]) {
      const deps = dependencies(overrides);
      const { phases, onState } = phaseRecorder();

      await expect(
        createUploadController(deps).process(audioFile(), onState),
      ).rejects.toThrow();
      expect(phases.at(-1)).toBe('error');
    }
  });

  it('keeps the in-memory analysis playable when cache writes fail', async () => {
    const deps = dependencies({
      saveTrack: vi.fn().mockRejectedValue(new Error('storage failed')),
    });

    const ready = await createUploadController(deps).process(audioFile(), () => {});

    expect(ready.beatmaps).toEqual(NOTES);
    expect(ready.cacheWarning).toContain('storage');
  });
});
