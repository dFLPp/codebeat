/** Fetches and decodes an audio file into an AudioBuffer. Throws with the URL in the message on any failure. */
export async function loadAudioBuffer(ctx: AudioContext, url: string): Promise<AudioBuffer> {
  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    return await ctx.decodeAudioData(arrayBuffer);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to load audio buffer from ${url}: ${reason}`);
  }
}

export interface Playback {
  /** AudioContext time at which audio sample 0 plays. now(=ctx.currentTime) − songStartCtxTime = song position. */
  readonly songStartCtxTime: number;
  readonly durationSec: number;
  /**
   * Parallel tap on the source for visualization (the spectrum ring). Not in
   * the audible path: fadeOut ramps the gain, the analyser keeps seeing the
   * raw signal — which is what a visualizer wants anyway.
   */
  readonly analyser: AnalyserNode;
  /** Idempotent; suppresses onEnded (quit ≠ finished). */
  stop(): void;
  /**
   * Ramp the gain to silence over `sec`, then stop. Suppresses onEnded (the
   * phase is over — the coverage contract ends phases on the last typed
   * character, and the fade trims music that outlasted the code). Idempotent
   * with stop().
   */
  fadeOut(sec: number): void;
  /** Natural end of the buffer only — not fired when stop() is called. */
  onEnded(fn: () => void): void;
}

export function startPlayback(
  ctx: AudioContext,
  buffer: AudioBuffer,
  opts?: { leadInSec?: number; volume?: number },
): Playback {
  const leadInSec = opts?.leadInSec ?? 1.0;
  const volume = opts?.volume ?? 1;

  const gain = ctx.createGain();
  gain.gain.value = volume;
  gain.connect(ctx.destination);

  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256; // 128 bins — plenty for a ~28-bar ring
  // Low smoothing: the ring's own envelope shapes decay — double-smoothing
  // here made it mushy instead of striking with the music.
  analyser.smoothingTimeConstant = 0.55;

  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(gain);
  source.connect(analyser);

  const startCtxTime = ctx.currentTime;
  const songStartCtxTime = startCtxTime + leadInSec;
  source.start(songStartCtxTime);

  let stopped = false;
  const endedSubscribers: Array<() => void> = [];

  source.onended = () => {
    if (stopped) return;
    for (const fn of endedSubscribers) fn();
  };

  return {
    songStartCtxTime,
    durationSec: buffer.duration,
    analyser,
    stop(): void {
      if (stopped) return;
      stopped = true;
      try {
        source.stop();
      } catch {
        // Stopping an already-stopped/never-started source throws — ignore, idempotent.
      }
      source.disconnect();
      gain.disconnect();
      analyser.disconnect();
    },
    fadeOut(sec: number): void {
      if (stopped) return;
      stopped = true; // suppress onEnded: the run already finished
      const now = ctx.currentTime;
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0.0001, now + Math.max(0.05, sec));
      try {
        source.stop(now + Math.max(0.05, sec) + 0.05);
      } catch {
        // Already stopped — nothing to fade.
      }
      source.onended = () => {
        source.disconnect();
        gain.disconnect();
        analyser.disconnect();
      };
    },
    onEnded(fn: () => void): void {
      endedSubscribers.push(fn);
    },
  };
}
