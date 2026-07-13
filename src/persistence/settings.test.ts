// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from './settings';

const KEY = 'codebeat.settings.v1';

describe('settings', () => {
  beforeEach(() => localStorage.clear());

  it('returns defaults when nothing stored', () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('round-trips a patch', () => {
    const s = saveSettings({ userOffsetMs: -35 });
    expect(s.userOffsetMs).toBe(-35);
    expect(loadSettings().userOffsetMs).toBe(-35);
    expect(loadSettings().volume).toBe(DEFAULT_SETTINGS.volume);
  });

  it('survives corrupt JSON', () => {
    localStorage.setItem(KEY, '{not json');
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('rejects wrong-typed and non-finite fields individually', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ userOffsetMs: 'late', volume: 0.5, approachSec: Infinity }),
    );
    const s = loadSettings();
    expect(s.userOffsetMs).toBe(DEFAULT_SETTINGS.userOffsetMs);
    expect(s.volume).toBe(0.5);
    expect(s.approachSec).toBe(DEFAULT_SETTINGS.approachSec);
  });

  it('clamps volume and approachSec to their ranges', () => {
    localStorage.setItem(KEY, JSON.stringify({ volume: 7, approachSec: 0.1 }));
    const s = loadSettings();
    expect(s.volume).toBe(1);
    expect(s.approachSec).toBe(0.5);
  });

  it('clamps userOffsetMs to +-600ms against corrupt storage', () => {
    localStorage.setItem(KEY, JSON.stringify({ userOffsetMs: 1e6 }));
    expect(loadSettings().userOffsetMs).toBe(600);
    localStorage.setItem(KEY, JSON.stringify({ userOffsetMs: -1e6 }));
    expect(loadSettings().userOffsetMs).toBe(-600);
    localStorage.setItem(KEY, JSON.stringify({ userOffsetMs: 42 }));
    expect(loadSettings().userOffsetMs).toBe(42);
  });

  it('defaults theme to dark-plus and accepts only known theme ids', () => {
    expect(loadSettings().theme).toBe('dark-plus');
    expect(saveSettings({ theme: 'monokai' }).theme).toBe('monokai');
    expect(loadSettings().theme).toBe('monokai');
    localStorage.setItem(KEY, JSON.stringify({ theme: 'hotdog-stand' }));
    expect(loadSettings().theme).toBe('dark-plus');
    localStorage.setItem(KEY, JSON.stringify({ theme: 7 }));
    expect(loadSettings().theme).toBe('dark-plus');
  });

  it('fontCap: null means auto, numbers round + clamp to the fit range, junk becomes auto', () => {
    expect(loadSettings().fontCap).toBeNull();
    expect(saveSettings({ fontCap: 24 }).fontCap).toBe(24);
    expect(loadSettings().fontCap).toBe(24);
    expect(saveSettings({ fontCap: null }).fontCap).toBeNull();
    localStorage.setItem(KEY, JSON.stringify({ fontCap: 3 }));
    expect(loadSettings().fontCap).toBe(10);
    localStorage.setItem(KEY, JSON.stringify({ fontCap: 99.7 }));
    expect(loadSettings().fontCap).toBe(34);
    localStorage.setItem(KEY, JSON.stringify({ fontCap: 'big' }));
    expect(loadSettings().fontCap).toBeNull();
    localStorage.setItem(KEY, JSON.stringify({ fontCap: Infinity }));
    expect(loadSettings().fontCap).toBeNull();
  });

  it('pre-theme stored settings (v1 without new fields) migrate to defaults untouched', () => {
    localStorage.setItem(KEY, JSON.stringify({ userOffsetMs: 12, volume: 0.7, approachSec: 2 }));
    const s = loadSettings();
    expect(s).toEqual({
      userOffsetMs: 12,
      volume: 0.7,
      approachSec: 2,
      theme: 'dark-plus',
      fontCap: null,
      vibeEffects: true,
    });
  });
});
