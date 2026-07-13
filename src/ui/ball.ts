/**
 * Pure flight math for the timing ball — the "press NOW" cue. The ball rides
 * the beatmap timeline: one hop per note pair, striking each target char's
 * top-center exactly at its note time.
 *
 * Contract (matches the visual-sync literature the design is built on):
 * - Horizontal velocity is constant across the hop, so remaining distance
 *   along the drawn path reads as remaining time (the Taiko readout).
 * - The FINAL `DIVE_SEC` of every hop is a standardized accelerating descent
 *   from the same height, so every strike carries an identical kinematic
 *   signature regardless of how long the hop was — that invariant impact
 *   profile is what the player's motor system locks onto.
 * - Geometry is fixed (capped apex) so line spacing never has to grow: time
 *   is encoded in traversal speed, never in arc height.
 */

/** Standardized landing window, seconds. */
export const DIVE_SEC = 0.35;
/** Rise off the origin char, seconds (compressed on short hops). */
export const LAUNCH_SEC = 0.12;
/**
 * Height (fraction of apex) the cruise glide hands over to the dive. The
 * cruise descends gradually from the apex to this height so long hops read
 * as a continuous approach — without it the ball hovers flat for seconds and
 * then plunges "out of nowhere" (playtest feedback). The dive still starts
 * from this same height for every hop, preserving the invariant landing.
 */
export const DIVE_START_FRACTION = 0.6;

export interface HopGeometry {
  /** Origin anchor: struck char's top-center, canvas px. */
  fromX: number;
  fromY: number;
  /** Target anchor: next char's top-center, canvas px. */
  toX: number;
  toY: number;
  /** Flight lift above the from→to base line, px (fixed, layout-derived). */
  apex: number;
}

export interface HopTiming {
  /** Hop departure: origin note's time (+ hold duration for holds). */
  startTime: number;
  /** Strike moment: target note's time. */
  endTime: number;
}

export type BallPhase = 'launch' | 'cruise' | 'dive' | 'landed';

export interface BallState {
  x: number;
  y: number;
  phase: BallPhase;
  /** 0..1 within the dive window; 0 before it, 1 once landed. */
  diveProgress: number;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Lift above the base line at normalized hop time. Piecewise:
 * decelerating rise → gliding cruise (apex → DIVE_START_FRACTION·apex, the
 * continuous "getting closer" cue) → accelerating dive (1 - u²) from the same
 * height on every hop, hitting the target with maximum speed.
 */
function liftAt(tRel: number, duration: number, apex: number): number {
  const launch = Math.min(LAUNCH_SEC, 0.25 * duration);
  const dive = Math.min(DIVE_SEC, duration - launch);
  const diveStart = duration - dive;
  const diveTop = apex * DIVE_START_FRACTION;

  if (tRel <= 0) return 0;
  if (tRel < launch) {
    const u = tRel / launch;
    return apex * (1 - (1 - u) * (1 - u));
  }
  if (tRel < diveStart) {
    const u = (tRel - launch) / Math.max(1e-9, diveStart - launch);
    return apex - (apex - diveTop) * u;
  }
  if (tRel < duration) {
    const u = (tRel - diveStart) / dive;
    return diveTop * (1 - u * u);
  }
  return 0;
}

export function ballState(geo: HopGeometry, timing: HopTiming, tNow: number): BallState {
  const duration = timing.endTime - timing.startTime;

  if (!(duration > 0) || tNow >= timing.endTime) {
    return { x: geo.toX, y: geo.toY, phase: 'landed', diveProgress: 1 };
  }
  if (tNow <= timing.startTime) {
    return { x: geo.fromX, y: geo.fromY, phase: 'launch', diveProgress: 0 };
  }

  const tRel = tNow - timing.startTime;
  const progress = tRel / duration;
  const baseX = geo.fromX + (geo.toX - geo.fromX) * progress;
  const baseY = geo.fromY + (geo.toY - geo.fromY) * progress;
  const y = baseY - liftAt(tRel, duration, geo.apex);

  const launch = Math.min(LAUNCH_SEC, 0.25 * duration);
  const dive = Math.min(DIVE_SEC, duration - launch);
  const diveStart = duration - dive;

  let phase: BallPhase;
  let diveProgress = 0;
  if (tRel < launch) {
    phase = 'launch';
  } else if (tRel < diveStart) {
    phase = 'cruise';
  } else {
    phase = 'dive';
    diveProgress = clamp01((tRel - diveStart) / dive);
  }

  return { x: baseX, y, phase, diveProgress };
}

/**
 * Remaining fraction (1 → 0) of a hold at tNow. The drain is the release cue:
 * when it reaches 0, lift the key.
 */
export function holdRemaining(
  note: { time: number; duration: number },
  tNow: number,
): number {
  if (!(note.duration > 0)) return 0;
  return clamp01((note.time + note.duration - tNow) / note.duration);
}

/**
 * Sample the hop's flight curve between two times (inclusive), for drawing
 * the faint trajectory preview. Times outside the hop clamp to its ends.
 */
export function samplePath(
  geo: HopGeometry,
  timing: HopTiming,
  fromT: number,
  toT: number,
  samples: number,
): Array<{ x: number; y: number }> {
  const points: Array<{ x: number; y: number }> = [];
  const steps = Math.max(1, samples - 1);
  for (let i = 0; i < samples; i++) {
    const t = fromT + ((toT - fromT) * i) / steps;
    const s = ballState(geo, timing, t);
    points.push({ x: s.x, y: s.y });
  }
  return points;
}
