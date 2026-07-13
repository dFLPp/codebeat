/** Injected time sources — production passes the real AudioContext/performance. */
export interface ClockSources {
  /** audioCtx.currentTime, seconds. */
  ctxTime(): number;
  /** performance.now(), ms. */
  perfNow(): number;
  /** audioCtx.getOutputTimestamp() when available. May return undefined or partial. */
  outputTimestamp?: () => { contextTime?: number; performanceTime?: number } | undefined;
}

export interface GameClock {
  /** Current song time in seconds, including the user offset. */
  now(): number;
  /** Convert a performance.now()-timeline timestamp (ms, e.g. event.timeStamp) to song seconds. */
  songTimeFromPerf(tPerfMs: number): number;
  /** Re-measure the perf↔ctx clock mapping (drift is real). Also runs automatically. */
  resync(): void;
  /**
   * Force the mapping so `now()` equals `songTimeSec` at this instant, and
   * reject output timestamps captured before this moment. THE pause/resume
   * re-anchor: after ctx.suspend()/resume(), getOutputTimestamp() can keep
   * returning the pre-suspend pair (still "fresh" within the age bound) while
   * performance.now() ran through the whole pause — sampling it would jump
   * song time forward by the pause duration and insta-miss every note in
   * between. The pause point is ground truth; pin to it instead of sampling.
   */
  pin(songTimeSec: number): void;
  dispose(): void;
}

export function createGameClock(
  sources: ClockSources,
  songStartCtxTime: number,
  userOffsetMs: number,
  resyncIntervalMs = 5000,
): GameClock {
  const userOffsetSec = userOffsetMs / 1000;
  let perfToCtxMs = 0;
  // True once the mapping is locked to a real getOutputTimestamp() reading (the
  // audio-output timeline that judging cares about). Until then we ride the
  // paired currentTime/performance.now() reads and upgrade to the output anchor
  // the instant it becomes available — during the lead-in, before any note is
  // judged — so the perf->song mapping never step-jumps mid-gameplay.
  let outputAnchored = false;

  /**
   * An output timestamp must describe audio heard RECENTLY: its
   * performanceTime may trail perf-now by at most this much. Observed garbage
   * in the wild (Windows, right after AudioContext creation): a PARTIAL pair
   * such as { contextTime: real, performanceTime: 0 } that passes a
   * sentinel-only check and poisons the mapping by the tab's whole age —
   * every note then expires instantly and a full run "finishes" in one
   * wall-clock second. Freshness (not ctx-vs-perf skew) is the right test:
   * headless/virtual audio devices legitimately skew the output timeline by
   * many seconds, but their timestamps are still fresh.
   */
  const MAX_OUTPUT_TIMESTAMP_AGE_MS = 60_000;

  // Output timestamps older than this perf moment describe pre-pause audio
  // and must never re-enter the mapping (set by pin()).
  let minOutputPerfMs = -Infinity;

  /** Output-timeline perf->ctx mapping in ms, or null when unavailable/bogus. */
  function outputMapping(): number | null {
    const out = sources.outputTimestamp?.();
    if (
      out &&
      Number.isFinite(out.contextTime) &&
      Number.isFinite(out.performanceTime) &&
      // Browsers return {0, 0} pre-playback; partial zeros are equally bogus.
      out.contextTime! > 0 &&
      out.performanceTime! > 0 &&
      out.performanceTime! >= minOutputPerfMs &&
      Math.abs(out.performanceTime! - sources.perfNow()) <= MAX_OUTPUT_TIMESTAMP_AGE_MS
    ) {
      return out.contextTime! * 1000 - out.performanceTime!;
    }
    return null;
  }

  function resync(): void {
    const mapped = outputMapping();
    if (mapped !== null) {
      perfToCtxMs = mapped;
      outputAnchored = true;
    } else if (!outputAnchored) {
      // No real output anchor yet: track the paired-read mapping so the
      // pre-anchor timeline stays live. Once anchored, a momentary output
      // dropout keeps the last good mapping instead of lurching back.
      perfToCtxMs = sources.ctxTime() * 1000 - sources.perfNow();
    }
  }

  /** Adopt the output anchor the moment it first appears (runs until locked). */
  function ensureOutputAnchor(): void {
    if (outputAnchored) return;
    const mapped = outputMapping();
    if (mapped !== null) {
      perfToCtxMs = mapped;
      outputAnchored = true;
    }
  }

  function mapPerfToSong(tPerfMs: number): number {
    return (tPerfMs + perfToCtxMs) / 1000 - songStartCtxTime + userOffsetSec;
  }

  resync();

  const intervalId = setInterval(() => {
    try {
      resync();
    } catch {
      // Keep the previous mapping on failure — a bad read shouldn't kill the loop.
    }
  }, resyncIntervalMs);

  return {
    now(): number {
      ensureOutputAnchor();
      // Note expiry rides the SAME perf->song mapping as input judging, so the
      // hit window stays symmetric in the judged timeline: a late press is never
      // pre-expired by the output-latency gap between currentTime and the audio
      // actually leaving the device.
      return mapPerfToSong(sources.perfNow());
    },
    songTimeFromPerf(tPerfMs: number): number {
      ensureOutputAnchor();
      return mapPerfToSong(tPerfMs);
    },
    resync,
    pin(songTimeSec: number): void {
      const perfNow = sources.perfNow();
      // Invert mapPerfToSong at this instant.
      perfToCtxMs = (songTimeSec - userOffsetSec + songStartCtxTime) * 1000 - perfNow;
      minOutputPerfMs = perfNow;
      // The pin IS an anchor: a later output dropout must keep it, and only
      // genuinely post-pin output stamps may refine it.
      outputAnchored = true;
    },
    dispose(): void {
      clearInterval(intervalId);
    },
  };
}

/** Convenience: real sources from an AudioContext. */
export function realClockSources(ctx: AudioContext): ClockSources {
  return {
    ctxTime: () => ctx.currentTime,
    perfNow: () => performance.now(),
    outputTimestamp: () => ctx.getOutputTimestamp?.(),
  };
}
