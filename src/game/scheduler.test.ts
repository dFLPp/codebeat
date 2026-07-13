import { describe, expect, it } from 'vitest';
import { buildQueue } from './queue';
import { createScheduler, type Scheduler } from './scheduler';
import type { CharCell, Judgment, Note } from '../core/types';

function tap(id: number, time: number, accent = false): Note {
  return { id, kind: 'tap', time, duration: 0, accent };
}

function harness(notes: Note[], code: string, opts?: { manualComplete?: boolean }) {
  const queue = buildQueue(code);
  const judgments: Judgment[] = [];
  const cellsSeen: CharCell[] = [];
  const strayCells: CharCell[] = [];
  let completeCount = 0;
  const scheduler = createScheduler(
    notes,
    queue.cells,
    {
      onJudgment: (j, cell) => {
        judgments.push(j);
        cellsSeen.push(cell);
      },
      onComplete: () => completeCount++,
      onStrayPress: (cell) => strayCells.push(cell),
    },
    opts,
  );
  return { queue, judgments, cellsSeen, strayCells, scheduler, completes: () => completeCount };
}

function play(s: Scheduler, key: string, tSong: number) {
  s.advanceTo(tSong);
  s.handleKey({ key, tSong, isDown: true });
}

describe('scheduler: bots', () => {
  const NOTES = [tap(0, 1), tap(1, 2), tap(2, 3)];

  it('perfect bot: all perfect, complete once', () => {
    const h = harness(NOTES, 'abc');
    play(h.scheduler, 'a', 1);
    play(h.scheduler, 'b', 2);
    play(h.scheduler, 'c', 3);
    expect(h.judgments.map((j) => j.grade)).toEqual(['perfect', 'perfect', 'perfect']);
    expect(h.judgments.map((j) => j.errorMs)).toEqual([0, 0, 0]);
    expect(h.completes()).toBe(1);
    expect(h.scheduler.complete).toBe(true);
    expect(h.cellsSeen.map((c) => c.key)).toEqual(['a', 'b', 'c']);
  });

  it('late bot (+100ms): all ok with signed error', () => {
    const h = harness(NOTES, 'abc');
    for (const [k, t] of [['a', 1.1], ['b', 2.1], ['c', 3.1]] as const) {
      play(h.scheduler, k, t);
    }
    expect(h.judgments.map((j) => j.grade)).toEqual(['ok', 'ok', 'ok']);
    expect(h.judgments[0].errorMs).toBeCloseTo(100, 6);
  });

  it('early bot (-60ms): all great', () => {
    const h = harness(NOTES, 'abc');
    for (const [k, t] of [['a', 0.94], ['b', 1.94], ['c', 2.94]] as const) {
      play(h.scheduler, k, t);
    }
    expect(h.judgments.map((j) => j.grade)).toEqual(['great', 'great', 'great']);
    expect(h.judgments[0].errorMs).toBeCloseTo(-60, 6);
  });

  it('no-input bot: advanceTo expires everything as miss with null error', () => {
    const h = harness(NOTES, 'abc');
    h.scheduler.advanceTo(10);
    expect(h.judgments.map((j) => j.grade)).toEqual(['miss', 'miss', 'miss']);
    expect(h.judgments.every((j) => j.errorMs === null)).toBe(true);
    expect(h.completes()).toBe(1);
  });

  it('chaotic bot: wrong key inside window consumes as miss', () => {
    const h = harness(NOTES, 'abc');
    play(h.scheduler, 'x', 1.02);
    expect(h.judgments).toEqual([
      expect.objectContaining({ noteId: 0, cellIndex: 0, grade: 'miss' }),
    ]);
    expect(h.judgments[0].errorMs).toBeCloseTo(20, 6);
    // next note unaffected
    play(h.scheduler, 'b', 2);
    expect(h.judgments[1].grade).toBe('perfect');
  });
});

