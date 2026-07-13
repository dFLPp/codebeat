import type { Difficulty } from '../../core/types';

export const DIFFICULTIES = ['easy', 'normal', 'hard'] as const satisfies readonly Difficulty[];

export interface DifficultySelectProps {
  value: Difficulty;
  onChange(difficulty: Difficulty): void;
  /** Tiers with no chart in the current context — shown, but not selectable. */
  unavailable?: readonly Difficulty[];
  /** Accessible name for the group. */
  label?: string;
  className?: string;
}

/**
 * The chart tier to play: easy / normal / hard.
 *
 * One control, used everywhere a tier is chosen (Play menu, Library, both
 * pickers) — it is the SAME piece of state throughout, because a chart tier is
 * a property of the session, not of the screen you happened to pick it on.
 */
export function DifficultySelect({
  value,
  onChange,
  unavailable = [],
  label = 'Difficulty',
  className,
}: DifficultySelectProps) {
  return (
    <div
      className={className ? `difficulty-select ${className}` : 'difficulty-select'}
      role="group"
      aria-label={label}
    >
      {DIFFICULTIES.map((option) => (
        <button
          key={option}
          type="button"
          className="difficulty-button"
          aria-pressed={value === option}
          disabled={unavailable.includes(option)}
          onClick={() => onChange(option)}
        >
          {option}
        </button>
      ))}
    </div>
  );
}
