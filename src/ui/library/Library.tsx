import { useState } from 'react';
import type { Difficulty } from '../../core/types';
import { DifficultySelect } from '../components/DifficultySelect';
import { MusicTab } from './MusicTab';
import { ProblemsTab } from './ProblemsTab';
import type { LibraryEntry, PlayableProblem } from './types';
import './library.css';

export type { LibraryEntry, LibraryTrackSummary, PlayableProblem } from './types';

type Tab = 'music' | 'problems';

export interface LibraryProps {
  /** The chart tier every Play button here will start (shared with the Play menu). */
  difficulty: Difficulty;
  onDifficultyChange(difficulty: Difficulty): void;
  onBack(): void;
  /** Play a bundled or uploaded track (App opens the fit-sorted problem picker). */
  onPlayEntry(entry: LibraryEntry): void;
  /** Open the chart editor for a bundled or uploaded track. */
  onEditChart(entry: LibraryEntry): void;
  /** Play a problem (corpus or custom) — App opens the fit-sorted music picker. */
  onPlayProblem(problem: PlayableProblem): void;
}

export function Library({
  difficulty,
  onDifficultyChange,
  onBack,
  onPlayEntry,
  onEditChart,
  onPlayProblem,
}: LibraryProps) {
  const [tab, setTab] = useState<Tab>('music');

  return (
    <main className="library">
      <header className="lib-header">
        <button type="button" onClick={onBack}>
          Back
        </button>
        <h1 className="lib-title">Library</h1>
        <div className="lib-tabs" role="tablist" aria-label="Library section">
          <button
            type="button"
            role="tab"
            id="lib-tab-music"
            aria-selected={tab === 'music'}
            aria-controls="lib-panel-music"
            className="lib-tab"
            onClick={() => setTab('music')}
          >
            Music
          </button>
          <button
            type="button"
            role="tab"
            id="lib-tab-problems"
            aria-selected={tab === 'problems'}
            aria-controls="lib-panel-problems"
            className="lib-tab"
            onClick={() => setTab('problems')}
          >
            Problems
          </button>
        </div>
        {/* The tier is a property of the RUN, not of the tab: it is the same
            state the Play menu sets, and both pickers can still change it. */}
        <div className="lib-difficulty">
          <span className="lib-difficulty-label" id="lib-difficulty-label">
            Chart difficulty
          </span>
          <DifficultySelect
            value={difficulty}
            onChange={onDifficultyChange}
            label="Chart difficulty"
          />
        </div>
      </header>

      {tab === 'music' ? (
        <div id="lib-panel-music" role="tabpanel" aria-labelledby="lib-tab-music">
          <MusicTab onPlay={onPlayEntry} onEditChart={onEditChart} />
        </div>
      ) : (
        <div id="lib-panel-problems" role="tabpanel" aria-labelledby="lib-tab-problems">
          <ProblemsTab onPlayProblem={onPlayProblem} />
        </div>
      )}
    </main>
  );
}
