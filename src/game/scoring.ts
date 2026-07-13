import type { Grade } from '../core/types';

export interface ScoreState {
  score: number;
  combo: number;
  maxCombo: number;
  counts: { perfect: number; great: number; ok: number; miss: number };
}

export const BASE_POINTS: Record<Grade, number> = {
  perfect: 300,
  great: 200,
  ok: 100,
  miss: 0,
};

export function createScoreState(): ScoreState {
  return {
    score: 0,
    combo: 0,
    maxCombo: 0,
    counts: { perfect: 0, great: 0, ok: 0, miss: 0 },
  };
}

/** Apply one judgment. Mutates (hot path). */
export function applyGrade(s: ScoreState, grade: Grade): void {
  s.counts[grade]++;
  if (grade === 'miss') {
    s.combo = 0;
    return;
  }
  s.score += Math.round(BASE_POINTS[grade] * (1 + Math.min(s.combo, 100) / 100));
  s.combo++;
  if (s.combo > s.maxCombo) s.maxCombo = s.combo;
}

/** Weighted accuracy in [0, 1]. 0 judgments → 1 (nothing to fail yet). */
export function accuracy(s: ScoreState): number {
  const total = s.counts.perfect + s.counts.great + s.counts.ok + s.counts.miss;
  if (total === 0) return 1;
  return (s.counts.perfect + (s.counts.great * 2) / 3 + s.counts.ok / 3) / total;
}

export function letterGrade(acc: number): 'S' | 'A' | 'B' | 'C' | 'D' {
  if (acc >= 0.95) return 'S';
  if (acc >= 0.9) return 'A';
  if (acc >= 0.8) return 'B';
  if (acc >= 0.7) return 'C';
  return 'D';
}
