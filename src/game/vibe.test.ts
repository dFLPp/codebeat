import { describe, expect, it } from 'vitest';
import {
  INITIAL_VIBE,
  VIBE_TIER_COMBOS,
  stepVibe,
  targetEnergy,
  vibeTier,
  type VibeState,
} from './vibe';

/** Drive `stepVibe` for `count` steps of `dt` with a fixed input. */
function run(
  state: VibeState,
  input: { combo: number; judged: 'perfect' | 'other' | 'miss' | null },
  dt: number,
  count: number,
): VibeState {
  let s = state;
  for (let i = 0; i < count; i++) s = stepVibe(s, input, dt);
  return s;
}

describe('VIBE_TIER_COMBOS', () => {
  it('are the 8 / 16 / 32 tier thresholds', () => {
    expect(VIBE_TIER_COMBOS).toEqual([8, 16, 32]);
  });
});

describe('vibeTier', () => {
  it('reports 0 below the first threshold', () => {
    expect(vibeTier(0)).toBe(0);
    expect(vibeTier(7)).toBe(0);
  });

  it('lights each tier exactly at its threshold', () => {
    expect(vibeTier(8)).toBe(1);
    expect(vibeTier(16)).toBe(2);
    expect(vibeTier(32)).toBe(3);
  });

  it('holds a tier across its whole band', () => {
    expect(vibeTier(15)).toBe(1);
    expect(vibeTier(31)).toBe(2);
    expect(vibeTier(1000)).toBe(3);
  });

  it('treats negative / NaN / Infinity as no combo', () => {
    expect(vibeTier(-5)).toBe(0);
    expect(vibeTier(NaN)).toBe(0);
    expect(vibeTier(Infinity)).toBe(0); // non-finite reads as no combo
    expect(vibeTier(-Infinity)).toBe(0);
  });
});

describe('targetEnergy', () => {
  it('is 0 at no combo and non-finite / non-positive input', () => {
    expect(targetEnergy(0)).toBe(0);
    expect(targetEnergy(-3)).toBe(0);
    expect(targetEnergy(NaN)).toBe(0);
  });

  it('interpolates linearly within tier 0 (0 -> 8)', () => {
    expect(targetEnergy(4)).toBeCloseTo(0.5, 10);
    expect(targetEnergy(2)).toBeCloseTo(0.25, 10);
  });

  it('interpolates between tier 1 and tier 2 (8 -> 16)', () => {
    expect(targetEnergy(8)).toBeCloseTo(1, 10);
    expect(targetEnergy(12)).toBeCloseTo(1.5, 10);
    expect(targetEnergy(14)).toBeCloseTo(1.75, 10);
  });

  it('interpolates between tier 2 and tier 3 (16 -> 32)', () => {
    expect(targetEnergy(16)).toBeCloseTo(2, 10);
    expect(targetEnergy(24)).toBeCloseTo(2.5, 10);
  });

  it('caps at 3 for tier-3 and enormous combos', () => {
    expect(targetEnergy(32)).toBe(3);
    expect(targetEnergy(1_000_000)).toBe(3);
  });
});

describe('stepVibe — energy approach', () => {
  it('rises toward the target, at least 63% of the way after one attack tau', () => {
    // ATTACK_TAU is 0.25s; combo 8 targets energy 1 from a start of 0.
    const s = stepVibe(INITIAL_VIBE, { combo: 8, judged: 'other' }, 0.25);
    // 1 - exp(-1) = 0.632...
    expect(s.energy).toBeGreaterThanOrEqual(0.63);
    expect(s.energy).toBeCloseTo(1 - Math.exp(-1), 6);
  });

  it('is frame-rate independent: two 0.1s steps == one 0.2s step', () => {
    const input = { combo: 8, judged: 'other' as const };
    const twoSteps = run(INITIAL_VIBE, input, 0.1, 2);
    const oneStep = stepVibe(INITIAL_VIBE, input, 0.2);
    expect(twoSteps.energy).toBeCloseTo(oneStep.energy, 6);
    expect(Math.abs(twoSteps.energy - oneStep.energy)).toBeLessThan(1e-6);
  });

  it('converges to the fractional target over time', () => {
    const s = run(INITIAL_VIBE, { combo: 12, judged: 'other' }, 0.1, 500);
    expect(s.energy).toBeCloseTo(1.5, 6);
  });

  it('eases DOWN slowly (release, not snap) when the combo drops without a miss', () => {
    const high: VibeState = { energy: 2.5, flare: 0 };
    // Combo now 0 -> target 0, but no miss: should use the slow release tau.
    const relaxed = stepVibe(high, { combo: 0, judged: 'other' }, 0.6);
    // RELEASE_TAU 0.8s: after 0.6s ~exp(-0.75)=0.472 of the value remains.
    expect(relaxed.energy).toBeCloseTo(2.5 * Math.exp(-0.6 / 0.8), 6);
    // ...which is much slower than the miss reset would be.
    const missed = stepVibe(high, { combo: 0, judged: 'miss' }, 0.6);
    expect(relaxed.energy).toBeGreaterThan(missed.energy);
  });

  it('clamps energy at 3 for huge combos', () => {
    const s = run(INITIAL_VIBE, { combo: 10_000, judged: 'other' }, 0.5, 200);
    expect(s.energy).toBeLessThanOrEqual(3);
    expect(s.energy).toBeCloseTo(3, 6);
  });
});

