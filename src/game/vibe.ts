/**
 * The "vibe combo" state model — a DMC-style screen-edge glow that BUILDS as
 * the player strings hits together and SNAPS OFF on a miss.
 *
 * Two decoupled quantities, both consumed by the UI once per animation frame:
 *
 *   - `energy` — a continuous level in [0, 3] tracking the combo TIER, but
 *     expressed as a smooth number the visuals can grow through. Combo 12
 *     (tier 1, halfway to tier 2's threshold of 16) targets 1.5: tier 1 fully
 *     lit and warming toward tier 2. Energy chases its target with a slow
 *     attack when rising and an even slower release when falling, so a combo
 *     that merely stops climbing eases down instead of snapping.
 *
 *   - `flare` — a short-lived impulse in [0, 1] that a PERFECT judgment spikes
 *     to 1 and that decays fast. The UI renders it as a brief extra flash on
 *     top of the steady glow. It is independent of tier: every perfect flashes,
 *     regardless of how high the combo already is.
 *
 * The model is pure and frame-rate independent: callers pass the elapsed
 * seconds (`dtSec`) and every decay/approach uses the exact exponential
 * `next = target + (current - target) * exp(-dt/tau)`, so two half-steps land
 * on the same value as one full step. No DOM, no React, no wall clock — the
 * combo integer and judgment events come from elsewhere; we only shape them
 * into something the visuals can read.
 */

/** Combo thresholds that light tiers 1 / 2 / 3. */
export const VIBE_TIER_COMBOS = [8, 16, 32] as const;

/**
 * Time constants (seconds) for the exponential approaches. A tau is the time
 * to close ~63% of the remaining gap; ~3·tau closes ~95%.
 */
/** Energy rising toward a higher tier: SNAPPY — the vibe answers the hands. */
const ATTACK_TAU = 0.25;
/** Energy easing down after the combo stops climbing (no miss). */
const RELEASE_TAU = 0.8;
/** Energy collapsing to 0 on a miss: fast enough to read as a hard reset. */
const MISS_TAU = 0.18;
/** The perfect-hit flare fading back to 0: a quick flash. */
const FLARE_TAU = 0.18;

/**
 * On a non-positive / non-finite `dtSec` we freeze the continuous decays, but
 * a miss impulse must still visibly begin the collapse — so the miss branch
 * advances by this minimal step instead of stalling. Small enough that a real
 * frame dwarfs it, large enough to move.
 */
const EPSILON_DT = 1e-3;

export interface VibeState {
  /** Continuous tier level in [0, 3]; fractional = progress toward next tier. */
  energy: number;
  /** Perfect-hit flash in [0, 1], spiked to 1 and decaying fast. */
  flare: number;
}

export const INITIAL_VIBE: VibeState = { energy: 0, flare: 0 };

const clamp01 = (x: number): number =>
  Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0;

const clampEnergy = (x: number): number =>
  Number.isFinite(x) ? Math.max(0, Math.min(3, x)) : 0;

/**
 * The tier a combo has lit: 0 below 8, 1 at 8–15, 2 at 16–31, 3 at 32+.
 * Negative or NaN combos read as no combo → 0.
 */
export function vibeTier(combo: number): 0 | 1 | 2 | 3 {
  if (!Number.isFinite(combo) || combo < VIBE_TIER_COMBOS[0]) return 0;
  if (combo < VIBE_TIER_COMBOS[1]) return 1;
  if (combo < VIBE_TIER_COMBOS[2]) return 2;
  return 3;
}

/**
 * Where energy WANTS to be for a given combo: the tier plus fractional progress
 * toward the next threshold, capped at 3. Combo 12 → 1.5 (tier 1, halfway from
 * 8 to 16). Combo 4 → 0.5 (halfway from 0 to the tier-1 threshold). Combo 24 →
 * 2.5. Anything at or past 32 → 3. Non-positive / non-finite → 0.
 */
export function targetEnergy(combo: number): number {
  if (!Number.isFinite(combo) || combo <= 0) return 0;
  const [t1, t2, t3] = VIBE_TIER_COMBOS;
  // Tier 0 grows from 0; each higher tier from its own lit threshold up to the
  // next. Explicit bands so the fractional target reads directly off the code.
  if (combo < t1) return combo / t1; // 0 -> tier 1
  if (combo < t2) return 1 + (combo - t1) / (t2 - t1); // tier 1 -> tier 2
  if (combo < t3) return 2 + (combo - t2) / (t3 - t2); // tier 2 -> tier 3
  return 3; // tier 3 is the ceiling
}

/**
 * Advance the vibe by `dtSec` seconds. Pure — returns a fresh state.
 *
 *   - `judged === 'miss'`  → energy hard-resets toward 0 with MISS_TAU. This
 *     dominates: even if `combo` were somehow nonzero this same frame, energy
 *     falls, because the miss branch ignores the target entirely.
 *   - otherwise            → energy approaches `targetEnergy(combo)`, using
 *     ATTACK_TAU while rising and RELEASE_TAU while falling.
 *   - `judged === 'perfect'` → flare snaps to 1 (the flash); any other frame
 *     lets flare decay with FLARE_TAU.
 *
 * Guard rail: a non-positive or non-finite `dtSec` freezes the continuous
 * decays (dt treated as 0, so energy/flare hold), but impulses still land — a
 * perfect still sets flare = 1, and a miss still advances its collapse by
 * EPSILON_DT so it cannot stall. Energy is always clamped to [0, 3], flare to
 * [0, 1].
 */
export function stepVibe(
  state: VibeState,
  input: { combo: number; judged: 'perfect' | 'other' | 'miss' | null },
  dtSec: number,
): VibeState {
  const { combo, judged } = input;
  const validDt = Number.isFinite(dtSec) && dtSec > 0;
  const dt = validDt ? dtSec : 0;

  // Flare: a perfect flashes to full; everything else decays toward 0.
  const flare =
    judged === 'perfect' ? 1 : clamp01(state.flare * Math.exp(-dt / FLARE_TAU));

  let energy: number;
  if (judged === 'miss') {
    // Collapse toward 0. On a frozen frame, still take a minimal step so the
    // reset visibly begins rather than stalling at the pre-miss level.
    const resetDt = validDt ? dtSec : EPSILON_DT;
    energy = 0 + (state.energy - 0) * Math.exp(-resetDt / MISS_TAU);
  } else {
    const target = targetEnergy(combo);
    const tau = target >= state.energy ? ATTACK_TAU : RELEASE_TAU;
    energy = target + (state.energy - target) * Math.exp(-dt / tau);
  }

  return { energy: clampEnergy(energy), flare };
}

/**
 * The tier implied by a raw energy level — a plain floor clamped to [0, 3].
 *
 * Deliberately NO hysteresis. A hysteresis margin (unlighting a tier only once
 * energy drops some fixed amount below its threshold) belongs to the render
 * layer, which owns its own tier transitions and cross-fades; baking it in here
 * would double up that logic and make the pure model's output depend on which
 * direction energy last moved. We keep this a stateless function of energy.
 */
