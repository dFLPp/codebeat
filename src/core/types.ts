/** One unit of typing work: a keypress that reveals a slice of the snippet. */
export interface CharCell {
  /** Position of this cell in the queue (0-based). */
  index: number;
  /** Exact substring of the normalized code this cell reveals. */
  text: string;
  /** Expected KeyboardEvent.key value: 'a', '{', ' ', 'Enter', 'Tab'. */
  key: string;
  /** Requires Shift on a US layout (visual marker only — matching is by event.key). */
  needsShift: boolean;
  isSpace: boolean;
  isEnter: boolean;
  isTab: boolean;
  /** Start offset of `text` in the normalized code (inclusive). */
  offset: number;
  /** End offset (exclusive). Invariant: contiguous across the queue. */
  endOffset: number;
  /** 0-based line of `offset` in the normalized code. */
  line: number;
  /** 0-based column of `offset` in its line. */
  col: number;
}

export interface CharQueue {
  /** Normalized code (LF endings, no trailing whitespace, no trailing blank lines). */
  code: string;
  cells: CharCell[];
}

export interface Snippet {
  id: string;
  lang: string;
  topics: string[];
  difficulty: 1 | 2 | 3 | 4 | 5;
  title: string;
  code: string;
}

export type Difficulty = 'easy' | 'normal' | 'hard';

export type NoteKind = 'tap' | 'hold';

/** One beatmap note. Phase 1 charts contain only taps. */
export interface Note {
  /** Index in the beatmap, unique and ascending. */
  id: number;
  kind: NoteKind;
  /** Seconds from audio start. */
  time: number;
  /** Hold duration in seconds; 0 for taps. */
  duration: number;
  /** Downbeat accent (stronger visuals). */
  accent: boolean;
}

export interface Beatmap {
  trackId: string;
  difficulty: Difficulty;
  /** Sorted by time ascending. */
  notes: Note[];
}

export interface TrackMeta {
  id: string;
  title: string;
  artist: string;
  license: string;
  licenseUrl: string;
  bpm: number;
  /** Seconds: audio time of the first downbeat (beat 0 of the grid). */
  gridOffset: number;
  /**
   * The track's measured GROOVE: the positions inside a beat where this music
   * actually puts its notes, as fractions in [0,1) starting at 0 (see
   * analysis/groove.ts). `[0, 0.5]` is straight 8ths, `[0, 1/3, 2/3]` is a
   * compound/triplet feel, `[0, 0.29, 0.5, 0.79]` is a shuffle.
   *
   * Carried on the track (not just inside the analysis) because the chart
   * EDITOR needs the same grid the generator used: snapping a hand-tapped note
   * to a half-beat on a track that swings would drag it 113ms off the music.
   */
  grid: readonly number[];
  durationSec: number;
  /** URL the audio is fetched from (bundled path under /tracks/). */
  audioUrl: string;
}

export type Grade = 'perfect' | 'great' | 'ok' | 'miss';

export interface Judgment {
  noteId: number;
  cellIndex: number;
  grade: Grade;
  /** Signed ms (press − note time). null when the note expired unhit. */
  errorMs: number | null;
}