describe('stepVibe — miss reset', () => {
  it('collapses to under 5% of its value within ~0.75s', () => {
    const high: VibeState = { energy: 3, flare: 0.4 };
    // 0.75s >> 3 * MISS_TAU (0.18s): exp(-0.75/0.18) ≈ 0.015 < 5%.
    const s = stepVibe(high, { combo: 0, judged: 'miss' }, 0.75);
    expect(s.energy).toBeLessThan(3 * 0.05);
  });

  it('dominates even if the combo is somehow nonzero the same frame', () => {
    const high: VibeState = { energy: 3, flare: 0 };
    const s = stepVibe(high, { combo: 32, judged: 'miss' }, 0.25);
    // Falls despite a tier-3 combo: exp(-dt/MISS_TAU) of 3.
    expect(s.energy).toBeCloseTo(3 * Math.exp(-0.25 / 0.18), 6);
    expect(s.energy).toBeLessThan(3);
  });

  it('miss reset is frame-rate independent too', () => {
    const high: VibeState = { energy: 3, flare: 0 };
    const two = run(high, { combo: 0, judged: 'miss' }, 0.1, 2);
    const one = stepVibe(high, { combo: 0, judged: 'miss' }, 0.2);
    expect(two.energy).toBeCloseTo(one.energy, 6);
  });
});

describe('stepVibe — flare', () => {
  it('spikes to 1 on a perfect', () => {
    const s = stepVibe(INITIAL_VIBE, { combo: 8, judged: 'perfect' }, 0.016);
    expect(s.flare).toBe(1);
  });

  it('decays to ~exp(-1) after one flare tau, and toward 0 after several', () => {
    const spiked: VibeState = { energy: 1, flare: 1 };
    // FLARE_TAU 0.18s.
    const oneTau = stepVibe(spiked, { combo: 8, judged: 'other' }, 0.18);
    expect(oneTau.flare).toBeCloseTo(Math.exp(-1), 6);
    const later = run(spiked, { combo: 8, judged: 'other' }, 0.18, 10);
    expect(later.flare).toBeLessThan(0.001);
  });

  it('clamps flare to [0, 1]', () => {
    const overshoot: VibeState = { energy: 1, flare: 5 };
    const s = stepVibe(overshoot, { combo: 8, judged: 'other' }, 0.01);
    expect(s.flare).toBeLessThanOrEqual(1);
    expect(s.flare).toBeGreaterThanOrEqual(0);
  });

  it('flare and energy are independent — a perfect flashes at any tier', () => {
    const s = stepVibe({ energy: 3, flare: 0 }, { combo: 40, judged: 'perfect' }, 0.016);
    expect(s.flare).toBe(1);
    expect(s.energy).toBeCloseTo(3, 6);
  });
});

describe('stepVibe — dt guard rails', () => {
  it('freezes continuous decay on dt <= 0 but still spikes a perfect flare', () => {
    const state: VibeState = { energy: 1.5, flare: 0.3 };
    const zero = stepVibe(state, { combo: 12, judged: 'other' }, 0);
    expect(zero.energy).toBeCloseTo(1.5, 10);
    expect(zero.flare).toBeCloseTo(0.3, 10);
    const perfectFrozen = stepVibe(state, { combo: 12, judged: 'perfect' }, 0);
    expect(perfectFrozen.flare).toBe(1);
    expect(perfectFrozen.energy).toBeCloseTo(1.5, 10);
  });

  it('freezes on negative and non-finite dt alike', () => {
    const state: VibeState = { energy: 2, flare: 0.5 };
    for (const bad of [-1, NaN, Infinity, -Infinity]) {
      const s = stepVibe(state, { combo: 20, judged: 'other' }, bad);
      expect(s.energy).toBeCloseTo(2, 10);
      expect(s.flare).toBeCloseTo(0.5, 10);
    }
  });

  it('still advances a miss by a minimal epsilon step on a frozen frame', () => {
    const state: VibeState = { energy: 2, flare: 0 };
    const s = stepVibe(state, { combo: 0, judged: 'miss' }, 0);
    // Moves down, but only barely (EPSILON_DT step).
    expect(s.energy).toBeLessThan(2);
    expect(s.energy).toBeGreaterThan(1.98);
  });

  it('is a pure function — does not mutate the input state', () => {
    const state: VibeState = { energy: 1, flare: 0.2 };
    const snapshot = { ...state };
    stepVibe(state, { combo: 32, judged: 'perfect' }, 0.1);
    expect(state).toEqual(snapshot);
  });
});

