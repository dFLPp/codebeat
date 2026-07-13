import { useEffect, useState } from 'react';
import { recentScores, type ScoreRecord } from '../../persistence/db';

export interface HomeProps {
  onPlay(): void;
  onLibrary(): void;
  onSettings(): void;
  onCredits(): void;
}

export function Home({ onPlay, onLibrary, onSettings, onCredits }: HomeProps) {
  const [lastRun, setLastRun] = useState<ScoreRecord | null>(null);

  useEffect(() => {
    let active = true;
    void recentScores(1).then((records) => {
      if (active) setLastRun(records[0] ?? null);
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="home">
      <h1 className="home-title">CodeBeat</h1>
      <p className="home-tagline">type the rhythm, ship the code</p>

      <button className="home-play" aria-label="Play" onClick={onPlay}>
        ▶ Play
      </button>

      <div className="home-actions">
        <button className="home-secondary" aria-label="Library" onClick={onLibrary}>
          ♫ Library
        </button>
        <button className="home-secondary" aria-label="Settings" onClick={onSettings}>
          ⚙ Settings
        </button>
      </div>

      {lastRun !== null && (
        <p className="home-last-run">
          last run: {lastRun.letter} · {(lastRun.accuracy * 100).toFixed(0)}% ·{' '}
          {lastRun.difficulty}
        </p>
      )}

      <p className="menu-footnote">
        Your audio never leaves your device. Music by Kevin MacLeod (CC BY 4.0) —{' '}
        <button type="button" className="home-link" onClick={onCredits}>
          credits
        </button>
      </p>
    </div>
  );
}
