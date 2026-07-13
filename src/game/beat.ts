/**
 * Pure beat-grid math for the on-screen beat circle (the in-game metronome
 * guide). Pulses with the CURRENT track's grid regardless of the player's
 * input — it is the "feel the grid" reference, not feedback.
 */

export interface BeatPulse {
  /** 0..1 position within the current beat (0 = on the beat). */
  phase: number;
  /** Whole beats elapsed since the grid origin (may be negative pre-origin). */
  beatIndex: number;
  /** True on the first beat of each 4-beat bar. */
  isDownbeat: boolean;
  /** Seconds per beat of the current grid — visuals pace themselves to it. */
  beatSec: number;
}

function modulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

export function computeBeatPulse(tSong: number, bpm: number, gridOffset: number): BeatPulse {
  const beatLen = 60 / bpm;
  const beatsSinceGrid = (tSong - gridOffset) / beatLen;
  return {
    phase: modulo(tSong - gridOffset, beatLen) / beatLen,
    beatIndex: Math.floor(beatsSinceGrid),
    isDownbeat: modulo(Math.floor(beatsSinceGrid), 4) === 0,
    beatSec: beatLen,
  };
}
