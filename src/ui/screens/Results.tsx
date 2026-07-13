import { useEffect, useState } from 'react';
import type { Difficulty } from '../../core/types';
import type { SessionResult } from '../../game/session';
import { bestScore } from '../../persistence/db';
import { downloadShareCard, renderShareCard } from '../sharecard';

export interface ResultsProps {
  result: SessionResult;
  trackId: string;
  difficulty: Difficulty;
  /** Track title for the share card (aggregate string for endless runs). */
  trackTitle: string;
  /** Snippet title for the share card (aggregate string for endless runs). */
  snippetTitle: string;
  previousBest: number | null;
  /** Flow runs: one entry per played phase (suppresses per-track PB). */
  phases?: import('./Game').PhaseResult[];
  scoreSaved: Promise<number>;
  /** False when this run's score could not be persisted — suppresses NEW BEST. */
  persistenceOk: boolean;
  onExit(): void;
  /** Navigates to the calibration wizard ("feels off? recalibrate", PLAN §5). */
  onRecalibrate(): void;
}

/**
 * Beat-sync percentage: the share of judged notes hit inside the PERFECT
 * window (misses count against it). Tighter than accuracy, which credits
 * partial windows — this is "how locked to the grid were you".
 */
export function beatSyncPct(counts: {
  perfect: number;
  great: number;
  ok: number;
  miss: number;
}): number {
  const total = counts.perfect + counts.great + counts.ok + counts.miss;
  return total === 0 ? 0 : (counts.perfect / total) * 100;
}

function formatElapsed(sec: number): string {
  const whole = Math.floor(sec);
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function Results({
  result,
  trackId,
  difficulty,
  trackTitle,
  snippetTitle,
  previousBest,
  phases,
  scoreSaved,
  persistenceOk,
  onExit,
  onRecalibrate,
}: ResultsProps) {
  const { score } = result;

  const onShare = (): void => {
    downloadShareCard(renderShareCard(result, trackTitle, snippetTitle));
  };
  const [personalBest, setPersonalBest] = useState<number | null | undefined>(undefined);
  // previousBest === null means "no completed run stored" — only a best when
  // persistence actually works (otherwise every degraded run would celebrate).
  // Endless runs span tracks, so they have no per-track PB and never celebrate.
  const isNewBest =
    !result.endless &&
    phases === undefined &&
    persistenceOk &&
    !result.quit &&
    // A zero-score run is nothing to celebrate even when it's the first one.
    score.score > 0 &&
    (previousBest === null || score.score >= previousBest);

  useEffect(() => {
    if (result.endless) return; // no per-track PB lookup for endless runs
    let cancelled = false;

    void scoreSaved
      .catch(() => -1)
      .then(() => bestScore(trackId, difficulty))
      .then((best) => {
        if (!cancelled) setPersonalBest(best?.score ?? null);
      })
      .catch(() => {
        if (!cancelled) setPersonalBest(null);
      });

    return () => {
      cancelled = true;
    };
  }, [difficulty, result.endless, scoreSaved, trackId]);

  return (
    <div className="results">
      <div className="results-letter">{result.letter}</div>
      {result.quit && <div className="results-quit">(quit early)</div>}
      {result.endless ? (
        <dl className="results-endless">
          <dt>Songs played</dt>
          <dd>{result.songsPlayed}</dd>
          <dt>Snippets completed</dt>
          <dd>{result.snippetsCompleted}</dd>
        </dl>
      ) : (
        <div className="results-personal-best">
          Personal best: {personalBest === undefined ? 'Loading...' : (personalBest ?? '—')}
        </div>
      )}
      {isNewBest && <div className="results-new-best">NEW BEST!</div>}
      <dl className="results-stats">
        <dt>Accuracy</dt>
        <dd>{(result.accuracy * 100).toFixed(1)}%</dd>
        <dt>Score</dt>
        <dd>{score.score}</dd>
        <dt>Max combo</dt>
        <dd>×{score.maxCombo}</dd>
        <dt>Perfect</dt>
        <dd>{score.counts.perfect}</dd>
        <dt>Great</dt>
        <dd>{score.counts.great}</dd>
        <dt>OK</dt>
        <dd>{score.counts.ok}</dd>
        <dt>Miss</dt>
        <dd>{score.counts.miss}</dd>
        <dt>Beat sync</dt>
        <dd>{beatSyncPct(score.counts).toFixed(1)}%</dd>
        <dt>Effective WPM</dt>
        <dd>{result.effectiveWpm}</dd>
        <dt>Time</dt>
        <dd>{formatElapsed(result.elapsedSec)}</dd>
      </dl>
      {phases !== undefined && phases.length > 0 && (
        <div className="results-phases" aria-label="Phases">
          {phases.map((phase, index) => (
            <div key={`${phase.title}-${index}`} className="results-phase-row">
              <span className="phase-title">
                {index + 1}. {phase.title}
                {phase.quit ? ' (quit)' : ''}
              </span>
              <span>
                {(phase.accuracy * 100).toFixed(1)}%{' '}
                <span className="phase-grade">{phase.letter}</span>
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="results-actions">
        <button className="results-share" onClick={onShare}>
          Share card
        </button>
        <button className="results-again" onClick={onExit}>
          Exit
        </button>
      </div>
      <button className="results-recalibrate" type="button" onClick={onRecalibrate}>
        Feels off? Recalibrate
      </button>
    </div>
  );
}
