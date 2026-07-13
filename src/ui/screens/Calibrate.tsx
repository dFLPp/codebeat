import { useEffect, useRef, useState } from 'react';
import { startMetronome, type Metronome } from '../../audio/metronome';
import { createGameClock, realClockSources, type GameClock } from '../../core/clock';
import { createInput } from '../../core/input';
import {
  CALIBRATION_BPM,
  CALIBRATION_TAPS,
  computeCalibration,
  type CalibrationResult,
  type CalibrationSample,
} from '../../game/calibration';
import { saveSettings } from '../../persistence/settings';

export interface CalibrateProps {
  onBack(): void;
}

function formatOffset(offsetMs: number): string {
  if (offsetMs < 0) return `−${Math.abs(offsetMs)}ms`;
  if (offsetMs > 0) return `+${offsetMs}ms`;
  return '0ms';
}

export function Calibrate({ onBack }: CalibrateProps) {
  const pulseRef = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [tapCount, setTapCount] = useState(0);
  const [ready, setReady] = useState(false);
  const [result, setResult] = useState<CalibrationResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let tornDown = false;
    let acceptingTaps = false;
    let ctx: AudioContext | null = null;
    let metronome: Metronome | null = null;
    let clock: GameClock | null = null;
    let detachInput: (() => void) | null = null;
    let unsubscribeInput: (() => void) | null = null;
    let animationFrameId: number | null = null;
    const samples: CalibrationSample[] = [];

    function teardown(): void {
      if (tornDown) return;
      tornDown = true;
      acceptingTaps = false;

      if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
      }
      unsubscribeInput?.();
      detachInput?.();
      clock?.dispose();
      metronome?.stop();

      if (ctx && ctx.state !== 'closed') {
        void ctx.close().catch(() => {
          // Context shutdown is best-effort during navigation/StrictMode cleanup.
        });
      }
    }

    function drawPulse(): void {
      if (tornDown || !ctx || !metronome) return;

      const circle = pulseRef.current;
      if (circle) {
        const beatDurationSec = 60 / CALIBRATION_BPM;
        const sinceFirstBeat = ctx.currentTime - metronome.beatTime(0);
        const phase = sinceFirstBeat >= 0
          ? (sinceFirstBeat % beatDurationSec) / beatDurationSec
          : 1;
        const strength = sinceFirstBeat >= 0 ? Math.exp(-phase * 7) : 0;

        circle.style.setProperty('--calibration-beat-scale', String(1 + strength * 0.16));
        circle.style.setProperty('--calibration-beat-opacity', String(0.65 + strength * 0.35));
        circle.style.setProperty('--calibration-beat-glow', `${12 + strength * 32}px`);
      }

      animationFrameId = requestAnimationFrame(drawPulse);
    }

    async function setup(): Promise<void> {
      try {
        ctx = new AudioContext();
        await ctx.resume();
        if (disposed) return;

        metronome = startMetronome(ctx, { bpm: CALIBRATION_BPM });
        clock = createGameClock(realClockSources(ctx), 0, 0);

        const input = createInput();
        unsubscribeInput = input.subscribe((event) => {
          if (!acceptingTaps || !event.isDown || !clock || !metronome) return;

          const tapSongTime = clock.songTimeFromPerf(event.tPerfMs);
          const beatDurationSec = 60 / CALIBRATION_BPM;
          const nearestBeatIndex = Math.max(
            0,
            Math.round((tapSongTime - metronome.beatTime(0)) / beatDurationSec),
          );

          samples.push({
            tapSongTime,
            beatTime: metronome.beatTime(nearestBeatIndex),
          });
          setTapCount(samples.length);

          if (samples.length === CALIBRATION_TAPS) {
            acceptingTaps = false;
            try {
              setResult(computeCalibration(samples));
            } catch {
              setError(
                'We could not find enough consistent taps. Listen for the click and try again.',
              );
            } finally {
              teardown();
            }
          }
        });
        detachInput = input.attach();
        acceptingTaps = true;
        setReady(true);
        animationFrameId = requestAnimationFrame(drawPulse);
      } catch (setupError) {
        if (disposed) return;
        const reason = setupError instanceof Error ? setupError.message : String(setupError);
        setError(`We could not start calibration audio: ${reason}`);
        teardown();
      }
    }

    void setup();

    return () => {
      disposed = true;
      teardown();
    };
  }, [attempt]);

  function retry(): void {
    setTapCount(0);
    setReady(false);
    setResult(null);
    setError(null);
    setAttempt((value) => value + 1);
  }

  function save(): void {
    if (!result) return;
    saveSettings({ userOffsetMs: result.userOffsetMs });
    onBack();
  }

  if (result) {
    return (
      <div className="calibrate">
        <h1 className="calibrate-title">Calibration complete</h1>
        <p className="calibrate-result-label">Your offset:</p>
        <div className="calibrate-result-value">{formatOffset(result.userOffsetMs)}</div>
        <p className="calibrate-copy">Save this offset to keep your hits aligned with the music.</p>
        <div className="calibrate-actions">
          <button className="calibrate-primary" onClick={save}>Save</button>
          <button onClick={retry}>Retry</button>
          <button onClick={onBack}>Back</button>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="calibrate">
        <h1 className="calibrate-title">Calibration</h1>
        <p className="calibrate-error">{error}</p>
        <div className="calibrate-actions">
          <button className="calibrate-primary" onClick={retry}>Retry</button>
          <button onClick={onBack}>Back</button>
        </div>
      </div>
    );
  }

  return (
    <div className="calibrate">
      <h1 className="calibrate-title">Calibration</h1>
      <p className="calibrate-copy">Press any game key in time with the metronome.</p>
      <div ref={pulseRef} className="calibrate-beat-circle" aria-hidden="true" />
      <div className="calibrate-counter" aria-live="polite">
        {tapCount} / {CALIBRATION_TAPS}
      </div>
      <p className="calibrate-status">
        {ready ? 'Keep a steady rhythm.' : 'Starting metronome…'}
      </p>
      <button onClick={onBack}>Back</button>
    </div>
  );
}
