import { useEffect, useRef, useState } from 'react';
import {
  createSession,
  type HudState,
  type SessionHandle,
  type SessionFinish,
} from '../../game/session';
import type { EndlessTrack } from '../../data/snippets/learn';
import {
  createSpectrumRing,
  foldBins,
  INITIAL_AGC,
  normalizeBars,
  SPECTRUM_BARS,
  stepEnvelope,
  type AgcState,
  type SpectrumRing,
} from '../spectrum';
import { INITIAL_VIBE, stepVibe, vibeTier, type VibeState } from '../../game/vibe';
import { createSparkField, type SparkField } from '../sparks';
import { loadSettings } from '../../persistence/settings';
import type { Beatmap, Difficulty, Snippet, TrackMeta } from '../../core/types';

/** Resume countdown cadence — 3·700ms ≈ two breaths, not a coffee break. */
const RESUME_COUNT_STEP_MS = 700;

/**
 * Entry ceremony length. Charts start ≥1.5s into the song and playback adds
 * a 1s lead-in on top of the async boot, so the card always lifts before the
 * first note's approach — it announces, never occludes.
 */
const INTRO_MS = 2_200;

/** Finish ceremony: the CLEAR stamp holds before Results takes over. */
const CLEAR_STAMP_MS = 1_600;

/** Endless (Learn) config: providers feeding the snippet-chaining session. */
export interface EndlessSelection {
  /** Next snippet in the stream, or null when the corpus is exhausted. */
  snippetProvider(): Snippet | null;
  /**
   * Next track in the cycle (bundled or cached upload), or null when there is
   * none. Audio is durable (static URL or Blob); the game screen mints/revokes
   * object URLs for Blob-backed tracks per mount.
   */
  trackProvider(): EndlessTrack | null;
}

/** One completed flow phase, for the aggregated results list. */
export interface PhaseResult {
  title: string;
  letter: SessionFinish['result']['letter'];
  accuracy: number;
  score: number;
  quit: boolean;
}

export interface GameSelection {
  difficulty: Difficulty;
  trackMeta: Omit<TrackMeta, 'audioUrl'>;
  beatmap: Beatmap;
  audio: { kind: 'url'; url: string } | { kind: 'blob'; blob: Blob };
  /**
   * The snippet to type. REQUIRED: every selection is matcher-made under the
   * coverage contract (notes ≥ cells) — a fallback here could silently pair
   * a chart with a problem it cannot cover.
   */
  snippet: Pick<Snippet, 'id' | 'title' | 'code' | 'lang'>;
  /** Present for endless (Learn) runs; absent for a single-track run. */
  endless?: EndlessSelection;
  /**
   * FLOW mode (Learn): when this phase completes, `next()` yields the next
   * (problem, matched music) selection — played seamlessly behind a grade
   * stamp — or null when the queue is done.
   */
  flow?: { next(): GameSelection | null };
}

export interface GameProps {
  selection: GameSelection;
  /** `phases` is present for flow runs: one entry per played phase. */
  onFinish(finish: SessionFinish, phases?: PhaseResult[]): void;
  /** Leave the game screen after a start() failure. */
  onBack(): void;
}

const INITIAL_HUD: HudState = {
  score: 0,
  combo: 0,
  accuracy: 1,
  progress: 0,
  lastJudgment: null,
};

const GRADE_LABELS = {
  perfect: 'PERFECT',
  great: 'GREAT',
  ok: 'OK',
  miss: 'MISS',
  early: 'TOO EARLY',
} as const;

