import { useEffect, useState } from 'react';
import type { Difficulty } from '../../core/types';
import { BUNDLED_TRACKS, hasBundledBeatmap } from '../../data/tracks';
import { loadSettings } from '../../persistence/settings';
import { recentScores } from '../../persistence/db';

export interface PlayMenuProps {
  difficulty: Difficulty;
  onDifficultyChange(difficulty: Difficulty): void;
  /** Learn: the library-driven default mode. */
  onLearn(): void;
  /** Practice: metronome + a single key. */
  onPractice(): void;
  /** Quick Play: a RANDOM bundled track at the selected difficulty. */
  onQuickPlay(): void;
  onCalibrate(): void;
  onBack(): void;
}

const DIFFICULTIES = ['easy', 'normal', 'hard'] as const satisfies readonly Difficulty[];

export function PlayMenu({
  difficulty,
  onDifficultyChange,
  onLearn,
  onPractice,
  onQuickPlay,
  onCalibrate,
  onBack,
}: PlayMenuProps) {
  const trackCount = BUNDLED_TRACKS.length;
  // First-run hint: no calibration saved and nothing ever played.
  const [showCalibrateHint, setShowCalibrateHint] = useState(false);
  useEffect(() => {
    let active = true;
    if (loadSettings().userOffsetMs !== 0) return;
    void recentScores(1).then((records) => {
      if (active && records.length === 0) setShowCalibrateHint(true);
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="play-menu">
      <div className="play-menu-header">
        <button onClick={onBack}>Back</button>
        <h1 className="play-menu-title">Play</h1>
      </div>

      <button className="play-mode play-mode-learn" aria-label="Learn" onClick={onLearn}>
        <span className="play-mode-name">★ Learn</span>
        <span className="play-mode-desc">
          pick a problem from the library, play it to music — difficulty filters and
          endless chaining
        </span>
      </button>

      <div className="play-mode-row">
        <button className="play-mode" aria-label="Practice" onClick={onPractice}>
          <span className="play-mode-name">◉ Practice</span>
          <span className="play-mode-desc">metronome + a single key — learn the ball</span>
        </button>

        <div className="play-mode play-mode-quick">
          <span className="play-mode-name">⚡ Quick Play</span>
          <span className="play-mode-desc">
            a random track ({trackCount} bundled) · Kevin MacLeod ·{' '}
            <a
              href="https://creativecommons.org/licenses/by/4.0/"
              target="_blank"
              rel="noreferrer"
            >
              CC BY 4.0
            </a>
          </span>
          <div className="difficulty-select" role="group" aria-label="Difficulty">
            {DIFFICULTIES.map((option) => (
              <button
                key={option}
                className="difficulty-button"
                type="button"
                aria-pressed={difficulty === option}
                disabled={!BUNDLED_TRACKS.some((t) => hasBundledBeatmap(t.id, option))}
                onClick={() => onDifficultyChange(option)}
              >
                {option}
              </button>
            ))}
          </div>
          <button className="menu-play play-quick-start" onClick={onQuickPlay}>
            Play
          </button>
        </div>
      </div>

      {showCalibrateHint && (
        <button className="play-calibrate-hint" onClick={onCalibrate}>
          first time? → calibrate your keyboard (30 seconds, makes timing feel right)
        </button>
      )}
    </div>
  );
}
