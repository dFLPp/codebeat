import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGameClock, type ClockSources } from './clock';

function fakeSources() {
  const state = {
    ctx: 0,
    perf: 0,
    output: undefined as { contextTime?: number; performanceTime?: number } | undefined,
  };
  const sources: ClockSources = {
    ctxTime: () => state.ctx,
    perfNow: () => state.perf,
    outputTimestamp: () => state.output,
  };
  return { state, sources };
}

describe('createGameClock', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('now() is ctx time minus song start plus user offset', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10;
    const clock = createGameClock(sources, 8, -20);
    expect(clock.now()).toBeCloseTo(10 - 8 - 0.02, 10);
    clock.dispose();
  });

  it('converts perf timestamps through the paired-read mapping', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10; // 10_000 ms
    state.perf = 5_000; // mapping: +5_000 ms
    const clock = createGameClock(sources, 8, 0);
    expect(clock.songTimeFromPerf(5_100)).toBeCloseTo(10.1 - 8, 10);
    clock.dispose();
  });

  it('prefers getOutputTimestamp and anchors now() to the SAME timeline', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10; // raw currentTime
    state.perf = 5_000;
    state.output = { contextTime: 9.9, performanceTime: 5_000 }; // output lags 100ms
    const clock = createGameClock(sources, 8, 0);
    // Judging uses the +4_900 output mapping...
    expect(clock.songTimeFromPerf(5_100)).toBeCloseTo(10.0 - 8, 10);
    // ...and expiry's now() must agree with it (no raw-currentTime divergence).
    expect(clock.now()).toBeCloseTo(9.9 - 8, 10);
    expect(clock.now()).toBeCloseTo(clock.songTimeFromPerf(state.perf), 10);
    clock.dispose();
  });

  it('does not pre-expire a late +100ms hit under a 30ms output-latency delta (audit regression)', () => {
    const { state, sources } = fakeSources();
    // Song origin at ctx 0; the audio-output timeline lags currentTime by 30ms.
    // A note sits at song-time 1.0s and the player presses 100ms late.
    state.perf = 1_130;
    state.ctx = 1.13; // raw currentTime => raw anchor would read +130ms
    state.output = { contextTime: 1.1, performanceTime: 1_130 }; // -30ms lag
    const clock = createGameClock(sources, 0, 0);
    const noteTime = 1.0;
    const OK_WINDOW = 0.12;
    // The press (event.timeStamp 1130) grades at +100ms — inside the OK window.
    expect(clock.songTimeFromPerf(1_130)).toBeCloseTo(1.1, 10);
    // Expiry now reads the same +100ms, NOT the raw-currentTime +130ms that used
    // to resolve the valid late press as a miss before it could be judged.
    expect(clock.now()).toBeCloseTo(1.1, 10);
    expect(clock.now() - noteTime).toBeLessThanOrEqual(OK_WINDOW); // not expired
    // The old raw-currentTime anchor WOULD have exceeded the window (the bug).
    expect(state.ctx - noteTime).toBeGreaterThan(OK_WINDOW);
    clock.dispose();
  });

  it('falls back to paired reads when outputTimestamp is partial', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10;
    state.perf = 5_000;
    state.output = { contextTime: 9.9 }; // missing performanceTime
    const clock = createGameClock(sources, 8, 0);
    expect(clock.songTimeFromPerf(5_100)).toBeCloseTo(10.1 - 8, 10);
    clock.dispose();
  });

  it('uses the stale mapping until resync, then the fresh one', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10;
    state.perf = 5_000;
    const clock = createGameClock(sources, 8, 0); // mapping +5_000
    // clocks drift: ctx runs 50ms ahead of the old mapping
    state.ctx = 20.05;
    state.perf = 15_000;
    expect(clock.songTimeFromPerf(15_000)).toBeCloseTo(20.0 - 8, 10); // stale
    clock.resync(); // mapping +5_050
    expect(clock.songTimeFromPerf(15_000)).toBeCloseTo(20.05 - 8, 10);
    clock.dispose();
  });

  it('auto-resyncs on the interval and stops after dispose', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10;
    state.perf = 5_000;
    const clock = createGameClock(sources, 8, 0, 5_000);
    state.ctx = 20.05;
    state.perf = 15_000;
    vi.advanceTimersByTime(5_000);
    expect(clock.songTimeFromPerf(15_000)).toBeCloseTo(20.05 - 8, 10);
    clock.dispose();
    state.ctx = 30.5;
    state.perf = 25_000;
    vi.advanceTimersByTime(60_000);
    expect(clock.songTimeFromPerf(25_000)).toBeCloseTo(30.05 - 8, 10); // mapping unchanged
  });

  it('applies user offset to converted input timestamps too', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10;
    state.perf = 5_000;
    const clock = createGameClock(sources, 8, 30);
    expect(clock.songTimeFromPerf(5_000)).toBeCloseTo(10 - 8 + 0.03, 10);
    clock.dispose();
  });

  it('treats an all-zero outputTimestamp as unusable and falls back to paired reads', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10; // paired-read mapping: +5_000 ms
    state.perf = 5_000;
    state.output = { contextTime: 0, performanceTime: 0 }; // pre-playback sentinel
    const clock = createGameClock(sources, 8, 0);
    expect(clock.songTimeFromPerf(5_100)).toBeCloseTo(10.1 - 8, 10);
    clock.dispose();
  });

  it('rejects a PARTIAL-garbage output pair (real contextTime, zero performanceTime)', () => {
    // The field bug: a long-lived tab (perf ≈ 1h) starts a session and the
    // browser hands back { contextTime: real, performanceTime: 0 }. The old
    // sentinel-only guard accepted it, mapping the clock ~1h into the future —
    // every note expired instantly and a full run "finished" in one second.
    const { state, sources } = fakeSources();
    state.ctx = 10;
    state.perf = 3_600_000; // tab open for an hour
    state.output = { contextTime: 10, performanceTime: 0 }; // garbage pair
    const clock = createGameClock(sources, 8, 0);
    // Paired-read mapping must win: song time is ~2s, not ~3600s.
    expect(clock.songTimeFromPerf(3_600_000)).toBeCloseTo(2, 6);
    expect(clock.now()).toBeCloseTo(2, 6);
    clock.dispose();
  });

  it('rejects a stale output pair (performanceTime a minute behind perf-now)', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10;
    state.perf = 200_000;
    // The pair describes audio from >1 minute ago — not the current session.
    state.output = { contextTime: 10, performanceTime: 100_000 };
    const clock = createGameClock(sources, 8, 0);
    expect(clock.songTimeFromPerf(200_000)).toBeCloseTo(2, 6);
    clock.dispose();
  });

  it('accepts a fresh output anchor even under large headless output skew', () => {
    const { state, sources } = fakeSources();
    state.ctx = 30; // virtual audio device: output timeline lags ctx by ~20s
    state.perf = 5_000;
    state.output = { contextTime: 10, performanceTime: 5_000 };
    const clock = createGameClock(sources, 8, 0);
    // The output anchor wins: judging rides the audio the player hears.
    expect(clock.songTimeFromPerf(5_000)).toBeCloseTo(10 - 8, 10);
    clock.dispose();
  });
});