export function Game({ selection, onFinish, onBack }: GameProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const beatCircleRef = useRef<HTMLDivElement>(null);
  const spectrumCanvasRef = useRef<HTMLCanvasElement>(null);
  const vibeLayerRef = useRef<HTMLDivElement>(null);
  const sparkCanvasRef = useRef<HTMLCanvasElement>(null);
  const sessionRef = useRef<SessionHandle | null>(null);
  const [hud, setHud] = useState<HudState>(INITIAL_HUD);
  // Driver-readable mirror: the rAF loop below must see the LATEST hud
  // without re-subscribing per render.
  const hudRef = useRef<HudState>(hud);
  hudRef.current = hud;
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // FLOW: phase chaining happens inside this screen — the active selection
  // advances past the prop after each completed phase.
  const [activeSelection, setActiveSelection] = useState(selection);
  const phasesRef = useRef<PhaseResult[]>([]);
  const [stamp, setStamp] = useState<{ phase: number; result: PhaseResult } | null>(null);
  // Resume countdown: 3-2-1 over the frozen game before play actually
  // restarts, so the player's hands find the rhythm again. The session stays
  // paused until it hits zero; Esc mid-count cancels back to plain pause.
  const [countdown, setCountdown] = useState<number | null>(null);
  const countdownTimer = useRef<number | null>(null);

  // Settings snapshot for this run (a fresh Game mounts per run, so edits
  // in Settings apply from the next run on).
  const [vibeEnabled] = useState(() => loadSettings().vibeEffects);

  // Entry ceremony: the run opens on a "music vs problem" card (once per
  // mount — flow's later phases are announced by their grade stamps).
  const [intro, setIntro] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setIntro(false), INTRO_MS);
    return () => window.clearTimeout(timer);
  }, []);

  function cancelCountdown(): void {
    if (countdownTimer.current !== null) {
      window.clearInterval(countdownTimer.current);
      countdownTimer.current = null;
    }
    setCountdown(null);
  }

  function beginResumeCountdown(): void {
    if (countdownTimer.current !== null) return;
    let remaining = 3;
    setCountdown(remaining);
    countdownTimer.current = window.setInterval(() => {
      remaining -= 1;
      if (remaining > 0) {
        setCountdown(remaining);
        return;
      }
      cancelCountdown();
      sessionRef.current?.resume();
    }, RESUME_COUNT_STEP_MS);
  }

  function togglePause(): void {
    const session = sessionRef.current;
    if (!session) return;
    if (countdownTimer.current !== null) {
      cancelCountdown(); // counting down: cancel, stay paused
      return;
    }
    if (session.paused) beginResumeCountdown();
    else session.pause();
  }

  // Latest-callback ref so the effect can run exactly once per mount without
  // re-wiring the session when the parent re-renders.
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const selection = activeSelection;

    // StrictMode double-mount safety: `cancelled` gates every callback from
    // this mount's session, and cleanup disposes it without recording a quit
    // (safe mid-start: the session aborts wiring without firing onFinish).
    let cancelled = false;
    let audioUrl: string;
    try {
      audioUrl =
        selection.audio.kind === 'blob'
          ? URL.createObjectURL(selection.audio.blob)
          : selection.audio.url;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    // Object URLs minted this mount for Blob-backed audio (the first track and
    // any cached-upload track pulled from the endless cycle). Owned per mount so
    // the StrictMode phantom mount never revokes a URL the real mount still uses.
    const mintedUrls: string[] = [];
    let objectUrlRevoked = false;
    const revokeObjectUrls = (): void => {
      if (objectUrlRevoked) return;
      objectUrlRevoked = true;
      if (selection.audio.kind === 'blob') URL.revokeObjectURL(audioUrl);
      for (const url of mintedUrls) URL.revokeObjectURL(url);
    };

    // Endless: resolve each durable track entry to a { meta, beatmap } with a
    // live audioUrl, minting one object URL per distinct Blob (cached once) and
    // reusing the first track's URL so its Blob is never fetched/decoded twice.
    const endless = selection.endless;
    const blobUrls = new Map<Blob, string>();
    if (endless && selection.audio.kind === 'blob') {
      blobUrls.set(selection.audio.blob, audioUrl); // revoked via revokeObjectUrls
    }
    const resolveTrack = endless
      ? (): { meta: TrackMeta; beatmap: Beatmap } | null => {
          const entry = endless.trackProvider();
          if (entry === null) return null;
          let url: string;
          if (entry.audio.kind === 'url') {
            url = entry.audio.url;
          } else {
            const existing = blobUrls.get(entry.audio.blob);
            if (existing !== undefined) {
              url = existing;
            } else {
              url = URL.createObjectURL(entry.audio.blob);
              blobUrls.set(entry.audio.blob, url);
              mintedUrls.push(url);
            }
          }
          return { meta: { ...entry.meta, audioUrl: url }, beatmap: entry.beatmap };
        }
      : undefined;

    let session: SessionHandle;
    try {
      session = createSession({
        container,
        trackMeta: { ...selection.trackMeta, audioUrl },
        difficulty: selection.difficulty,
        beatmap: selection.beatmap,
        snippetId: selection.snippet.id,
        snippetTitle: selection.snippet.title,
        snippetCode: selection.snippet.code,
        snippetLang: selection.snippet.lang,
        mode: endless ? 'endless' : 'single',
        snippetProvider: endless?.snippetProvider,
        trackProvider: resolveTrack,
        onHud: (h) => {
          if (!cancelled) setHud(h);
        },
        onFinish: (finish) => {
          if (cancelled) return;
          const flow = selection.flow;
          const phase: PhaseResult = {
            title: selection.snippet.title,
            letter: finish.result.letter,
            accuracy: finish.result.accuracy,
            score: finish.result.score.score,
            quit: finish.result.quit,
          };
          // Finish ceremony: a completed run earns its CLEAR stamp before
          // Results takes over — quitting skips straight out. `phase: 0`
          // marks a run-final stamp (rendered without a phase number).
          const finishWithStamp = (phases?: PhaseResult[]): void => {
            if (finish.result.quit) {
              onFinishRef.current(finish, phases);
              return;
            }
            setStamp({ phase: 0, result: phase });
            window.setTimeout(() => {
              if (!cancelled) onFinishRef.current(finish, phases);
            }, CLEAR_STAMP_MS);
          };
          if (!flow) {
            finishWithStamp();
            return;
          }
          phasesRef.current = [...phasesRef.current, phase];
          const next = finish.result.quit ? null : flow.next();
          if (next === null) {
            finishWithStamp(phasesRef.current);
            return;
          }
          // Grade stamp covers the phase swap; the next session boots behind it.
          setStamp({ phase: phasesRef.current.length, result: phase });
          window.setTimeout(() => {
            if (cancelled) return;
            setStamp(null);
            setActiveSelection(next);
          }, 1800);
        },
        onDispose: revokeObjectUrls,
      });
    } catch (err) {
      revokeObjectUrls();
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    sessionRef.current = session;

    session.start().catch((err: unknown) => {
      if (cancelled) return;
      setError(err instanceof Error ? err.message : String(err));
    });

    return () => {
      cancelled = true;
      sessionRef.current = null;
      // dispose() tears down an abandoned StrictMode mount without recording
      // it as a player-initiated quit run.
      session.dispose();
    };
  }, [activeSelection]);

  // Beat circle + spectrum ring driver: per-frame CSS vars and canvas paint
  // (no React re-render). Also mirrors the session's async paused flag into
  // state. Pausing stops feeding the ring, freezing it with the game.
  useEffect(() => {
    let raf = 0;
    let shownPaused = false;
    let ring: SpectrumRing | null = null;
    let freq: Uint8Array<ArrayBuffer> | null = null;
    let bars: number[] | null = null;
    let agc: AgcState = INITIAL_AGC;
    // Vibe combo: the TIER answers the combo instantly (snappy on/off);
    // energy only smooths the visual amounts. Judgments edge-trigger off
    // lastJudgment.seq. Sparks step only at tier 3 (plus a drain tail).
    let vibe: VibeState = INITIAL_VIBE;
    let lastJudgedSeq = 0;
    let sparks: SparkField | null = null;
    let sparkCount = 0;
    let lastBeatSec = 0;
    let lastFrameMs = performance.now();
    const tick = (): void => {
      const session = sessionRef.current;
      const circle = beatCircleRef.current;
      const nowMs = performance.now();
      const dtSec = Math.min(0.1, (nowMs - lastFrameMs) / 1000);
      lastFrameMs = nowMs;
      if (session && circle) {
        const pulse = session.beat();
        let strength = 0;
        if (pulse) {
          strength = Math.pow(Math.max(0, 1 - pulse.phase), 1.6);
          const boost = pulse.isDownbeat ? 1.5 : 1;
          circle.style.setProperty('--beat-scale', String(1 + strength * 0.14 * boost));
          circle.style.setProperty('--beat-opacity', String(0.6 + strength * 0.4));
          circle.style.setProperty('--beat-glow', `${8 + strength * 26 * boost}px`);
          // Every timed visual paces itself to the TRACK: streak orbits and
          // glide durations read this instead of hardcoded seconds.
          if (pulse.beatSec !== lastBeatSec) {
            lastBeatSec = pulse.beatSec;
            vibeLayerRef.current?.style.setProperty(
              '--vibe-beat-sec',
              `${pulse.beatSec.toFixed(4)}s`,
            );
          }
        }
        const analyser = session.analyser();
        const canvas = spectrumCanvasRef.current;
        if (analyser && canvas && !session.paused) {
          if (ring === null) {
            const css = getComputedStyle(document.documentElement);
            ring = createSpectrumRing(canvas, {
              normal: css.getPropertyValue('--cb-note-normal').trim() || '#4fc1ff',
              accent: css.getPropertyValue('--cb-note-accent').trim() || '#ffd25e',
            });
          }
          if (freq === null || freq.length !== analyser.frequencyBinCount) {
            freq = new Uint8Array(analyser.frequencyBinCount);
          }
          analyser.getByteFrequencyData(freq);
          const normalized = normalizeBars(foldBins(freq, SPECTRUM_BARS), agc, dtSec);
          agc = normalized.agc;
          bars = stepEnvelope(bars, normalized.bars, dtSec);
          ring.draw(bars, strength);
        }
        const layer = vibeLayerRef.current;
        if (layer) {
          const hudNow = hudRef.current;
          let judged: 'perfect' | 'other' | 'miss' | null = null;
          if (hudNow.lastJudgment !== null && hudNow.lastJudgment.seq !== lastJudgedSeq) {
            lastJudgedSeq = hudNow.lastJudgment.seq;
            const grade = hudNow.lastJudgment.grade;
            // 'early' is a stray press (nothing judged): neutral for vibe.
            judged =
              grade === 'early' ? null : grade === 'perfect' ? 'perfect' : grade === 'miss' ? 'miss' : 'other';
          }
          if (!session.paused) {
            vibe = stepVibe(vibe, { combo: hudNow.combo, judged }, dtSec);
          }
          const tier = vibeTier(hudNow.combo);
          // Bass pump: the same enveloped spectrum bars the ring draws — the
          // vibe layer breathes with the actual music, not a fake LFO.
          const bass =
            bars === null ? 0 : (bars[0] + bars[1] + bars[2] + bars[3]) / 4;
          layer.style.setProperty('--vibe-energy', vibe.energy.toFixed(3));
          layer.style.setProperty('--vibe-flare', vibe.flare.toFixed(3));
          layer.style.setProperty('--vibe-beat', strength.toFixed(3));
          layer.style.setProperty('--vibe-bass', bass.toFixed(3));
          if (layer.dataset.tier !== String(tier)) layer.dataset.tier = String(tier);

          const sparkCanvas = sparkCanvasRef.current;
          if (sparkCanvas && !session.paused && (tier === 3 || sparkCount > 0)) {
            if (sparks === null) {
              const css = getComputedStyle(document.documentElement);
              const v = (name: string, fallback: string) =>
                css.getPropertyValue(name).trim() || fallback;
              sparks = createSparkField(sparkCanvas, {
                normal: v('--cb-note-normal', '#4fc1ff'),
                accent: v('--cb-note-accent', '#ffd25e'),
                shift: v('--cb-note-shift', '#c586c0'),
              });
            }
            sparkCount = sparks.step(dtSec, tier === 3 ? Math.min(1, vibe.energy - 2) : 0);
          }
        }
        if (session.paused !== shownPaused) {
          shownPaused = session.paused;
          setPaused(shownPaused);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Esc toggles pause; hiding the tab auto-pauses (background throttling
  // would otherwise pile up misses).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') togglePause();
    };
    const onVisibility = (): void => {
      if (document.hidden) {
        cancelCountdown(); // a hidden tab must not resume itself mid-count
        sessionRef.current?.pause();
      }
    };
    // Capture phase: a focused Monaco widget handles (and swallows) plain
    // Escape — pause must win regardless of focus.
    window.addEventListener('keydown', onKey, { capture: true });
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', onKey, { capture: true });
      document.removeEventListener('visibilitychange', onVisibility);
      cancelCountdown();
    };
  }, []);

  if (error !== null) {
    return (
      <div className="game game-error">
        <p className="game-error-message">Could not start the session: {error}</p>
        <button onClick={onBack}>Back</button>
      </div>
    );
  }

  const overlayed = paused || countdown !== null || stamp !== null || intro;
  return (
    <div className="game">
      {/* Vibe combo layer: screen-edge glow/flames driven by CSS vars the
          rAF driver sets. Fixed to the VIEWPORT (page-turns scroll inside
          Monaco and never move it); masked so the code area stays clean;
          hidden whenever a full-screen overlay is up. */}
      {vibeEnabled && (
        <div
          ref={vibeLayerRef}
          className="vibe-layer"
          data-hidden={overlayed || undefined}
          aria-hidden="true"
        >
          <div className="vibe-glow" />
          <div className="vibe-streaks" aria-hidden="true">
            <div className="vibe-streak vibe-streak-1" />
            <div className="vibe-streak vibe-streak-2" />
          </div>
          <canvas ref={sparkCanvasRef} className="vibe-sparks" />
        </div>
      )}
      <div className="hud">
        <span className="hud-score">{hud.score}</span>
        <span className="hud-combo">×{hud.combo}</span>
        <span className="hud-accuracy">{(hud.accuracy * 100).toFixed(1)}%</span>
        <button
          className="hud-quit"
          onClick={(e) => {
            e.currentTarget.blur(); // keep Enter/Space as game keys
            togglePause();
          }}
        >
          {paused ? 'Resume' : 'Pause'}
        </button>
        <button className="hud-quit" onClick={() => sessionRef.current?.quit()}>
          Quit
        </button>
      </div>
      <div className="game-stage">
        <div ref={containerRef} className="game-container" />
        <aside className="game-side">
          <canvas ref={spectrumCanvasRef} className="game-spectrum" aria-hidden="true" />
          <div ref={beatCircleRef} className="game-beat-circle" aria-live="polite">
            {hud.lastJudgment !== null && (
              <span
                key={hud.lastJudgment.seq}
                className={`beat-grade hud-grade-pop hud-grade-${hud.lastJudgment.grade}`}
              >
                {GRADE_LABELS[hud.lastJudgment.grade]}
              </span>
            )}
          </div>
        </aside>
      </div>
      {stamp !== null && (
        <div className="game-stamp" role="status">
          <p className="game-stamp-phase">
            {stamp.phase === 0 ? 'CLEAR' : `PHASE ${stamp.phase} CLEAR`}
          </p>
          <p className="game-stamp-grade">{stamp.result.letter}</p>
          <p className="game-stamp-detail">
            {stamp.result.title} · {(stamp.result.accuracy * 100).toFixed(1)}%
          </p>
        </div>
      )}
      {paused && countdown === null && (
        <div className="game-paused">
          <p className="game-paused-title">Paused</p>
          <p className="game-paused-hint">Esc resumes</p>
          <div className="game-paused-actions">
            <button
              onClick={(e) => {
                e.currentTarget.blur(); // keep Enter/Space as game keys post-resume
                togglePause();
              }}
            >
              Resume
            </button>
            <button onClick={() => sessionRef.current?.quit()}>Quit</button>
          </div>
        </div>
      )}
      {countdown !== null && (
        <div className="game-countdown" role="status" aria-live="assertive">
          <span key={countdown} className="game-countdown-number">
            {countdown}
          </span>
        </div>
      )}
      {intro && (
        <div className="game-intro" role="status">
          <p className="game-intro-track">♫ {selection.trackMeta.title}</p>
          <p className="game-intro-vs">vs</p>
          <p className="game-intro-problem">{selection.snippet.title}</p>
          <p className="game-intro-difficulty">{selection.difficulty}</p>
        </div>
      )}
      <div className="game-legend" aria-hidden="true">
        <span className="legend-normal">● tap</span>
        <span className="legend-accent">● downbeat</span>
        <span className="legend-shift">● +shift</span>
        <span className="legend-hold">▬ hold</span>
        <span className="legend-note">the ball wears the color of the note it flies to</span>
      </div>
      <div className="progress-bar">
        <div className="progress-bar-fill" style={{ width: `${hud.progress * 100}%` }} />
      </div>
    </div>
  );
}
