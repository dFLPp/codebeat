import type { CharCell, CharQueue, Note, Snippet } from '../core/types';
import { buildQueue } from './queue';

/**
 * How many still-unconsumed cells must remain buffered before the coordinator
 * pulls the next snippet. Keeping a runway ahead of the play cursor means the
 * editor always has ghosted code to type into and the next song always has
 * cells to pair against.
 */
export const CHAIN_THRESHOLD = 40;

/** Blank line between chained snippets in the editor document. */
export const SNIPPET_SEPARATOR = '\n\n';

/** The slice of the scheduler the coordinator needs. */
export interface EndlessScheduler {
  appendPairs(notes: Note[], cells: CharCell[]): void;
  /** Index of the cell the next judgment will consume (=== resolved count). */
  readonly nextCellIndex: number;
  /** True when every scheduled pair has resolved. */
  readonly exhausted: boolean;
}

export interface EndlessCoordinatorDeps {
  scheduler: EndlessScheduler;
  /** Appends already-separated source text to the editor document. */
  appendCode(code: string): void;
  /** Next snippet in the endless stream, or null when the corpus is exhausted. */
  snippetProvider(): Snippet | null;
}

export interface EndlessCoordinator {
  /**
   * Begin a song: its raw beatmap notes are re-anchored to session time by
   * adding `anchorSec`, then paired against the ongoing cell stream. Any
   * unpaired notes from the previous song are discarded (notes end with the
   * song; the cell queue keeps its remainder).
   */
  addSong(rawNotes: Note[], anchorSec: number): void;
  /** Per-frame: top up the cell buffer, pair what it can, update counts. */
  tick(): void;
  /** Produced cell by global index (for cursor lookups). */
  cellAt(index: number): CharCell | undefined;
  readonly songsPlayed: number;
  readonly snippetsCompleted: number;
  /**
   * True when there is nothing left to type and nothing left to add: the
   * snippet corpus is exhausted, no cells are pending, and every paired cell
   * has been consumed. The session finishes gracefully on this signal.
   */
  readonly drained: boolean;
}

function countNewlines(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 /* \n */) n++;
  }
  return n;
}

/**
 * Pure: relocate a freshly-built snippet's cells into an enlarged document.
 *
 * A chained snippet is appended as `separator + code`, so every cell's byte
 * range moves right by `docLengthBefore + separator.length`, its line moves
 * down by `lineOffsetBefore + newlines(separator)`, and its queue index moves
 * up by `indexOffset`. Columns are unchanged because the separator always ends
 * on a newline, so the appended code starts at column 0 of a fresh line.
 *
 * @param cells            cells from `buildQueue(code)` (0-based, self-relative)
 * @param docLengthBefore  character length of the document before appending
 * @param lineOffsetBefore number of newlines already in the document
 * @param indexOffset      count of cells produced before this snippet
 * @param separator        text inserted before the snippet's code
 */
export function shiftCells(
  cells: CharCell[],
  docLengthBefore: number,
  lineOffsetBefore: number,
  indexOffset: number,
  separator: string,
): CharCell[] {
  const offsetDelta = docLengthBefore + separator.length;
  const lineDelta = lineOffsetBefore + countNewlines(separator);
  return cells.map((cell) => ({
    ...cell,
    index: cell.index + indexOffset,
    offset: cell.offset + offsetDelta,
    endOffset: cell.endOffset + offsetDelta,
    line: cell.line + lineDelta,
  }));
}

export function createEndlessCoordinator(
  deps: EndlessCoordinatorDeps,
  firstQueue: CharQueue,
): EndlessCoordinator {
  const { scheduler, appendCode, snippetProvider } = deps;

  // Every cell produced so far, push-only; array index === CharCell.index.
  const allCells: CharCell[] = [...firstQueue.cells];
  // Cells [0, pairedCount) have been handed to the scheduler.
  let pairedCount = 0;
  // Current song's notes not yet paired (raw ids ignored; reassigned on pair).
  let pendingNotes: Note[] = [];

  // Editor document metrics, advanced on each append, feeding shiftCells.
  let docLength = firstQueue.code.length;
  let docNewlines = countNewlines(firstQueue.code);

  // Exclusive end index of each snippet in the global cell stream.
  const snippetBoundaries: number[] = [firstQueue.cells.length];
  let boundaryPointer = 0;

  let songsPlayed = 0;
  let snippetsCompleted = 0;
  let snippetsExhausted = false;

  function pendingCellCount(): number {
    return allCells.length - pairedCount;
  }

  function needMoreCells(): boolean {
    if (snippetsExhausted) return false;
    const bufferedUnconsumed = allCells.length - scheduler.nextCellIndex;
    if (bufferedUnconsumed <= CHAIN_THRESHOLD) return true;
    // A dense song can need more cells than are buffered ahead of it.
    if (pendingNotes.length > pendingCellCount()) return true;
    return false;
  }

  function appendSnippet(s: Snippet): void {
    const queue = buildQueue(s.code);
    if (queue.cells.length === 0) {
      // A degenerate (whitespace-only) snippet can never satisfy the buffer;
      // treat the corpus as exhausted rather than spinning forever.
      snippetsExhausted = true;
      return;
    }
    const shifted = shiftCells(
      queue.cells,
      docLength,
      docNewlines,
      allCells.length,
      SNIPPET_SEPARATOR,
    );
    appendCode(SNIPPET_SEPARATOR + queue.code);
    allCells.push(...shifted);
    docLength += SNIPPET_SEPARATOR.length + queue.code.length;
    docNewlines += countNewlines(SNIPPET_SEPARATOR) + countNewlines(queue.code);
    snippetBoundaries.push(allCells.length);
  }

  function pair(): void {
    while (pendingNotes.length > 0 && pendingCellCount() > 0) {
      const k = Math.min(pendingNotes.length, pendingCellCount());
      const cells = allCells.slice(pairedCount, pairedCount + k);
      // Assign ids at pairing time so the scheduler sees strictly contiguous
      // note ids (=== cell index) even after unpaired notes were discarded.
      const notes = pendingNotes.slice(0, k).map((note, i) => ({
        ...note,
        id: pairedCount + i,
      }));
      scheduler.appendPairs(notes, cells);
      pairedCount += k;
      pendingNotes = pendingNotes.slice(k);
    }
  }

  function replenishAndPair(): void {
    while (needMoreCells()) {
      const s = snippetProvider();
      if (s === null) {
        snippetsExhausted = true;
        break;
      }
      appendSnippet(s);
    }
    pair();
  }

  function updateCounts(): void {
    const consumed = scheduler.nextCellIndex;
    while (
      boundaryPointer < snippetBoundaries.length &&
      snippetBoundaries[boundaryPointer] <= consumed
    ) {
      snippetsCompleted++;
      boundaryPointer++;
    }
  }

  return {
    addSong(rawNotes: Note[], anchorSec: number): void {
      // A new song replaces any leftover unpaired notes from the previous one.
      pendingNotes = rawNotes.map((note) => ({
        ...note,
        time: anchorSec + note.time,
      }));
      songsPlayed++;
      replenishAndPair();
      updateCounts();
    },
    tick(): void {
      replenishAndPair();
      updateCounts();
    },
    cellAt(index: number): CharCell | undefined {
      return allCells[index];
    },
    get songsPlayed(): number {
      return songsPlayed;
    },
    get snippetsCompleted(): number {
      return snippetsCompleted;
    },
    get drained(): boolean {
      return snippetsExhausted && pendingCellCount() === 0 && scheduler.exhausted;
    },
  };
}
