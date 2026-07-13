import { describe, expect, it } from 'vitest';
import {
  buildPracticeBeatmap,
  buildPracticeSnippet,
  buildPracticeTrackMeta,
  buildPracticeWav,
  PRACTICE_CONFIG,
  PRACTICE_GRID_OFFSET,
  practiceDurationSec,
  practiceNoteCount,
  practiceNoteInterval,
  PRACTICE_LINE_CHARS,
} from './practice';
import { buildQueue } from './queue';
import type { Difficulty } from '../core/types';

const DIFFICULTIES: Difficulty[] = ['easy', 'normal', 'hard'];

describe('practice mode content', () => {
  it('note count exactly matches the snippet queue cell count (1:1 pairing, no drops)', () => {
    const queue = buildQueue(buildPracticeSnippet().code);
    expect(queue.cells.length).toBe(practiceNoteCount());
    for (const d of DIFFICULTIES) {
      expect(buildPracticeBeatmap(d).notes).toHaveLength(practiceNoteCount());
    }
  });

  it('each line repeats its own letter (cycling home row) — plus Enter seams', () => {
    const queue = buildQueue(buildPracticeSnippet().code);
    for (const cell of queue.cells) {
      const expected = cell.isEnter ? 'Enter' : PRACTICE_LINE_CHARS[cell.line];
      expect(cell.key).toBe(expected);
      expect(cell.needsShift).toBe(false);
    }
    // Every line brings a fresh letter relative to its neighbor.
    for (let line = 1; line < PRACTICE_LINE_CHARS.length; line++) {
      expect(PRACTICE_LINE_CHARS[line]).not.toBe(PRACTICE_LINE_CHARS[line - 1]);
    }
    // Line breaks are part of the drill: one Enter per line seam.
    expect(queue.cells.filter((c) => c.isEnter)).toHaveLength(11);
  });

  it.each(DIFFICULTIES)('%s: notes ride the metronome grid, downbeats accented', (d) => {
    const interval = practiceNoteInterval(d);
    const bar = 4 * PRACTICE_CONFIG[d].notesPerBeat;
    const { notes } = buildPracticeBeatmap(d);
    for (const [i, note] of notes.entries()) {
      expect(note.time).toBeCloseTo(PRACTICE_GRID_OFFSET + i * interval, 3);
      expect(note.accent).toBe(i % bar === 0);
      expect(note.kind).toBe('tap');
    }
  });

  it('the difficulty ladder actually gets faster: easy > normal > hard interval', () => {
    expect(practiceNoteInterval('easy')).toBeGreaterThan(practiceNoteInterval('normal'));
    expect(practiceNoteInterval('normal')).toBeGreaterThan(practiceNoteInterval('hard'));
    // Hard is an eighth-note stream on the normal grid, not just a faster beat.
    expect(practiceNoteInterval('hard')).toBeCloseTo(practiceNoteInterval('normal') / 2, 10);
  });

  it.each(DIFFICULTIES)('%s: track meta and audio agree on tempo, grid, duration', (d) => {
    const meta = buildPracticeTrackMeta(d);
    expect(meta.bpm).toBe(PRACTICE_CONFIG[d].bpm);
    expect(meta.gridOffset).toBe(PRACTICE_GRID_OFFSET);
    expect(meta.durationSec).toBe(practiceDurationSec(d));
    const lastNote = buildPracticeBeatmap(d).notes.at(-1)!;
    expect(meta.durationSec).toBeGreaterThan(lastNote.time + 1);
  });

  it('renders a well-formed mono 16-bit 44.1kHz WAV of the right length', async () => {
    const blob = buildPracticeWav('normal');
    expect(blob.type).toBe('audio/wav');
    const bytes = new DataView(await blob.arrayBuffer());
    const ascii = (off: number, len: number) =>
      Array.from({ length: len }, (_, i) => String.fromCharCode(bytes.getUint8(off + i))).join('');
    expect(ascii(0, 4)).toBe('RIFF');
    expect(ascii(8, 4)).toBe('WAVE');
    expect(bytes.getUint16(22, true)).toBe(1); // mono
    expect(bytes.getUint32(24, true)).toBe(44100);
    const dataSize = bytes.getUint32(40, true);
    expect(dataSize).toBe(Math.ceil(practiceDurationSec('normal') * 44100) * 2);
    expect(blob.size).toBe(44 + dataSize);
    // Audible click at the first beat, silence before the grid offset.
    const sampleAt = (sec: number) =>
      bytes.getInt16(44 + Math.floor(sec * 44100 + 0.005 * 44100) * 2, true);
    expect(Math.abs(sampleAt(PRACTICE_GRID_OFFSET))).toBeGreaterThan(1000);
    expect(Math.abs(sampleAt(0.2))).toBe(0);
  });

  it('hard: a click sounds on the off-beat eighth too', async () => {
    const blob = buildPracticeWav('hard');
    const bytes = new DataView(await blob.arrayBuffer());
    const sampleAt = (sec: number) =>
      bytes.getInt16(44 + Math.floor(sec * 44100 + 0.005 * 44100) * 2, true);
    const offBeat = PRACTICE_GRID_OFFSET + practiceNoteInterval('hard');
    expect(Math.abs(sampleAt(offBeat))).toBeGreaterThan(500);
  });
});
