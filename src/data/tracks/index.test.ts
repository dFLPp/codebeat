import { describe, expect, it } from 'vitest';
import { DEFAULT_GRID } from '../../analysis/groove';
import { BUNDLED_TRACKS, getBundledBeatmap, hasBundledBeatmap } from './index';

const DIFFICULTIES = ['easy', 'normal', 'hard'] as const;

/**
 * The bundled library's integrity contract. `registry-meta.json` is generated
 * (scripts/generate-tracks.test.ts) and the charts are generated with it — but
 * they are also COMMITTED, so nothing at runtime re-derives them and nothing
 * catches them drifting out of sync with the code that reads them. These tests
 * are that check.
 */
describe('bundled track registry', () => {
  it('ships every track with a measured groove grid', () => {
    // Not cosmetic: TrackMeta.grid is what the chart editor snaps to, and what
    // the notes were laid out on. A registry entry without one would silently
    // fall back to half-beats in the editor and drag a player's triplet taps
    // 83ms onto positions the music never plays.
    for (const track of BUNDLED_TRACKS) {
      expect(track.grid, `${track.id} has no grid`).toBeDefined();
      expect(track.grid.length, `${track.id} grid is empty`).toBeGreaterThanOrEqual(2);
      expect(track.grid[0], `${track.id} grid must start at the beat`).toBe(0);
      // Ascending, inside one beat, no duplicates.
      for (let i = 1; i < track.grid.length; i++) {
        expect(track.grid[i]).toBeGreaterThan(track.grid[i - 1]);
        expect(track.grid[i]).toBeLessThan(1);
      }
    }
  });

  it('has a plausible tempo and duration for every track', () => {
    for (const track of BUNDLED_TRACKS) {
      expect(track.bpm, track.id).toBeGreaterThan(40);
      expect(track.bpm, track.id).toBeLessThan(260);
      expect(track.durationSec, track.id).toBeGreaterThan(20);
      expect(track.gridOffset, track.id).toBeGreaterThanOrEqual(0);
    }
  });

  it('lands every bundled note ON that track’s declared grid', () => {
    // The end-to-end invariant of the whole groove rebuild: whatever grid a
    // track declares, its shipped charts sit on it. A note off the grid it was
    // supposedly generated on means the registry and the charts came from
    // different runs — the exact failure a committed, generated corpus invites.
    for (const track of BUNDLED_TRACKS) {
      const beat = 60 / track.bpm;
      for (const difficulty of DIFFICULTIES) {
        if (!hasBundledBeatmap(track.id, difficulty)) continue;
        const { notes } = getBundledBeatmap(track.id, difficulty);
        let worstMs = 0;
        for (const note of notes) {
          const phase = (((note.time - track.gridOffset) / beat) % 1 + 1) % 1;
          const err = Math.min(
            ...track.grid.map((f) => {
              const d = Math.abs(phase - f);
              return Math.min(d, 1 - d);
            }),
          );
          worstMs = Math.max(worstMs, err * beat * 1000);
        }
        // 1ms of JSON rounding, and nothing more.
        expect(worstMs, `${track.id}/${difficulty} strays from its grid`).toBeLessThan(2);
      }
    }
  });

  it('nests the tiers: every easy note is in normal, every normal note in hard', () => {
    // The mania ladder law, asserted on the SHIPPED corpus rather than only in
    // the generator's unit tests — a hold in hard may swallow a normal note, so
    // a note covered by a hold span counts as kept.
    for (const track of BUNDLED_TRACKS) {
      if (!DIFFICULTIES.every((d) => hasBundledBeatmap(track.id, d))) continue;
      const notesOf = (d: (typeof DIFFICULTIES)[number]) =>
        getBundledBeatmap(track.id, d).notes;
      const covered = (
        t: number,
        outer: ReturnType<typeof notesOf>,
      ): boolean =>
        outer.some(
          (n) =>
            Math.abs(n.time - t) < 1e-6 ||
            (n.duration > 0 && t > n.time && t <= n.time + n.duration + 0.3),
        );
      const normal = notesOf('normal');
      const hard = notesOf('hard');
      for (const note of notesOf('easy')) {
        expect(covered(note.time, normal), `${track.id}: easy ${note.time} not in normal`).toBe(
          true,
        );
      }
      for (const note of normal) {
        expect(covered(note.time, hard), `${track.id}: normal ${note.time} not in hard`).toBe(true);
      }
    }
  });

  it('makes hard genuinely harder than normal across the generated library', () => {
    // The complaint this whole grammar exists to answer: hard used to be a
    // near-clone of normal (8341 vs 8346 notes library-wide, identical note
    // counts on 18 of 32 tracks). Tiers that do not differ are not tiers.
    //
    // `edm-detection-mode` is excluded: its charts are HAND-authored, not
    // generator output, and its hard is a note-for-note copy of its normal (204
    // each) — the same wart, in the one place this grammar cannot reach.
    let identical = 0;
    let hardTotal = 0;
    let normalTotal = 0;
    for (const track of BUNDLED_TRACKS) {
      if (track.id === 'edm-detection-mode') continue;
      if (!hasBundledBeatmap(track.id, 'hard') || !hasBundledBeatmap(track.id, 'normal')) continue;
      const hard = getBundledBeatmap(track.id, 'hard').notes;
      const normal = getBundledBeatmap(track.id, 'normal').notes;
      hardTotal += hard.length;
      normalTotal += normal.length;
      if (hard.length === normal.length) identical++;
    }
    expect(hardTotal).toBeGreaterThan(normalTotal * 1.2);
    // The remaining few are tracks whose music genuinely plays only on the
    // beat: hard has nothing further to say, and inventing notes to fill a
    // difficulty quota is exactly what this grammar refuses to do.
    expect(identical).toBeLessThanOrEqual(4);
  });

  it('falls back to the pulse only where a groove was genuinely unmeasurable', () => {
    // A library where every track "measured" as the default grid would mean the
    // measurement is doing nothing. Real music divides its beat in more than one
    // way, and the corpus should show it.
    const nonDefault = BUNDLED_TRACKS.filter(
      (t) =>
        t.grid.length !== DEFAULT_GRID.length ||
        t.grid.some((f, i) => Math.abs(f - DEFAULT_GRID[i]) > 0.02),
    );
    expect(nonDefault.length).toBeGreaterThan(BUNDLED_TRACKS.length * 0.2);
  });
});
