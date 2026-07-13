import { describe, expect, it } from 'vitest';
import { parseBeatmap } from './loader';
import rawEdmDetectionMode from './edm-detection-mode.normal.json';
import rawEdmDetectionModeEasy from './edm-detection-mode.easy.json';
import rawEdmDetectionModeHard from './edm-detection-mode.hard.json';

const DURATION_SEC = 105.04;

function validRaw() {
  return {
    trackId: 'edm-detection-mode',
    difficulty: 'normal',
    notes: [
      { t: 0.5 },
      { t: 1.0, accent: true },
      { t: 2.0, d: 0.25 },
    ],
  };
}

describe('parseBeatmap: valid input', () => {
  it('parses a well-formed beatmap, assigning ids and defaults', () => {
    const bm = parseBeatmap(validRaw());
    expect(bm.trackId).toBe('edm-detection-mode');
    expect(bm.difficulty).toBe('normal');
    expect(bm.notes).toHaveLength(3);

    expect(bm.notes[0]).toEqual({
      id: 0,
      kind: 'tap',
      time: 0.5,
      duration: 0,
      accent: false,
    });
    expect(bm.notes[1]).toEqual({
      id: 1,
      kind: 'tap',
      time: 1.0,
      duration: 0,
      accent: true,
    });
    expect(bm.notes[2]).toEqual({
      id: 2,
      kind: 'hold',
      time: 2.0,
      duration: 0.25,
      accent: false,
    });
  });

  it('treats a non-boolean-true accent value as false', () => {
    const raw = validRaw();
    // @ts-expect-error deliberately malformed accent to test coercion
    raw.notes[0].accent = 'true';
    const bm = parseBeatmap(raw);
    expect(bm.notes[0].accent).toBe(false);
  });

  it('accepts an empty notes array', () => {
    const bm = parseBeatmap({ trackId: 't', difficulty: 'easy', notes: [] });
    expect(bm.notes).toEqual([]);
  });
});

describe('parseBeatmap: validation rules', () => {
  it('throws when raw is not an object', () => {
    expect(() => parseBeatmap('nope')).toThrow(Error);
    expect(() => parseBeatmap(null)).toThrow(Error);
    expect(() => parseBeatmap(42)).toThrow(Error);
    expect(() => parseBeatmap([])).toThrow(Error);
  });

  it('throws when trackId is missing', () => {
    const raw = validRaw() as Record<string, unknown>;
    delete raw.trackId;
    expect(() => parseBeatmap(raw)).toThrow(Error);
  });

  it('throws when trackId is not a string', () => {
    const raw = { ...validRaw(), trackId: 123 };
    expect(() => parseBeatmap(raw)).toThrow(Error);
  });

  it('throws when difficulty is not one of easy/normal/hard', () => {
    const raw = { ...validRaw(), difficulty: 'expert' };
    expect(() => parseBeatmap(raw)).toThrow(Error);
  });

  it('throws when notes is not an array', () => {
    const raw = { ...validRaw(), notes: 'not-an-array' };
    expect(() => parseBeatmap(raw)).toThrow(Error);
  });

  it('throws when a note has a non-finite t', () => {
    const raw = validRaw();
    raw.notes[1] = { t: Infinity };
    expect(() => parseBeatmap(raw)).toThrow(Error);

    const rawNaN = validRaw();
    rawNaN.notes[1] = { t: NaN };
    expect(() => parseBeatmap(rawNaN)).toThrow(Error);
  });

  it('throws when a note has negative t', () => {
    const raw = validRaw();
    raw.notes[1] = { t: -0.5 };
    expect(() => parseBeatmap(raw)).toThrow(Error);
  });

  it('throws when a note has non-finite or negative d', () => {
    const raw = validRaw();
    raw.notes[2] = { t: 2.0, d: Infinity };
    expect(() => parseBeatmap(raw)).toThrow(Error);

    const rawNeg = validRaw();
    rawNeg.notes[2] = { t: 2.0, d: -0.1 };
    expect(() => parseBeatmap(rawNeg)).toThrow(Error);
  });

  it('throws when notes are not sorted ascending by t', () => {
    const raw = validRaw();
    raw.notes = [{ t: 2.0 }, { t: 1.0 }];
    expect(() => parseBeatmap(raw)).toThrow(Error);
  });
});

