import { describe, expect, it } from 'vitest';
import { accuracy, applyGrade, createScoreState, letterGrade } from './scoring';

describe('applyGrade', () => {
  it('scores with combo multiplier applied before increment', () => {
    const s = createScoreState();
    applyGrade(s, 'perfect'); // 300 * 1.00
    applyGrade(s, 'perfect'); // 300 * 1.01
    applyGrade(s, 'perfect'); // 300 * 1.02
    expect(s.score).toBe(300 + 303 + 306);
    expect(s.combo).toBe(3);
    expect(s.maxCombo).toBe(3);
  });

  it('caps the multiplier at combo 100', () => {
    const s = createScoreState();
    s.combo = 250;
    applyGrade(s, 'ok'); // 100 * 2.0
    expect(s.score).toBe(200);
  });

  it('miss resets combo, keeps maxCombo, adds no score', () => {
    const s = createScoreState();
    applyGrade(s, 'great');
    applyGrade(s, 'great');
    applyGrade(s, 'miss');
    expect(s.combo).toBe(0);
    expect(s.maxCombo).toBe(2);
    expect(s.score).toBe(200 + 202);
    expect(s.counts.miss).toBe(1);
  });
});

describe('accuracy', () => {
  it('weights perfect 1, great 2/3, ok 1/3, miss 0', () => {
    const s = createScoreState();
    applyGrade(s, 'perfect');
    applyGrade(s, 'perfect');
    applyGrade(s, 'great');
    applyGrade(s, 'ok');
    applyGrade(s, 'miss');
    expect(accuracy(s)).toBeCloseTo((2 + 2 / 3 + 1 / 3) / 5, 10);
  });

  it('is 1 with no judgments', () => {
    expect(accuracy(createScoreState())).toBe(1);
  });
});

describe('letterGrade', () => {
  it('maps accuracy to letters at documented boundaries', () => {
    expect(letterGrade(1)).toBe('S');
    expect(letterGrade(0.95)).toBe('S');
    expect(letterGrade(0.949)).toBe('A');
    expect(letterGrade(0.9)).toBe('A');
    expect(letterGrade(0.899)).toBe('B');
    expect(letterGrade(0.8)).toBe('B');
    expect(letterGrade(0.799)).toBe('C');
    expect(letterGrade(0.7)).toBe('C');
    expect(letterGrade(0.699)).toBe('D');
    expect(letterGrade(0)).toBe('D');
  });
});
