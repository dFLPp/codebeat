import { describe, expect, it, vi } from 'vitest';
import type { CharCell, CharQueue, Note, Snippet } from '../core/types';
import { buildQueue } from './queue';
import { createScheduler } from './scheduler';
import {
  CHAIN_THRESHOLD,
  SNIPPET_SEPARATOR,
  createEndlessCoordinator,
  shiftCells,
  type EndlessScheduler,
} from './endless';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function tapNotes(count: number, start = 0, step = 0.5): Note[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i, // id is reassigned at pairing time; the value here is irrelevant.
    kind: 'tap' as const,
    time: start + i * step,
    duration: 0,
    accent: false,
  }));
}

function snippet(id: string, code: string): Snippet {
  return { id, lang: 'javascript', topics: [], difficulty: 1, title: id, code };
}

/**
 * Records every appendPairs call and exposes a settable `consumed` cursor so
 * tests can drive the chaining / drain logic without a running clock.
 */
class FakeScheduler implements EndlessScheduler {
  readonly notes: Note[] = [];
  readonly cells: CharCell[] = [];
  readonly calls: Array<{ notes: Note[]; cells: CharCell[] }> = [];
  consumed = 0;

  appendPairs(notes: Note[], cells: CharCell[]): void {
    if (notes.length !== cells.length) {
      throw new Error(`unequal append: ${notes.length} vs ${cells.length}`);
    }
    // Enforce the same contiguity invariants the real scheduler enforces so a
    // seam/index bug in the coordinator fails loudly here.
    const prevId = this.notes.at(-1)?.id ?? -1;
    const prevCell = this.cells.at(-1)?.index ?? -1;
    notes.forEach((n, i) => {
      expect(n.id).toBe(prevId + 1 + i);
      expect(cells[i].index).toBe(prevCell + 1 + i);
    });
    this.calls.push({ notes, cells });
    this.notes.push(...notes);
    this.cells.push(...cells);
  }

  get nextCellIndex(): number {
    return this.consumed;
  }

  get exhausted(): boolean {
    return this.consumed >= this.notes.length;
  }
}

function firstQueueOf(code: string): CharQueue {
  return buildQueue(code);
}

// ---------------------------------------------------------------------------
// shiftCells — the pure offset-shift helper
// ---------------------------------------------------------------------------

describe('shiftCells', () => {
  it('shifts offset, endOffset, line, and index across the seam; keeps col/text/flags', () => {
    const cells = buildQueue('ab\ncd').cells; // 2 lines: a,b,\n,c,d
    const docLengthBefore = 10;
    const lineOffsetBefore = 3; // newlines already in the document
    const indexOffset = 7;
    const shifted = shiftCells(cells, docLengthBefore, lineOffsetBefore, indexOffset, '\n\n');

    const offsetDelta = docLengthBefore + 2; // separator '\n\n' has length 2
    const lineDelta = lineOffsetBefore + 2; // separator '\n\n' has 2 newlines

    shifted.forEach((c, i) => {
      expect(c.index).toBe(cells[i].index + indexOffset);
      expect(c.offset).toBe(cells[i].offset + offsetDelta);
      expect(c.endOffset).toBe(cells[i].endOffset + offsetDelta);
      expect(c.line).toBe(cells[i].line + lineDelta);
      expect(c.col).toBe(cells[i].col); // unchanged: appended code starts a fresh line
      expect(c.text).toBe(cells[i].text);
      expect(c.key).toBe(cells[i].key);
      expect(c.isEnter).toBe(cells[i].isEnter);
    });
  });

  it('makes the first shifted cell start exactly after doc + separator', () => {
    const cells = buildQueue('xy').cells;
    const shifted = shiftCells(cells, 42, 0, 0, '\n\n');
    expect(shifted[0].offset).toBe(42 + 2);
    expect(shifted[0].endOffset).toBe(42 + 2 + cells[0].text.length);
  });

  it('counts newlines in an arbitrary separator for the line delta', () => {
    const cells = buildQueue('z').cells;
    const shifted = shiftCells(cells, 5, 1, 0, '\n\n\n');
    expect(shifted[0].line).toBe(cells[0].line + 1 + 3);
    expect(shifted[0].offset).toBe(5 + 3);
  });

  it('returns an empty array for empty input and never mutates the source cells', () => {
    expect(shiftCells([], 0, 0, 0, '\n\n')).toEqual([]);
    const cells = buildQueue('q').cells;
    const snapshot = JSON.parse(JSON.stringify(cells));
    shiftCells(cells, 100, 5, 5, '\n\n');
    expect(cells).toEqual(snapshot);
  });

  it('keeps offsets contiguous with the trailing endOffset of the shifted run', () => {
    const cells = buildQueue('foo\nbar').cells;
    const shifted = shiftCells(cells, 20, 2, 3, '\n\n');
    for (let i = 1; i < shifted.length; i++) {
      expect(shifted[i].offset).toBe(shifted[i - 1].endOffset);
    }
  });
});

