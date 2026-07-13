// @vitest-environment jsdom
import 'fake-indexeddb/auto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBundledBeatmap } from './tracks';
import { parseBeatmap } from './tracks/loader';
import { saveChartOverride } from '../persistence/db';
import { beatmapToRaw, bundledDefaultRaw, resolveBundledBeatmap } from './charts';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase('codebeat');
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Deleting codebeat was blocked'));
  });
}

beforeEach(async () => {
  await deleteDatabase();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('beatmapToRaw', () => {
  it('round-trips a bundled chart through parseBeatmap losslessly', () => {
    const original = getBundledBeatmap('werq', 'hard');
    const raw = beatmapToRaw(original);
    const reparsed = parseBeatmap({ trackId: 'werq', difficulty: 'hard', notes: raw });
    expect(reparsed.notes).toEqual(original.notes);
  });

  it('omits d for taps and accent for plain notes', () => {
    const raw = beatmapToRaw({
      trackId: 'x',
      difficulty: 'easy',
      notes: [
        { id: 0, kind: 'tap', time: 1, duration: 0, accent: false },
        { id: 1, kind: 'hold', time: 2, duration: 0.5, accent: true },
      ],
    });
    expect(raw).toEqual([{ t: 1 }, { t: 2, d: 0.5, accent: true }]);
    expect(raw[0]).not.toHaveProperty('d');
    expect(raw[0]).not.toHaveProperty('accent');
  });
});

describe('bundledDefaultRaw', () => {
  it('returns the shipped chart for an existing tier and null otherwise', () => {
    const raw = bundledDefaultRaw('werq', 'normal');
    expect(raw).not.toBeNull();
    expect(raw!.length).toBeGreaterThan(0);
    expect(bundledDefaultRaw('no-such-track', 'normal')).toBeNull();
  });
});

describe('resolveBundledBeatmap', () => {
  it('returns the shipped chart when no override exists', async () => {
    const resolved = await resolveBundledBeatmap('werq', 'hard');
    expect(resolved).toEqual(getBundledBeatmap('werq', 'hard'));
  });

  it('prefers the player override when one is saved', async () => {
    await saveChartOverride('werq', 'hard', [{ t: 0.5 }, { t: 1, accent: true }]);
    const resolved = await resolveBundledBeatmap('werq', 'hard');
    expect(resolved!.notes.map((n) => n.time)).toEqual([0.5, 1]);
    expect(resolved!.notes[1].accent).toBe(true);
  });

  it('an emptied override resolves to an empty chart, not the default', async () => {
    await saveChartOverride('werq', 'easy', []);
    const resolved = await resolveBundledBeatmap('werq', 'easy');
    expect(resolved!.notes).toEqual([]);
  });

  it('falls back to the shipped chart when the override is corrupt', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await saveChartOverride('werq', 'hard', [{ t: 2 }, { t: 1 }]); // unsorted
    const resolved = await resolveBundledBeatmap('werq', 'hard');
    expect(resolved).toEqual(getBundledBeatmap('werq', 'hard'));
    expect(warn).toHaveBeenCalled();
  });

  it('returns null when neither an override nor a shipped chart exists', async () => {
    await expect(resolveBundledBeatmap('no-such-track', 'hard')).resolves.toBeNull();
  });

  it('an override makes a chartless tier playable', async () => {
    await saveChartOverride('no-such-track', 'easy', [{ t: 1 }]);
    const resolved = await resolveBundledBeatmap('no-such-track', 'easy');
    expect(resolved!.notes).toHaveLength(1);
  });
});