describe('parseBeatmap: bundled edm-detection-mode.normal.json', () => {
  it('parses the real bundled beatmap with expected shape', () => {
    const bm = parseBeatmap(rawEdmDetectionMode);
    expect(bm.trackId).toBe('edm-detection-mode');
    expect(bm.difficulty).toBe('normal');
    expect(bm.notes.length).toBeGreaterThanOrEqual(60);

    for (const note of bm.notes) {
      expect(note.kind).toBe('tap');
      expect(note.duration).toBe(0);
      expect(note.time).toBeGreaterThanOrEqual(0);
      expect(note.time).toBeLessThanOrEqual(DURATION_SEC);
    }

    for (let i = 1; i < bm.notes.length; i++) {
      expect(bm.notes[i].time).toBeGreaterThanOrEqual(bm.notes[i - 1].time);
    }

    bm.notes.forEach((note, i) => expect(note.id).toBe(i));
  });
});

describe('parseBeatmap: hold overlap validation', () => {
  it("parses a valid hold chart with kind 'hold'", () => {
    const bm = parseBeatmap({
      trackId: 'hold-chart',
      difficulty: 'hard',
      notes: [
        { t: 1, d: 0.5 },
        { t: 2 },
      ],
    });

    expect(bm.notes[0].kind).toBe('hold');
    expect(bm.notes[0].duration).toBe(0.5);
  });

  it('throws an indexed error when the next note overlaps a hold window', () => {
    const raw = {
      trackId: 'overlapping-hold-chart',
      difficulty: 'hard',
      notes: [
        { t: 1, d: 0.5 },
        { t: 1.7 },
      ],
    };

    expect(() => parseBeatmap(raw)).toThrow('hold overlap at index 0');
  });
});

describe('parseBeatmap: bundled easy/normal/hard density caps', () => {
  /**
   * Max number of note onsets contained in any sliding window of `windowSec`
   * seconds. `times` must be sorted ascending (parseBeatmap guarantees this).
   * Two-pointer scan: for each right edge, drop left-edge notes that have
   * fallen outside the window, then record the widest surviving span.
   */
  function maxNotesInWindow(times: readonly number[], windowSec: number): number {
    let left = 0;
    let maxCount = 0;
    for (let right = 0; right < times.length; right++) {
      while (times[right] - times[left] >= windowSec) left++;
      maxCount = Math.max(maxCount, right - left + 1);
    }
    return maxCount;
  }

  // Caps mirror the pulse grammar's DENSITY_CAP (src/analysis/generate.ts):
  // easy = every 2nd beat (2 per sliding second at 128 BPM); normal = the
  // full beat pulse (3); hard adds bar-end 8th fills at rising transitions
  // (up to 5 inside a fill window).
  const cases = [
    { difficulty: 'easy', raw: rawEdmDetectionModeEasy, densityCap: 2.5, maxPerSecond: 2 },
    { difficulty: 'normal', raw: rawEdmDetectionMode, densityCap: 3.5, maxPerSecond: 3 },
    { difficulty: 'hard', raw: rawEdmDetectionModeHard, densityCap: 5.5, maxPerSecond: 5 },
  ] as const;

  for (const { difficulty, raw, densityCap, maxPerSecond } of cases) {
    it(`parses the bundled ${difficulty} chart and stays within its ${densityCap} notes/s density cap`, () => {
      const bm = parseBeatmap(raw);
      expect(bm.trackId).toBe('edm-detection-mode');
      expect(bm.difficulty).toBe(difficulty);
      expect(bm.notes.length).toBeGreaterThan(0);

      const times = bm.notes.map((note) => note.time);
      expect(maxNotesInWindow(times, 1)).toBeLessThanOrEqual(maxPerSecond);
    });
  }
});
