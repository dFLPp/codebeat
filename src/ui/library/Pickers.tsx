import type { Difficulty } from '../../core/types';
import type { FitBadge } from '../../game/match';
import { DifficultySelect } from '../components/DifficultySelect';
import { artworkStyle } from './artwork';
import { formatDuration } from './format';
import type {
  FittingMusic,
  FittingProblem,
  PickerBody,
  PlayableProblem,
} from './types';

/**
 * THE PAIRING PICKERS — the two halves of one idea.
 *
 * A run is always a PAIRING: one piece of music and one problem. You arrive at
 * it from whichever half you already care about, and then you choose the other
 * half. Both directions are the same three steps and the same modal:
 *
 *   Library ▸ Music    → Play a track   → pick a PROBLEM its chart can cover
 *   Library ▸ Problems → Play a problem → pick the MUSIC that covers it
 *
 * The problem side used to be silent — it auto-matched a track and dropped you
 * straight into the game — so the two tabs behaved differently for no reason a
 * player could see. Now they are mirrors.
 *
 * Both pickers own the DIFFICULTY, because the tier is what decides which chart
 * exists and therefore what fits: changing it re-resolves the whole list in
 * place, rather than making you back out and start again.
 */

function badgeLabel(badge: FitBadge): string {
  switch (badge.kind) {
    case 'perfect':
      return '● perfect fit';
    case 'fade':
      return '◐ music runs long';
    case 'tooShort':
      return '✕ too short';
  }
}

interface PickerShellProps {
  title: string;
  subtitle: React.ReactNode;
  difficulty: Difficulty;
  onDifficultyChange(difficulty: Difficulty): void;
  onCancel(): void;
  children: React.ReactNode;
}

function PickerShell({
  title,
  subtitle,
  difficulty,
  onDifficultyChange,
  onCancel,
  children,
}: PickerShellProps) {
  return (
    <div
      className="picker-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div className="picker">
        <h2 className="picker-title">{title}</h2>
        <p className="picker-sub">{subtitle}</p>
        <div className="picker-difficulty">
          <span className="picker-difficulty-label">Chart difficulty</span>
          <DifficultySelect value={difficulty} onChange={onDifficultyChange} />
        </div>
        {children}
        <button className="picker-cancel" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Loading / error / empty states, shared by both pickers. */
function PickerStatus({
  body,
  emptyMessage,
}: {
  body: PickerBody<unknown>;
  emptyMessage: string;
}) {
  if (body.kind === 'loading') {
    return (
      <p className="picker-status" role="status">
        Loading charts…
      </p>
    );
  }
  if (body.kind === 'error') {
    return (
      <p className="picker-status picker-status-error" role="alert">
        {body.message}
      </p>
    );
  }
  if (body.options.length === 0) {
    return (
      <p className="picker-status picker-status-error" role="alert">
        {emptyMessage}
      </p>
    );
  }
  return null;
}

export interface ProblemPickerProps {
  trackTitle: string;
  /** Chart notes at the selected tier; absent while (re)loading. */
  notes: number | null;
  difficulty: Difficulty;
  onDifficultyChange(difficulty: Difficulty): void;
  body: PickerBody<FittingProblem>;
  onPlay(problem: PlayableProblem): void;
  onCancel(): void;
}

/** Music chosen — now pick the problem its chart can cover. */
export function ProblemPicker({
  trackTitle,
  notes,
  difficulty,
  onDifficultyChange,
  body,
  onPlay,
  onCancel,
}: ProblemPickerProps) {
  return (
    <PickerShell
      title="Pick a problem"
      subtitle={
        <>
          <strong>{trackTitle}</strong>
          {notes !== null && <> · {notes} notes</>} — every problem below fits inside
          this music
        </>
      }
      difficulty={difficulty}
      onDifficultyChange={onDifficultyChange}
      onCancel={onCancel}
    >
      <PickerStatus
        body={body}
        emptyMessage={`This track’s ${difficulty} chart is too short for every problem in the library. Try another difficulty, or add a shorter custom problem.`}
      />
      {body.kind === 'ready' && body.options.length > 0 && (
        <ul className="picker-list">
          {body.options.map((option) => (
            <li key={option.problem.id} className="picker-row">
              <button
                className="picker-play"
                aria-label={`Play ${option.problem.title}`}
                onClick={() => onPlay(option.problem)}
              >
                Play
              </button>
              <span className="picker-problem">{option.problem.title}</span>
              <span className="picker-meta">
                {option.problem.lang} · {option.cells} keys · {badgeLabel(option.badge)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </PickerShell>
  );
}

export interface MusicPickerProps {
  problemTitle: string;
  problemLang: string;
  cells: number;
  difficulty: Difficulty;
  onDifficultyChange(difficulty: Difficulty): void;
  body: PickerBody<FittingMusic>;
  onPlay(music: FittingMusic): void;
  onCancel(): void;
}

/** Problem chosen — now pick the music whose chart covers it. */
export function MusicPicker({
  problemTitle,
  problemLang,
  cells,
  difficulty,
  onDifficultyChange,
  body,
  onPlay,
  onCancel,
}: MusicPickerProps) {
  const best = body.kind === 'ready' ? body.options[0] : undefined;
  return (
    <PickerShell
      title="Pick your music"
      subtitle={
        <>
          <strong>{problemTitle}</strong> · {problemLang} · {cells} keys — every track
          below has a chart long enough to cover it
        </>
      }
      difficulty={difficulty}
      onDifficultyChange={onDifficultyChange}
      onCancel={onCancel}
    >
      <PickerStatus
        body={body}
        emptyMessage={`No music is long enough for “${problemTitle}” (${cells} keys) at ${difficulty} — every chart has fewer notes. Add longer music, drop to an easier tier, or pick a shorter problem.`}
      />
      {best !== undefined && (
        <button
          className="picker-best"
          onClick={() => onPlay(best)}
          aria-label={`Play the best fit: ${best.title}`}
        >
          ▶ Best fit — play now <span className="picker-best-track">{best.title}</span>
        </button>
      )}
      {body.kind === 'ready' && body.options.length > 0 && (
        <ul className="picker-list">
          {body.options.map((option) => (
            <li key={option.id} className="picker-row">
              <button
                className="picker-play"
                aria-label={`Play with ${option.title}`}
                onClick={() => onPlay(option)}
              >
                Play
              </button>
              <span
                className="picker-art"
                style={artworkStyle(option.id)}
                aria-hidden="true"
              />
              <span className="picker-problem">{option.title}</span>
              <span className="picker-meta">
                {Math.round(option.bpm)} BPM · {formatDuration(option.durationSec)} ·{' '}
                {option.notes} notes · {badgeLabel(option.badge)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </PickerShell>
  );
}
