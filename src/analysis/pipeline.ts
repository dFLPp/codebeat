/**
 * Pure analysis pipeline: mono PCM -> tempo + groove + multi-difficulty beatmaps.
 *
 * Chains the deterministic DSP stages (onset envelope -> tempo/grid fit ->
 * groove measurement -> beatmap generation) into a single result. Free of I/O,
 * randomness, `Date`, and locale/time dependence: identical
 * `(pcm, sampleRate, durationSec)` always yields deep-equal output, which the
 * worker relies on and the tests assert.
 *
 * Runs on either thread; the worker calls it off the main thread on the
 * transferred buffer, but it is equally a plain function for node unit tests.
 */

import type { Difficulty } from '../core/types';
import { STFT_HOP, analyzeOnsets } from './onsets';
import { estimateTempo, refineGridPhaseByKick } from './tempo';
import { measureGroove, type GrooveGrid } from './groove';
import { generateNotes, type RawNote } from './generate';

/** Progress stages emitted by {@link runPipeline}, in order. */
export type PipelineStage = 'onsets' | 'tempo' | 'groove' | 'generate';

/** Result of analyzing one track: fitted grid, groove, and per-difficulty charts. */
export interface AnalysisResult {
  /** Beats per minute of the fitted grid. */
  bpm: number;
  /** Phase of the beat grid, in seconds (first grid point). */
  gridOffset: number;
  /** Grid-fit confidence in [0,1]. */
  confidence: number;
  /**
   * WHERE INSIDE THE BEAT this track puts its notes (see groove.ts). Carried
   * out of analysis because two very different consumers need the same answer:
   * the generator places notes on it, and the chart editor SNAPS the player's
   * taps to it. If those two disagreed, hand-editing a chart would silently
   * drag every note onto a position the music does not play.
   */
  groove: GrooveGrid;
  /** Track duration in seconds. */
  durationSec: number;
  /** Generated notes (RawBeatmap shape) for every difficulty. */
  beatmaps: Record<Difficulty, RawNote[]>;
}

/** Difficulties charted by the pipeline, in generation order. */
const DIFFICULTIES: readonly Difficulty[] = ['easy', 'normal', 'hard'];

/**
 * Analyze mono PCM into a fitted tempo grid and beatmaps for every difficulty.
 *
 * @param pcm         Mono PCM samples.
 * @param sampleRate  Sample rate of `pcm` (Hz).
 * @param durationSec Track duration in seconds (carried through to the result).
 * @param onProgress  Optional callback `(stage, pct)` where `pct` is in [0,1];
 *                    each stage advances monotonically and ends at 1.
 * @throws If no steady tempo can be detected (the `estimateTempo` bpm<=0
 *         sentinel), with a user-facing message; the worker surfaces it as an
 *         `{type:'error'}` post.
 */
export function runPipeline(
  pcm: Float32Array,
  sampleRate: number,
  durationSec: number,
  onProgress?: (stage: PipelineStage, pct: number) => void,
): AnalysisResult {
  const onsetAnalysis = analyzeOnsets(pcm, sampleRate, (pct) => onProgress?.('onsets', pct));

  onProgress?.('tempo', 0);
  const framesPerSecond = sampleRate / STFT_HOP;
  const tempo = estimateTempo(
    onsetAnalysis.onsets,
    onsetAnalysis.envelope,
    framesPerSecond,
    onsetAnalysis.bandOnsets.low,
  );
  onProgress?.('tempo', 1);

  // The bpm<=0 sentinel alone is not enough: `autocorrBpm` seeds its best
  // score at -Infinity, so any candidate lag that fits the envelope wins and
  // it returns a tempo for literally anything — 30 seconds of digital silence
  // once analyzed "successfully" into bpm 60, confidence 0, and three empty
  // charts, which the upload flow then cached. The failure only surfaced much
  // later, as a thrown error at session start. Rhythmic content is the thing
  // actually required, so test for that too.
  if (tempo.bpm <= 0 || onsetAnalysis.onsets.length === 0) {
    throw new Error(
      'Could not detect a steady tempo in this track. Try a track with a clearer, consistent beat.',
    );
  }

  // The fitter maximizes fit over all onsets; anchor the phase to the kick so
  // the grid's "beat" is the beat a human taps (see refineGridPhaseByKick).
  const gridOffset = refineGridPhaseByKick(
    onsetAnalysis.bands.low,
    framesPerSecond,
    tempo.bpm,
    tempo.gridOffset,
  );

  // How this track divides its beat. Every detector votes — the full-band
  // picker starves in dense mixes, so the per-band pickers are what actually
  // carry the evidence for a groove. Onsets and phase come from the same
  // detector chain, so detector latency cancels and position 0 is the beat.
  onProgress?.('groove', 0);
  const allOnsetTimes = [
    ...onsetAnalysis.onsets.map((o) => o.t),
    ...onsetAnalysis.bandOnsets.low.map((o) => o.t),
    ...onsetAnalysis.bandOnsets.mid.map((o) => o.t),
    ...onsetAnalysis.bandOnsets.high.map((o) => o.t),
  ].sort((a, b) => a - b);
  const groove = measureGroove(allOnsetTimes, tempo.bpm, gridOffset);
  onProgress?.('groove', 1);

  const beatmaps = {} as Record<Difficulty, RawNote[]>;
  for (let i = 0; i < DIFFICULTIES.length; i++) {
    onProgress?.('generate', i / DIFFICULTIES.length);
    beatmaps[DIFFICULTIES[i]] = generateNotes(
      {
        onsets: onsetAnalysis.onsets,
        bandOnsets: onsetAnalysis.bandOnsets,
        energy: onsetAnalysis.energy,
        bpm: tempo.bpm,
        gridOffset,
        grid: groove.fractions,
        durationSec,
      },
      DIFFICULTIES[i],
    );
  }
  onProgress?.('generate', 1);

  // A track that yields no notes at ANY difficulty is not a chart, and must
  // never be cached as one. Previously an empty result was persisted happily
  // and the player met it as "This chart has no playable notes" at session
  // start, long after the upload reported success.
  if (DIFFICULTIES.every((d) => beatmaps[d].length === 0)) {
    throw new Error(
      'This track produced no playable notes. It may be too quiet, too short, or have no clear rhythm.',
    );
  }

  return {
    bpm: tempo.bpm,
    gridOffset,
    confidence: tempo.confidence,
    groove,
    durationSec,
    beatmaps,
  };
}