// ---------------------------------------------------------------------------
// createEndlessCoordinator
// ---------------------------------------------------------------------------

describe('createEndlessCoordinator', () => {
  function setup(firstCode: string, snippetProvider = () => null as Snippet | null) {
    const scheduler = new FakeScheduler();
    const appendCode = vi.fn();
    const coord = createEndlessCoordinator(
      { scheduler, appendCode, snippetProvider },
      firstQueueOf(firstCode),
    );
    return { scheduler, appendCode, coord };
  }

  it('pairs the first song against the first snippet, reindexing notes by cell index', () => {
    // 'abcd' -> 4 cells; pair 3 notes.
    const { scheduler, coord } = setup('abcd');
    coord.addSong(tapNotes(3), 0);

    expect(scheduler.calls).toHaveLength(1);
    expect(scheduler.notes.map((n) => n.id)).toEqual([0, 1, 2]);
    expect(scheduler.cells.map((c) => c.index)).toEqual([0, 1, 2]);
    expect(scheduler.notes.map((n) => n.time)).toEqual([0, 0.5, 1.0]);
    expect(coord.songsPlayed).toBe(1);
  });

  it('re-anchors a second song by adding the anchor to raw note times and keeps ids contiguous', () => {
    const { scheduler, coord } = setup('abcdefgh'); // 8 cells
    coord.addSong(tapNotes(3), 0); // ids 0..2, cells 0..2
    scheduler.consumed = 3;
    coord.addSong(tapNotes(2, 0, 0.25), 100); // raw times 0,0.25 -> 100,100.25

    expect(scheduler.notes.map((n) => n.id)).toEqual([0, 1, 2, 3, 4]);
    expect(scheduler.cells.map((c) => c.index)).toEqual([0, 1, 2, 3, 4]);
    expect(scheduler.notes.slice(3).map((n) => n.time)).toEqual([100, 100.25]);
    expect(coord.songsPlayed).toBe(2);
  });

  it('chains the next snippet when buffered cells drop to the threshold', () => {
    const next = snippet('s2', 'wxyz'); // 4 cells
    const provider = vi.fn(() => next as Snippet | null);
    const scheduler = new FakeScheduler();
    const appendCode = vi.fn();
    // First snippet: exactly CHAIN_THRESHOLD + 2 cells so a small consume trips it.
    const firstCode = 'a'.repeat(CHAIN_THRESHOLD + 2);
    const coord = createEndlessCoordinator(
      { scheduler, appendCode, snippetProvider: provider },
      firstQueueOf(firstCode),
    );
    coord.addSong(tapNotes(CHAIN_THRESHOLD + 2), 0); // pair everything

    // Not yet below threshold.
    scheduler.consumed = 1;
    coord.tick();
    expect(provider).not.toHaveBeenCalled();
    expect(appendCode).not.toHaveBeenCalled();

    // buffered = produced - consumed == CHAIN_THRESHOLD -> chain.
    scheduler.consumed = 2;
    coord.tick();
    expect(provider).toHaveBeenCalledTimes(1);
    expect(appendCode).toHaveBeenCalledWith(SNIPPET_SEPARATOR + 'wxyz');
  });

  it('chains additional snippets when a song has more notes than buffered cells', () => {
    const extra = snippet('s2', 'x'.repeat(100));
    const provider = vi.fn(() => extra as Snippet | null);
    const scheduler = new FakeScheduler();
    const appendCode = vi.fn();
    const coord = createEndlessCoordinator(
      { scheduler, appendCode, snippetProvider: provider },
      firstQueueOf('abcd'), // only 4 cells
    );
    coord.addSong(tapNotes(20), 0); // needs 20 cells -> must chain

    expect(provider).toHaveBeenCalled();
    expect(scheduler.notes).toHaveLength(20); // all song notes paired
    expect(scheduler.cells.map((c) => c.index)).toEqual(
      Array.from({ length: 20 }, (_, i) => i),
    );
  });

  it('counts a snippet as completed when its final cell is consumed', () => {
    const next = snippet('s2', 'x'.repeat(100));
    const { scheduler, coord } = setup('abcd', () => next);
    coord.addSong(tapNotes(4), 0); // pair the 4 first-snippet cells

    scheduler.consumed = 3;
    coord.tick();
    expect(coord.snippetsCompleted).toBe(0); // final cell (index 3) not yet consumed

    scheduler.consumed = 4; // consumed index 3 -> first snippet done
    coord.tick();
    expect(coord.snippetsCompleted).toBe(1);
  });

  it('stops chaining and drains when the snippet provider returns null', () => {
    const provider = vi.fn(() => null as Snippet | null);
    const scheduler = new FakeScheduler();
    const appendCode = vi.fn();
    const coord = createEndlessCoordinator(
      { scheduler, appendCode, snippetProvider: provider },
      firstQueueOf('abcd'), // 4 cells
    );
    coord.addSong(tapNotes(6), 0); // needs 6 cells, only 4 -> chain fails

    expect(scheduler.notes).toHaveLength(4); // paired only what cells allowed
    expect(coord.drained).toBe(false); // not yet: paired cells unconsumed

    scheduler.consumed = 4; // all paired cells typed, no cells left, snippets gone
    expect(coord.drained).toBe(true);
  });

  it('is not drained while pending cells remain for a future song', () => {
    const provider = vi.fn(() => null as Snippet | null);
    const scheduler = new FakeScheduler();
    const appendCode = vi.fn();
    const coord = createEndlessCoordinator(
      { scheduler, appendCode, snippetProvider: provider },
      firstQueueOf('abcdefgh'), // 8 cells
    );
    coord.addSong(tapNotes(3), 0); // pairs 3, 5 cells still pending
    scheduler.consumed = 3; // scheduler exhausted but pending cells remain
    expect(coord.drained).toBe(false);
  });

  it('cellAt exposes produced cells by global index for cursor/typewriter lookups', () => {
    const next = snippet('s2', 'wxyz');
    const { coord, scheduler } = setup('ab', () => next);
    coord.addSong(tapNotes(2), 0);
    scheduler.consumed = 2;
    coord.tick(); // chains 'wxyz'
    expect(coord.cellAt(0)?.text).toBe('a');
    expect(coord.cellAt(2)?.text).toBe('w');
    expect(coord.cellAt(99)).toBeUndefined();
  });

  it('feeds a real scheduler without violating its append invariants across songs', () => {
    const real = createScheduler([], [], {
      onJudgment: () => {},
      onComplete: () => {},
    }, { manualComplete: true });
    const appendCode = vi.fn();
    const next = snippet('s2', 'x'.repeat(200));
    const coord = createEndlessCoordinator(
      { scheduler: real, appendCode, snippetProvider: () => next },
      firstQueueOf('abcdefghij'), // 10 cells
    );
    expect(() => {
      coord.addSong(tapNotes(4, 0, 0.5), 0);
      coord.addSong(tapNotes(4, 0, 0.5), 100); // re-anchored ahead of song 1
    }).not.toThrow();
    expect(real.nextCellIndex).toBe(0);
  });
});