describe('scheduler: windows and ordering', () => {
  it('ignores presses before the window opens', () => {
    const h = harness([tap(0, 1)], 'a');
    play(h.scheduler, 'a', 0.5);
    expect(h.judgments).toHaveLength(0);
    play(h.scheduler, 'a', 0.88); // window opens at 0.88
    expect(h.judgments).toHaveLength(1);
    expect(h.judgments[0].grade).toBe('ok');
  });

  it('window boundaries are inclusive', () => {
    const h = harness([tap(0, 1), tap(1, 2)], 'ab');
    play(h.scheduler, 'a', 1.12);
    expect(h.judgments[0].grade).toBe('ok');
    h.scheduler.advanceTo(2.121); // 2.120 is still hittable; 2.121 is not
    expect(h.judgments[1].grade).toBe('miss');
  });

  it('two notes 165ms apart resolve in order', () => {
    const h = harness([tap(0, 1), tap(1, 1.165)], 'ab');
    play(h.scheduler, 'a', 1.1); // +100ms on front note
    play(h.scheduler, 'b', 1.165);
    expect(h.judgments.map((j) => [j.noteId, j.grade])).toEqual([
      [0, 'ok'],
      [1, 'perfect'],
    ]);
  });

  it('second press in the same window is ignored (front already resolved)', () => {
    const h = harness([tap(0, 1), tap(1, 5)], 'ab');
    play(h.scheduler, 'a', 1);
    play(h.scheduler, 'a', 1.05); // note 1 window far away
    expect(h.judgments).toHaveLength(1);
  });

  it('keyups are ignored in phase 1', () => {
    const h = harness([tap(0, 1)], 'a');
    h.scheduler.advanceTo(1);
    h.scheduler.handleKey({ key: 'a', tSong: 1, isDown: false });
    expect(h.judgments).toHaveLength(0);
  });
});

describe('scheduler: pairing and completion', () => {
  it('more notes than cells: extra notes are inert', () => {
    const h = harness([tap(0, 1), tap(1, 2), tap(2, 3)], 'ab');
    play(h.scheduler, 'a', 1);
    play(h.scheduler, 'b', 2);
    expect(h.completes()).toBe(1);
    h.scheduler.advanceTo(10);
    expect(h.judgments).toHaveLength(2);
    expect(h.scheduler.visible(0, 10)).toHaveLength(0);
  });

  it('more cells than notes: completes when notes exhaust', () => {
    const h = harness([tap(0, 1)], 'abc');
    play(h.scheduler, 'a', 1);
    expect(h.completes()).toBe(1);
    expect(h.scheduler.nextCellIndex).toBe(1);
  });

  it('empty pairing completes on first advance', () => {
    const h = harness([], 'abc');
    h.scheduler.advanceTo(0);
    expect(h.completes()).toBe(1);
    expect(h.scheduler.complete).toBe(true);
  });

  it('nextCellIndex tracks resolved count', () => {
    const h = harness([tap(0, 1), tap(1, 2)], 'ab');
    expect(h.scheduler.nextCellIndex).toBe(0);
    play(h.scheduler, 'a', 1);
    expect(h.scheduler.nextCellIndex).toBe(1);
    h.scheduler.advanceTo(10);
    expect(h.scheduler.nextCellIndex).toBe(2);
  });
});

