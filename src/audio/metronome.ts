export interface Metronome {
  readonly ctx: AudioContext;
  /** AudioContext time of beat k (k = 0, 1, 2, ...). */
  beatTime(k: number): number;
  /** Idempotent. Does not close the caller-owned AudioContext. */
  stop(): void;
}

interface ScheduledClick {
  oscillator: OscillatorNode;
  gain: GainNode;
}

const DEFAULT_BPM = 120;
const DEFAULT_VOLUME = 0.2;
const LEAD_IN_SEC = 0.3;
const LOOKAHEAD_SEC = 1.5;
const SCHEDULE_INTERVAL_MS = 250;
const CLICK_FREQUENCY_HZ = 880;
const CLICK_DURATION_SEC = 0.03;
const CLICK_ATTACK_SEC = 0.002;

/**
 * Starts a batch-scheduled click track. The returned beat times stay anchored to
 * one AudioContext timestamp, so callers can use them as calibration targets.
 */
export function startMetronome(
  ctx: AudioContext,
  opts?: { bpm?: number; volume?: number },
): Metronome {
  const bpm = opts?.bpm ?? DEFAULT_BPM;
  const volume = opts?.volume ?? DEFAULT_VOLUME;

  if (!Number.isFinite(bpm) || bpm <= 0) {
    throw new RangeError('Metronome BPM must be a positive finite number');
  }
  if (!Number.isFinite(volume) || volume < 0) {
    throw new RangeError('Metronome volume must be a non-negative finite number');
  }

  const beatDurationSec = 60 / bpm;
  const startCtxTime = ctx.currentTime + LEAD_IN_SEC;
  const pending = new Set<ScheduledClick>();
  let lastScheduledK = -1;
  let stopped = false;

  const beatTime = (k: number): number => startCtxTime + k * beatDurationSec;

  function scheduleClick(atCtxTime: number): void {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    const click: ScheduledClick = { oscillator, gain };

    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(CLICK_FREQUENCY_HZ, atCtxTime);
    gain.gain.setValueAtTime(0, atCtxTime);
    gain.gain.linearRampToValueAtTime(volume, atCtxTime + CLICK_ATTACK_SEC);
    gain.gain.exponentialRampToValueAtTime(0.0001, atCtxTime + CLICK_DURATION_SEC);

    oscillator.connect(gain);
    gain.connect(ctx.destination);

    oscillator.onended = () => {
      pending.delete(click);
      oscillator.disconnect();
      gain.disconnect();
    };

    pending.add(click);
    oscillator.start(atCtxTime);
    oscillator.stop(atCtxTime + CLICK_DURATION_SEC);
  }

  function scheduleBatch(): void {
    if (stopped) return;

    const now = ctx.currentTime;
    const horizon = now + LOOKAHEAD_SEC;
    let nextK = lastScheduledK + 1;

    // A throttled tab can miss an entire lookahead window. Skip stale beats so
    // AudioContext does not play a burst of overdue clicks on resume.
    while (beatTime(nextK) < now) {
      lastScheduledK = nextK;
      nextK += 1;
    }

    while (beatTime(nextK) <= horizon) {
      scheduleClick(beatTime(nextK));
      lastScheduledK = nextK;
      nextK += 1;
    }
  }

  scheduleBatch();
  const intervalId = setInterval(scheduleBatch, SCHEDULE_INTERVAL_MS);

  return {
    ctx,
    beatTime,
    stop(): void {
      if (stopped) return;
      stopped = true;
      clearInterval(intervalId);

      for (const { oscillator, gain } of pending) {
        oscillator.onended = null;
        try {
          oscillator.stop();
        } catch {
          // The click may already have ended between the snapshot and stop().
        }
        oscillator.disconnect();
        gain.disconnect();
      }
      pending.clear();
    },
  };
}
