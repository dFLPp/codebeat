import { describe, expect, it } from 'vitest';
import { fitBadge, fitScore, fits, matchTrack, rankMatches } from './match';

describe('fitBadge', () => {
  it('classifies the three contract outcomes', () => {
    expect(fitBadge(100, 100)).toEqual({ kind: 'perfect' });
    expect(fitBadge(100, 160)).toEqual({ kind: 'perfect' });
    expect(fitBadge(100, 161)).toEqual({ kind: 'fade' });
    expect(fitBadge(100, 99)).toEqual({ kind: 'tooShort' });
    expect(fitBadge(100, 1)).toEqual({ kind: 'tooShort' });
  });

  it('fits() is the playability gate: the chart must cover every key', () => {
    expect(fits(100, 100)).toBe(true);
    expect(fits(100, 500)).toBe(true);
    expect(fits(100, 99)).toBe(false);
    expect(fits(0, 100)).toBe(false);
  });
});

describe('fitScore', () => {
  it('is 1 across the whole perfect band, decays with fade, 0 when too short', () => {
    expect(fitScore(100, 100)).toBe(1);
    expect(fitScore(100, 160)).toBe(1);
    expect(fitScore(100, 320)).toBeCloseTo(0.5, 6); // long fade
    expect(fitScore(100, 99)).toBe(0); // too short: unplayable
    expect(fitScore(100, 25)).toBe(0);
  });

  it('degenerate inputs score 0', () => {
    expect(fitScore(0, 100)).toBe(0);
    expect(fitScore(100, 0)).toBe(0);
  });
});

describe('rankMatches / matchTrack', () => {
  const lib = [
    { id: 'c-short', notes: 40 },
    { id: 'a-perfect', notes: 120 },
    { id: 'b-long', notes: 500 },
  ];

  it('ranks perfect > fade, sinks too-short to 0, and is deterministic', () => {
    const ranked = rankMatches(100, lib);
    expect(ranked.map((r) => r.candidate.id)).toEqual(['a-perfect', 'b-long', 'c-short']);
    expect(ranked[2].score).toBe(0); // too short: never playable
    expect(matchTrack(100, lib)?.candidate.id).toBe('a-perfect');
    expect(matchTrack(100, lib)?.badge).toEqual({ kind: 'perfect' });
  });

  it('breaks score ties by id', () => {
    const tied = [
      { id: 'zeta', notes: 110 },
      { id: 'alpha', notes: 150 },
    ];
    expect(rankMatches(100, tied).map((r) => r.candidate.id)).toEqual(['alpha', 'zeta']);
  });

  it('returns null on an empty library', () => {
    expect(matchTrack(100, [])).toBeNull();
  });
});