describe('scheduler: appendPairs()', () => {
  it('appends mid-run and preserves note/cell pairing and timing windows across the seam', () => {
    const h = harness([tap(0, 1), tap(1, 2)], 'ab', { manualComplete: true });
    const appendedQueue = buildQueue('cd');
    const appendedCells = appendedQueue.cells.map((cell) => ({
      ...cell,
      index: cell.index + 2,
      offset: cell.offset + 2,
      endOffset: cell.endOffset + 2,
    }));

    play(h.scheduler, 'a', 1);
    h.scheduler.appendPairs([tap(2, 3), tap(3, 4)], appendedCells);

    expect(h.scheduler.visible(1.5, 3.5).map(({ note, cell }) => [note.id, cell.index, cell.key]))
      .toEqual([
        [1, 1, 'b'],
        [2, 2, 'c'],
      ]);
    play(h.scheduler, 'b', 2);
    play(h.scheduler, 'c', 2.88); // Inclusive early edge of the appended note's window.
    play(h.scheduler, 'd', 4.121); // Just beyond the appended note's late edge.

    expect(h.judgments.map((j) => [j.noteId, j.cellIndex, j.grade])).toEqual([
      [0, 0, 'perfect'],
      [1, 1, 'perfect'],
      [2, 2, 'ok'],
      [3, 3, 'miss'],
    ]);
    expect(h.scheduler.nextCellIndex).toBe(4);
    expect(h.scheduler.exhausted).toBe(true);
  });

  it('manual completion never auto-fires and exhaustion returns to false after growth', () => {
    const h = harness([tap(0, 1)], 'a', { manualComplete: true });
    const nextCell = { ...buildQueue('b').cells[0], index: 1, offset: 1, endOffset: 2 };

    expect(h.scheduler.exhausted).toBe(false);
    play(h.scheduler, 'a', 1);
    expect(h.scheduler.exhausted).toBe(true);
    expect(h.scheduler.complete).toBe(false);
    expect(h.completes()).toBe(0);

    h.scheduler.advanceTo(10);
    expect(h.completes()).toBe(0);
    h.scheduler.appendPairs([tap(1, 11)], [nextCell]);
    expect(h.scheduler.exhausted).toBe(false);

    play(h.scheduler, 'b', 11);
    expect(h.scheduler.exhausted).toBe(true);
    expect(h.scheduler.complete).toBe(false);
    expect(h.completes()).toBe(0);
  });

  it('keeps legacy automatic completion when options are absent', () => {
    const h = harness([tap(0, 1)], 'a');

    play(h.scheduler, 'a', 1);

    expect(h.scheduler.exhausted).toBe(true);
    expect(h.scheduler.complete).toBe(true);
    expect(h.completes()).toBe(1);
  });

  it('rejects invalid appends atomically', () => {
    const h = harness([tap(0, 1)], 'a', { manualComplete: true });
    const cell = { ...buildQueue('b').cells[0], index: 1, offset: 1, endOffset: 2 };

    expect(() => h.scheduler.appendPairs([tap(1, 2)], [])).toThrow(/same length/);
    expect(() => h.scheduler.appendPairs([tap(2, 2)], [cell])).toThrow(/id/);
    expect(() => h.scheduler.appendPairs([tap(1, 1)], [cell])).toThrow(/future/);
    expect(() => h.scheduler.appendPairs([tap(1, Number.NaN)], [cell])).toThrow(/finite/);
    expect(() =>
      h.scheduler.appendPairs(
        [tap(1, 3), tap(2, 2)],
        [cell, { ...cell, index: 2, offset: 2, endOffset: 3 }],
      ),
    ).toThrow(/sorted/);
    expect(() => h.scheduler.appendPairs([tap(1, 2)], [{ ...cell, index: 2 }])).toThrow(
      /cell.*index/,
    );

    expect(h.scheduler.visible(0, 10).map((view) => view.note.id)).toEqual([0]);
    expect(h.scheduler.nextCellIndex).toBe(0);
  });

  it('validates note times even when the scheduler starts empty', () => {
    const h = harness([], '', { manualComplete: true });
    const cell = buildQueue('a').cells[0];

    expect(() => h.scheduler.appendPairs([tap(0, -1)], [cell])).toThrow(/negative/);
    expect(h.scheduler.exhausted).toBe(true);
  });
});

describe('scheduler: visible()', () => {
  it('returns unresolved playable notes in range with their cells', () => {
    const h = harness([tap(0, 1), tap(1, 2), tap(2, 3)], 'abc');
    const views = h.scheduler.visible(0.5, 2.5);
    expect(views.map((v) => v.note.id)).toEqual([0, 1]);
    expect(views.map((v) => v.cell.key)).toEqual(['a', 'b']);
    play(h.scheduler, 'a', 1);
    expect(h.scheduler.visible(0.5, 2.5).map((v) => v.note.id)).toEqual([1]);
  });

  it('accent flag rides along for the overlay', () => {
    const h = harness([tap(0, 1, true)], 'a');
    expect(h.scheduler.visible(0, 2)[0].note.accent).toBe(true);
  });

  it('non-monotonic ranges still see unresolved earlier notes', () => {
    const h = harness([tap(0, 1), tap(1, 2), tap(2, 3)], 'abc');
    expect(h.scheduler.visible(2.5, 3.5).map((v) => v.note.id)).toEqual([2]);
    // Query moves backward: note at 1 is still unresolved and must reappear.
    expect(h.scheduler.visible(0.5, 1.5).map((v) => v.note.id)).toEqual([0]);
  });
});

