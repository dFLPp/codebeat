import { describe, expect, it } from 'vitest';
import {
  ballState,
  DIVE_SEC,
  DIVE_START_FRACTION,
  holdRemaining,
  samplePath,
  type HopGeometry,
  type HopTiming,
} from './ball';

const GEO: HopGeometry = { fromX: 100, fromY: 200, toX: 300, toY: 200, apex: 14 };
const HOP: HopTiming = { startTime: 10, endTime: 12 };

describe('ballState', () => {
  it('starts on the origin anchor and lands exactly on the target at the strike time', () => {
    expect(ballState(GEO, HOP, 10)).toMatchObject({ x: 100, y: 200 });
    const landed = ballState(GEO, HOP, 12);
    expect(landed).toMatchObject({ x: 300, y: 200, phase: 'landed', diveProgress: 1 });
    // Clamps outside the hop.
    expect(ballState(GEO, HOP, 9)).toMatchObject({ x: 100, y: 200 });
    expect(ballState(GEO, HOP, 13)).toMatchObject({ x: 300, y: 200 });
  });

  it('moves horizontally at constant velocity (distance reads as time)', () => {
    const xs = [10.5, 11, 11.5].map((t) => ballState(GEO, HOP, t).x);
    expect(xs[0]).toBeCloseTo(150);
    expect(xs[1]).toBeCloseTo(200);
    expect(xs[2]).toBeCloseTo(250);
  });

  it('flies above the base line mid-hop and never below it', () => {
    for (let t = 10.05; t < 12; t += 0.05) {
      const s = ballState(GEO, HOP, t);
      expect(s.y).toBeLessThanOrEqual(200);
    }
    // Mid-cruise the ball glides between the apex and the dive-start height.
    const midLift = 200 - ballState(GEO, HOP, 11).y;
    expect(midLift).toBeLessThanOrEqual(GEO.apex);
    expect(midLift).toBeGreaterThanOrEqual(GEO.apex * DIVE_START_FRACTION);
  });

  it('the cruise glide descends monotonically toward the dive (no flat hover)', () => {
    const long: HopTiming = { startTime: 0, endTime: 4 };
    let prev = Infinity;
    for (let t = 0.2; t < 4 - DIVE_SEC; t += 0.2) {
      const lift = 200 - ballState(GEO, long, t).y;
      expect(lift).toBeLessThan(prev);
      prev = lift;
    }
    // Handover: the glide ends exactly where the dive begins.
    const handover = 200 - ballState(GEO, long, 4 - DIVE_SEC).y;
    expect(handover).toBeCloseTo(GEO.apex * DIVE_START_FRACTION, 5);
  });

  it('the dive accelerates into the strike (successive drops grow)', () => {
    const t0 = HOP.endTime - DIVE_SEC;
    const heights: number[] = [];
    for (let i = 0; i <= 6; i++) {
      heights.push(200 - ballState(GEO, HOP, t0 + (DIVE_SEC * i) / 6).y);
    }
    const drops: number[] = [];
    for (let i = 1; i < heights.length; i++) drops.push(heights[i - 1] - heights[i]);
    for (let i = 1; i < drops.length; i++) {
      expect(drops[i]).toBeGreaterThan(drops[i - 1]);
    }
    expect(heights.at(-1)).toBeCloseTo(0);
  });

  it('standardized landing: the height profile over time-to-impact is hop-length invariant', () => {
    const short: HopTiming = { startTime: 0, endTime: 0.8 };
    const long: HopTiming = { startTime: 0, endTime: 5 };
    for (const lead of [0.25, 0.15, 0.05]) {
      const hShort = GEO.toY - ballState(GEO, short, short.endTime - lead).y;
      const hLong = GEO.toY - ballState(GEO, long, long.endTime - lead).y;
      expect(hShort).toBeCloseTo(hLong, 6);
    }
  });

  it('short burst hops still land exactly on time with a compressed profile', () => {
    const burst: HopTiming = { startTime: 0, endTime: 0.17 };
    const mid = ballState(GEO, burst, 0.1);
    expect(mid.y).toBeLessThanOrEqual(200);
    expect(Number.isFinite(mid.y)).toBe(true);
    expect(ballState(GEO, burst, 0.17)).toMatchObject({ x: 300, y: 200, phase: 'landed' });
  });

  it('reports phases in order: launch → cruise → dive', () => {
    expect(ballState(GEO, HOP, 10.05).phase).toBe('launch');
    expect(ballState(GEO, HOP, 11).phase).toBe('cruise');
    const dive = ballState(GEO, HOP, 11.9);
    expect(dive.phase).toBe('dive');
    expect(dive.diveProgress).toBeGreaterThan(0);
    expect(dive.diveProgress).toBeLessThanOrEqual(1);
  });

  it('degenerate hop (zero/negative duration) snaps to the target, landed', () => {
    expect(ballState(GEO, { startTime: 5, endTime: 5 }, 5)).toMatchObject({
      x: 300,
      phase: 'landed',
    });
  });
});

describe('holdRemaining', () => {
  it('drains 1 → 0 across the hold and clamps outside', () => {
    const hold = { time: 2, duration: 1 };
    expect(holdRemaining(hold, 1.5)).toBe(1);
    expect(holdRemaining(hold, 2)).toBe(1);
    expect(holdRemaining(hold, 2.5)).toBeCloseTo(0.5);
    expect(holdRemaining(hold, 3)).toBe(0);
    expect(holdRemaining(hold, 4)).toBe(0);
    expect(holdRemaining({ time: 2, duration: 0 }, 2)).toBe(0);
  });
});

describe('samplePath', () => {
  it('samples the same curve ballState flies, endpoints included', () => {
    const points = samplePath(GEO, HOP, 10, 12, 9);
    expect(points).toHaveLength(9);
    expect(points[0]).toMatchObject({ x: 100, y: 200 });
    expect(points.at(-1)).toMatchObject({ x: 300, y: 200 });
    const mid = ballState(GEO, HOP, 11);
    expect(points[4].x).toBeCloseTo(mid.x);
    expect(points[4].y).toBeCloseTo(mid.y);
  });
});