describe('pin (pause/resume regression)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resuming a pause pins song time to the pause point despite a stale output stamp', () => {
    const { state, sources } = fakeSources();
    // Playing normally: output-anchored at song t=20 (start 0, no offset).
    state.ctx = 20;
    state.perf = 30_000;
    state.output = { contextTime: 20, performanceTime: 30_000 };
    const clock = createGameClock(sources, 0, 0);
    expect(clock.now()).toBeCloseTo(20, 10);

    // Suspend for 12s: ctx freezes, perf runs, the output stamp does NOT
    // update (browsers keep reporting the last rendered quantum). It is
    // still "fresh" (<60s) — the poison this regression guards against.
    state.perf = 42_000;
    // Un-pinned, the stale mapping would report t=32 — a 12s jump.
    expect(clock.now()).toBeCloseTo(32, 10);

    // Resume: the session pins to the pause point instead of resyncing.
    clock.pin(20);
    expect(clock.now()).toBeCloseTo(20, 10);
    expect(clock.songTimeFromPerf(42_500)).toBeCloseTo(20.5, 10);

    // A later resync re-reads the STALE stamp — it must be rejected.
    clock.resync();
    expect(clock.now()).toBeCloseTo(20, 10);

    // Audio renders again post-resume: a genuinely fresh stamp (ctx resumed
    // from its frozen value) refines the mapping without a jump.
    state.ctx = 21;
    state.perf = 43_000;
    state.output = { contextTime: 21, performanceTime: 43_000 };
    clock.resync();
    expect(clock.now()).toBeCloseTo(21, 10);
    clock.dispose();
  });

  it('pin respects the user offset (now() includes it, pin argument does too)', () => {
    const { state, sources } = fakeSources();
    state.ctx = 10;
    state.perf = 1_000;
    const clock = createGameClock(sources, 0, -40);
    // Session pins rawSongTime + userOffsetSec, i.e. what now() should read.
    clock.pin(5);
    expect(clock.now()).toBeCloseTo(5, 10);
    clock.dispose();
  });
});