describe('scheduler: non-finite time robustness', () => {
  it('handleKey with NaN tSong produces no judgment', () => {
    const h = harness([tap(0, 1)], 'a');
    h.scheduler.handleKey({ key: 'a', tSong: NaN, isDown: true });
    expect(h.judgments).toHaveLength(0);
    // Note is still hittable afterwards.
    play(h.scheduler, 'a', 1);
    expect(h.judgments.map((j) => j.grade)).toEqual(['perfect']);
  });

  it('advanceTo(NaN) produces no judgments and no completion', () => {
    const h = harness([tap(0, 1)], 'a');
    h.scheduler.advanceTo(NaN);
    expect(h.judgments).toHaveLength(0);
    expect(h.completes()).toBe(0);
    expect(h.scheduler.complete).toBe(false);
  });
});

function hold(id: number, time: number, duration: number): Note {
  return { id, kind: 'hold', time, duration, accent: false };
}

function release(s: Scheduler, key: string, tSong: number): void {
  s.advanceTo(tSong);
  s.handleKey({ key, tSong, isDown: false });
}

describe('scheduler: hold notes', () => {
  it('grades a perfect press and on-time release as perfect', () => {
    const h = harness([hold(0, 1, 1)], 'a');
    play(h.scheduler, 'a', 1);
    expect(h.judgments).toHaveLength(0);
    expect(h.scheduler.nextCellIndex).toBe(0);

    release(h.scheduler, 'a', 2);

    expect(h.judgments).toEqual([
      expect.objectContaining({ noteId: 0, cellIndex: 0, grade: 'perfect', errorMs: 0 }),
    ]);
    expect(h.scheduler.nextCellIndex).toBe(1);
  });

  it('preserves a great press grade after an on-time release', () => {
    const h = harness([hold(0, 1, 1)], 'a');
    play(h.scheduler, 'a', 1.06);
    release(h.scheduler, 'a', 2);

    expect(h.judgments).toEqual([
      expect.objectContaining({ grade: 'great', errorMs: 0 }),
    ]);
  });

  it('caps a perfect press at ok when released at 50% of the hold', () => {
    const h = harness([hold(0, 1, 1)], 'a');
    play(h.scheduler, 'a', 1);
    release(h.scheduler, 'a', 1.5);

    expect(h.judgments).toEqual([
      expect.objectContaining({ grade: 'ok', errorMs: -500 }),
    ]);
  });

  it('misses when released before 50% of the hold', () => {
    const h = harness([hold(0, 1, 1)], 'a');
    play(h.scheduler, 'a', 1);
    release(h.scheduler, 'a', 1.49);

    expect(h.judgments).toEqual([
      expect.objectContaining({ grade: 'miss', errorMs: -510 }),
    ]);
  });

  it('caps a non-perfect press at ok on an early release (min ordering pinned)', () => {
    // press +60ms => great; early release at 60% => releaseQuality ok;
    // final grade must be min(great, ok) = ok, never the press grade.
    const h = harness([hold(0, 1, 1)], 'a');
    play(h.scheduler, 'a', 1.06);
    release(h.scheduler, 'a', 1.6);

    expect(h.judgments).toEqual([
      expect.objectContaining({ grade: 'ok', errorMs: -400 }),
    ]);
  });

  it('auto-resolves a hold kept past its end window with the press grade', () => {
    const h = harness([hold(0, 1, 1)], 'a');
    play(h.scheduler, 'a', 1.06);

    h.scheduler.advanceTo(3);

    expect(h.judgments).toEqual([
      expect.objectContaining({ grade: 'great', errorMs: null }),
    ]);
  });

  it('expires an unpressed hold start as a miss with null error', () => {
    const h = harness([hold(0, 1, 1)], 'a');

    h.scheduler.advanceTo(2);

    expect(h.judgments).toEqual([
      expect.objectContaining({ grade: 'miss', errorMs: null }),
    ]);
  });

  it('resolves a wrong key at hold start as a miss', () => {
    const h = harness([hold(0, 1, 1)], 'a');

    play(h.scheduler, 'x', 1.02);

    expect(h.judgments).toEqual([
      expect.objectContaining({ grade: 'miss', errorMs: 20 }),
    ]);
  });

  it('ignores a different keyup while held', () => {
    const h = harness([hold(0, 1, 1)], 'a');
    play(h.scheduler, 'a', 1);

    release(h.scheduler, 'b', 2);
    expect(h.judgments).toHaveLength(0);
    expect(h.scheduler.nextCellIndex).toBe(0);

    release(h.scheduler, 'a', 2);
    expect(h.judgments.map((j) => j.grade)).toEqual(['perfect']);
  });

  it('accepts a shifted-hold release after Shift is lifted (base-key match)', () => {
    // Hold on '{'; player releases having lifted Shift first, so the keyup
    // reports '['. Same physical key -> the on-time release still grades.
    const h = harness([hold(0, 1, 1)], '{');
    play(h.scheduler, '{', 1);
    release(h.scheduler, '[', 2);
    expect(h.judgments).toEqual([
      expect.objectContaining({ grade: 'perfect', errorMs: 0 }),
    ]);
  });

  it('grades an early shifted-hold release by timing, not the press grade (audit regression)', () => {
    // Perfect press of '{'; early release at 30% held with Shift already up
    // (keyup '['). Must downgrade to miss instead of auto-resolving 'perfect'.
    const h = harness([hold(0, 1, 1)], '{');
    play(h.scheduler, '{', 1);
    release(h.scheduler, '[', 1.3);
    expect(h.judgments).toEqual([expect.objectContaining({ grade: 'miss' })]);
  });

  it('accepts a letter-case-changed hold release (CapsLock/Shift edge)', () => {
    const h = harness([hold(0, 1, 1)], 'A');
    play(h.scheduler, 'A', 1);
    release(h.scheduler, 'a', 2);
    expect(h.judgments).toEqual([expect.objectContaining({ grade: 'perfect' })]);
  });

  it('still ignores an unrelated keyup for a shifted hold', () => {
    const h = harness([hold(0, 1, 1)], '{');
    play(h.scheduler, '{', 1);
    release(h.scheduler, ']', 2); // base ']' !== base '[' -> not the hold's key
    expect(h.judgments).toHaveLength(0);
    release(h.scheduler, '[', 2);
    expect(h.judgments.map((j) => j.grade)).toEqual(['perfect']);
  });

  it("reports phase 'held' for a held front note even after its start time", () => {
    const h = harness([hold(0, 1, 1)], 'a');
    play(h.scheduler, 'a', 1);

    const views = h.scheduler.visible(1.5, 2.5);

    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({
      note: { id: 0 },
      cell: { key: 'a' },
      phase: 'held',
    });
  });

  it('fires onHoldStart exactly once with the hold note and its paired cell', () => {
    const note = hold(7, 1, 1);
    const queue = buildQueue('a');
    const starts: Array<{ note: Note; cell: CharCell }> = [];
    const scheduler = createScheduler([note], queue.cells, {
      onJudgment: () => undefined,
      onComplete: () => undefined,
      onHoldStart: (startedNote, cell) => starts.push({ note: startedNote, cell }),
    });

    scheduler.handleKey({ key: 'a', tSong: 1, isDown: true });
    scheduler.handleKey({ key: 'a', tSong: 1.1, isDown: true });
    scheduler.handleKey({ key: 'b', tSong: 1.2, isDown: false });

    expect(starts).toEqual([{ note, cell: queue.cells[0] }]);
  });

  it('keeps tap-only charts compatible when onHoldStart is omitted', () => {
    const h = harness([tap(0, 1), tap(1, 2)], 'ab');

    play(h.scheduler, 'a', 1);
    release(h.scheduler, 'a', 1.1);
    play(h.scheduler, 'b', 2.06);

    expect(h.judgments.map((j) => [j.grade, j.errorMs])).toEqual([
      ['perfect', 0],
      ['great', 60],
    ]);
    expect(h.completes()).toBe(1);
  });
});

describe('scheduler: hopAt (map-timeline hop for the ball)', () => {
  const NOTES = [tap(0, 1), tap(1, 2), tap(2, 3.5)];

  it('walks the timeline: before first, between pairs, after last', () => {
    const h = harness(NOTES, 'abc');
    expect(h.scheduler.hopAt(0.2)).toEqual({
      from: null,
      to: expect.objectContaining({ note: NOTES[0] }),
    });
    const mid = h.scheduler.hopAt(1.5);
    expect(mid.from?.note.id).toBe(0);
    expect(mid.from?.cell.key).toBe('a');
    expect(mid.to?.note.id).toBe(1);
    // Exactly on a note time: that note is `from`.
    expect(h.scheduler.hopAt(2).from?.note.id).toBe(1);
    expect(h.scheduler.hopAt(9).from?.note.id).toBe(2);
    expect(h.scheduler.hopAt(9).to).toBeNull();
  });

  it('is resolution-independent: resolved notes still anchor the hop', () => {
    const h = harness(NOTES, 'abc');
    play(h.scheduler, 'a', 1);
    play(h.scheduler, 'b', 2);
    const hop = h.scheduler.hopAt(2.2);
    expect(hop.from?.note.id).toBe(1);
    expect(hop.to?.note.id).toBe(2);
  });

  it('keeps a hold as `from` for its whole duration and returns empty-chart nulls', () => {
    const hold: Note = { id: 0, kind: 'hold', time: 1, duration: 1, accent: false };
    const h = harness([hold, tap(1, 3)], 'ab');
    expect(h.scheduler.hopAt(1.5).from?.note.kind).toBe('hold');
    expect(h.scheduler.hopAt(2.5).from?.note.id).toBe(0);
    expect(h.scheduler.hopAt(2.5).to?.note.id).toBe(1);

    const empty = harness([], '');
    expect(empty.scheduler.hopAt(1)).toEqual({ from: null, to: null });
    expect(h.scheduler.hopAt(Number.NaN)).toEqual({ from: null, to: null });
  });

  it('sees appended pairs on the extended timeline', () => {
    const h = harness([tap(0, 1)], 'ab', { manualComplete: true });
    const cellB: CharCell = { ...h.queue.cells[1] };
    h.scheduler.appendPairs([tap(1, 5)], [cellB]);
    expect(h.scheduler.hopAt(3).to?.note.id).toBe(1);
  });
});

describe('scheduler: stray presses (too early)', () => {
  it('fires onStrayPress for a pre-window press, judging and consuming nothing', () => {
    const h = harness([tap(0, 2)], 'a');
    play(h.scheduler, 'a', 0.5); // window opens at 2 - WINDOW; 0.5 is way early
    expect(h.strayCells.map((c) => c.key)).toEqual(['a']);
    expect(h.judgments).toHaveLength(0);
    expect(h.scheduler.nextCellIndex).toBe(0);
    // The note is still hittable at its time.
    play(h.scheduler, 'a', 2);
    expect(h.judgments.map((j) => j.grade)).toEqual(['perfect']);
  });

  it('does not fire for in-window presses, keyups, or an exhausted chart', () => {
    const h = harness([tap(0, 1)], 'a');
    h.scheduler.handleKey({ key: 'a', tSong: 0.5, isDown: false }); // keyup: ignored
    play(h.scheduler, 'a', 1);
    play(h.scheduler, 'a', 1.2); // chart already complete
    expect(h.strayCells).toHaveLength(0);
    expect(h.judgments).toHaveLength(1);
  });
});
