import { describe, expect, it } from 'vitest';
import userTrack from '../data/fixtures/usertrack-base-geninput.json';
import { parseBeatmap } from '../data/tracks/loader';
import {
  DENSITY_CAP,
  MIN_GAP_SEC,
  generateNotes,
  type GenerateInput,
  type RawNote,
} from './generate';

/** Build a constant-RMS 0.5s-block energy curve spanning `durationSec`. */
function constEnergy(durationSec: number, rms: number): Array<{ t: number; rms: number }> {
  const out: Array<{ t: number; rms: number }> = [];
  for (let t = 0; t + 0.5 <= durationSec + 1e-9; t += 0.5) {
    out.push({ t: +t.toFixed(2), rms });
  }
  return out;
}

/** Onsets on every beat (a steady kick), strength 1. */
function beatOnsets(durationSec: number, beat: number, phase = 0) {
  const out: Array<{ t: number; s: number }> = [];
  for (let t = phase; t < durationSec; t += beat) out.push({ t: +t.toFixed(3), s: 1 });
  return out;
}

/** Onsets at every position of `grid`, every beat — music that plays its groove. */
function gridOnsets(durationSec: number, beat: number, grid: readonly number[], phase = 0) {
  const out: Array<{ t: number; s: number }> = [];
  for (let b = 0; phase + b * beat < durationSec; b++) {
    for (const f of grid) {
      const t = phase + (b + f) * beat;
      if (t < durationSec) out.push({ t: +t.toFixed(3), s: 1 });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Where each note sits inside its beat, as a fraction of the beat. */
function beatPhases(notes: RawNote[], bpm: number, gridOffset: number): number[] {
  const beat = 60 / bpm;
  return notes.map((n) => {
    const p = ((n.t - gridOffset) / beat) % 1;
    const wrapped = p < 0 ? p + 1 : p;
    // A note a hair under the next beat is at phase ~0, not ~1.
    return wrapped > 0.999 ? wrapped - 1 : wrapped;
  });
}

/** Distance from `phase` to the nearest position of `grid` (circular). */
function offGrid(phase: number, grid: readonly number[]): number {
  return Math.min(
    ...grid.map((f) => {
      const d = Math.abs(phase - f) % 1;
      return d > 0.5 ? 1 - d : d;
    }),
  );
}

/** Max note count over every note-anchored [t, t+1) sliding window. */
function maxWindowCount(notes: Array<{ t: number }>): number {
  let max = 0;
  for (const a of notes) {
    const c = notes.filter((n) => n.t >= a.t && n.t < a.t + 1).length;
    if (c > max) max = c;
  }
  return max;
}

const times = (notes: Array<{ t: number }>): number[] => notes.map((n) => n.t);

// bpm 120 -> beat 0.5s, half 0.25s. 20s of steady kick over uniform energy.
const BASE: GenerateInput = {
  bpm: 120,
  gridOffset: 0,
  durationSec: 20,
  energy: constEnergy(20, 1),
  onsets: beatOnsets(20, 0.5),
};

describe('generateNotes — pulse grammar placement', () => {
  it('normal is every beat, phase-locked, nothing else (after the 1.5s on-ramp)', () => {
    const notes = generateNotes(BASE, 'normal');
    const expected: number[] = [];
    for (let t = 1.5; t <= 19 + 1e-9; t += 0.5) expected.push(+t.toFixed(3));
    expect(times(notes)).toEqual(expected);
  });

  it('easy is every 2nd beat — a strict subset of normal', () => {
    const easy = times(generateNotes(BASE, 'easy'));
    const normal = times(generateNotes(BASE, 'normal'));
    for (let i = 1; i < easy.length; i++) {
      expect(+(easy[i] - easy[i - 1]).toFixed(3)).toBeCloseTo(1.0, 3);
    }
    for (const t of easy) expect(normal).toContain(t);
  });

  it('never charts the on-ramp regardless of difficulty', () => {
    for (const difficulty of ['easy', 'normal', 'hard'] as const) {
      expect(generateNotes(BASE, difficulty)[0].t).toBeGreaterThanOrEqual(1.5);
    }
  });

  it('hard contains normal and adds bar-end 8th fills at rising transitions', () => {
    // Quiet first 8s, loud after: one rising transition at the 8s bar line.
    // The input plays beats only, so patterns cannot include off-beats —
    // every odd-slot note hard emits must be a transition fill.
    const energy = constEnergy(20, 1).map((e) => (e.t < 8 ? { ...e, rms: 0.55 } : e));
    const input: GenerateInput = { ...BASE, energy };
    const hard = times(generateNotes(input, 'hard'));
    const normal = times(generateNotes(input, 'normal'));

    // Hard may be denser than normal everywhere (bigger pattern), but it must
    // CONTAIN normal — the mania ladder law.
    for (const t of normal) expect(hard).toContain(t);

    // Fills exist, and only inside the two beats before the 8s boundary.
    const fills = hard.filter((t) => Math.round(t / 0.25) % 2 === 1);
    expect(fills.length).toBeGreaterThan(0);
    for (const t of fills) {
      expect(t).toBeGreaterThanOrEqual(7);
      expect(t).toBeLessThan(8);
    }
  });

  it('every note of every difficulty sits exactly on the half-beat grid', () => {
    for (const difficulty of ['easy', 'normal', 'hard'] as const) {
      for (const note of generateNotes(BASE, difficulty)) {
        const slots = note.t / 0.25;
        expect(Math.abs(slots - Math.round(slots))).toBeLessThan(1e-6);
        // Off-beat slots exist only as hard's transition fills; BASE has no
        // transitions, so everything here is on the beat.
        expect(Math.round(slots) % 2).toBe(0);
      }
    }
  });

  it('accents exactly the downbeats', () => {
    for (const note of generateNotes(BASE, 'normal')) {
      expect(!!note.accent).toBe(Math.round(note.t / 0.25) % 8 === 0);
    }
  });
});

describe('generateNotes — activity gates', () => {
  it('rests where the music rests (quiet outro stays unchartered)', () => {
    const energy = constEnergy(20, 1).map((e) => (e.t >= 12 ? { ...e, rms: 0.05 } : e));
    const onsets = beatOnsets(12, 0.5);
    const notes = generateNotes({ ...BASE, energy, onsets }, 'hard');
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.at(-1)!.t).toBeLessThan(12.5);
  });

  it('does not chart loud but rhythm-free passages (pad intro)', () => {
    // Energy everywhere, onsets only after 10s.
    const onsets = beatOnsets(20, 0.5, 10);
    const notes = generateNotes({ ...BASE, onsets }, 'normal');
    expect(notes[0].t).toBeGreaterThanOrEqual(8); // 10s minus the rhythm window
  });

  it('drive-less bars rest: events exist but nothing sounds on the grid', () => {
    // Bars 2-3 (4-8s) have plenty of events, all ~110ms off every beat AND
    // off-beat — a melodic wash. Rhythm/energy gates pass; support must not.
    const onsets = [
      ...beatOnsets(4, 0.5),
      ...beatOnsets(8, 0.5, 4.11).filter((o) => o.t < 8),
      ...beatOnsets(20, 0.5, 8),
    ];
    const notes = times(generateNotes({ ...BASE, onsets }, 'normal'));
    expect(notes.some((t) => t >= 4.2 && t < 7.8)).toBe(false);
    // The pulse resumes when support returns.
    expect(notes.some((t) => t >= 8 && t < 10)).toBe(true);
  });

  it('off-beat groove bars keep the pulse (the reference-track guard case)', () => {
    // Bars 2-3 carry ONLY off-beat events (bass on the "and"s) — the pulse is
    // implied and players tap through it, so the chart must too.
    const onsets = [
      ...beatOnsets(4, 0.5),
      ...beatOnsets(8, 0.5, 4.25).filter((o) => o.t < 8),
      ...beatOnsets(20, 0.5, 8),
    ];
    const notes = times(generateNotes({ ...BASE, onsets }, 'normal'));
    expect(notes.some((t) => t >= 4.4 && t < 7.6)).toBe(true);
  });

  it('prefers bandOnsets over full-band onsets for support when provided', () => {
    // Full-band picker "starved": no full onsets in bars 2-3, but the low
    // band heard the kicks — support must come from the bands.
    const onsets = [...beatOnsets(4, 0.5), ...beatOnsets(20, 0.5, 8)];
    const bandOnsets = {
      low: beatOnsets(20, 0.5),
      mid: [],
      high: [],
    };
    const gated = times(generateNotes({ ...BASE, onsets }, 'normal'));
    const banded = times(generateNotes({ ...BASE, onsets, bandOnsets }, 'normal'));
    expect(gated.some((t) => t >= 4.4 && t < 7.6)).toBe(false);
    expect(banded.some((t) => t >= 4.4 && t < 7.6)).toBe(true);
  });

  it('returns [] for empty onsets or a broken bpm', () => {
    expect(generateNotes({ ...BASE, onsets: [] }, 'easy')).toEqual([]);
    expect(generateNotes({ ...BASE, bpm: 0 }, 'easy')).toEqual([]);
    expect(generateNotes({ ...BASE, bpm: Number.NaN }, 'hard')).toEqual([]);
  });
});

describe('generateNotes — density ceilings at extreme tempos', () => {
  it('respects every cap even at 200 BPM via stride fallbacks', () => {
    const beat = 60 / 200;
    const input: GenerateInput = {
      bpm: 200,
      gridOffset: 0,
      durationSec: 30,
      energy: constEnergy(30, 1),
      onsets: beatOnsets(30, beat),
    };
    for (const difficulty of ['easy', 'normal', 'hard'] as const) {
      const notes = generateNotes(input, difficulty);
      expect(notes.length).toBeGreaterThan(0);
      expect(maxWindowCount(notes)).toBeLessThanOrEqual(DENSITY_CAP[difficulty]);
    }
  });
});

describe('generateNotes — holds (hard only)', () => {
  it('emits a hold across a sustained gap and never overlaps the next note', () => {
    // Active bars 0-4s and 6-10s; the 4-6s span stays above the HOLD
    // threshold (0.35x median) but below the REST threshold (0.45x), so no
    // notes chart inside the gap while a hold may span it.
    const onsets = [...beatOnsets(3.9, 0.5), ...beatOnsets(12, 0.5, 6)];
    const gappedEnergy = constEnergy(12, 1).map((e) =>
      e.t >= 4 && e.t < 6 ? { ...e, rms: 0.4 } : e,
    );
    const notes = generateNotes(
      { ...BASE, durationSec: 12, energy: gappedEnergy, onsets },
      'hard',
    );
    const holder = notes.filter((n) => (n.d ?? 0) > 0);
    for (const h of holder) {
      const next = notes.find((n) => n.t > h.t);
      if (next) expect(next.t).toBeGreaterThanOrEqual(h.t + h.d! + 0.2);
    }
    // The full chart parses under the loader's overlap rules.
    expect(() =>
      parseBeatmap({ trackId: 'synthetic', difficulty: 'hard', notes }),
    ).not.toThrow();
  });

  it('hard sustains into a breakdown, and the hold never deletes a note', () => {
    // Loud 0-8s, a sustained sub-rest breakdown 8-12s (audible pad: above the
    // hold threshold, below the rest threshold), loud again 12-20s. The chart
    // rests through the breakdown; the last note before it sustains into it.
    // Under the OLD grammar a transition hold DELETED the notes it covered,
    // which is how hard charts ended up with fewer notes than normal — the
    // rule now is that a hold may only span a gap that is already a rest.
    const energy = constEnergy(20, 1).map((e) =>
      e.t >= 8 && e.t < 12 ? { ...e, rms: 0.4 } : e,
    );
    const onsets = [...beatOnsets(8, 0.5), ...beatOnsets(20, 0.5, 12)];
    const notes = generateNotes({ ...BASE, energy, onsets }, 'hard');

    // The last note before the breakdown carries the sustain.
    const hold = notes.find((n) => (n.d ?? 0) > 0);
    expect(hold).toBeDefined();
    expect(hold!.t).toBeLessThan(8);
    expect(hold!.d).toBeGreaterThanOrEqual(0.5); // >= 1 beat
    expect(hold!.d).toBeLessThanOrEqual(1.0); // <= 2 beats
    // Nothing charts inside the breakdown, and the resume note clears the
    // hold with the loader's buffer.
    const inBreakdown = times(notes).filter((t) => t > 8.1 && t < 11.9);
    expect(inBreakdown).toHaveLength(0);
    // Holds only ever ADD to a chart: hard still contains every normal note.
    const normal = times(generateNotes({ ...BASE, energy, onsets }, 'normal'));
    const hardTimes = times(notes);
    for (const t of normal) expect(hardTimes).toContain(t);
    expect(() =>
      parseBeatmap({ trackId: 'synthetic', difficulty: 'hard', notes }),
    ).not.toThrow();
  });

  it('easy never emits holds; normal may, but only across genuine rests', () => {
    for (const difficulty of ['easy', 'normal'] as const) {
      for (const note of generateNotes(BASE, difficulty)) {
        // BASE is wall-to-wall pulse: no rests, so no holds for anyone.
        expect(note.d ?? 0).toBe(0);
      }
    }
    // Easy stays hold-free even on inputs where normal/hard do hold.
    const energy = constEnergy(20, 1).map((e) =>
      e.t >= 8 && e.t < 12 ? { ...e, rms: 0.4 } : e,
    );
    const onsets = [...beatOnsets(8, 0.5), ...beatOnsets(20, 0.5, 12)];
    for (const note of generateNotes({ ...BASE, energy, onsets }, 'easy')) {
      expect(note.d ?? 0).toBe(0);
    }
  });
});

describe('generateNotes — determinism and loader compatibility', () => {
  it('identical input yields deep-equal output and parses for all difficulties', () => {
    for (const difficulty of ['easy', 'normal', 'hard'] as const) {
      const a = generateNotes(BASE, difficulty);
      const b = generateNotes(BASE, difficulty);
      expect(a).toEqual(b);
      expect(() =>
        parseBeatmap({ trackId: 'synthetic', difficulty, notes: a }),
      ).not.toThrow();
    }
  });
});

/**
 * ACCEPTANCE: the player's own hand-tapped charts for their track (base.wav,
 * DAW-exact 128 BPM). Taps carry ~176ms of motor+output latency (measured in
 * the round-4 audit); the generated grammar should reproduce their structure.
 */
describe('generateNotes — human tap references (base.wav fixture)', () => {
  const input = userTrack as unknown as GenerateInput;
  const TAP_LATENCY = 0.176;
  const beat = 60 / input.bpm;

  const parse = (s: string) =>
    s
      .trim()
      .split(/\s+/)
      .map((t) => {
        const [m, x] = t.split(':');
        return +m * 60 + +x - TAP_LATENCY;
      });

  const EASY_TAPS = parse(
    `0:01.240 0:01.661 0:02.131 0:02.600 0:03.069 0:03.509 0:03.971 0:04.461 0:04.931 0:05.400 0:05.901 0:06.371 0:06.840 0:07.291 0:07.741 0:08.229 0:08.731 0:09.171 0:09.640 0:10.080 0:10.541 0:11.000 0:11.469 0:11.931 0:12.400 0:12.880 0:13.360 0:13.821 0:14.261 0:14.731 0:15.211 0:15.661 0:16.171 0:16.640 0:17.080 0:17.520 0:17.971 0:18.461 0:18.931 0:19.400 0:19.869 0:20.411 0:20.741 0:21.800 0:22.280 0:22.749 0:23.211 0:23.691 0:24.131 0:24.611 0:25.080 0:25.560 0:25.971 0:26.461 0:26.949 0:27.421 0:27.909 0:28.381 0:28.851 0:29.320 0:29.771 0:30.251`,
  );
  const HARD_TAPS = parse(
    `0:00.260 0:00.740 0:01.300 0:01.529 0:01.769 0:02.271 0:02.481 0:02.729 0:03.151 0:03.420 0:03.671 0:04.129 0:04.340 0:04.591 0:05.100 0:05.300 0:05.529 0:05.780 0:06.009 0:06.231 0:06.460 0:06.711 0:06.961 0:07.169 0:07.391 0:07.641 0:07.881 0:08.111 0:08.351 0:08.569 0:08.809 0:09.049 0:09.289 0:09.489 0:09.729 0:09.980 0:10.249 0:10.481 0:10.700 0:10.921 0:11.151 0:11.401 0:11.620 0:11.860 0:12.111 0:12.329 0:12.580 0:12.809 0:13.031 0:13.249 0:13.471 0:13.740 0:13.951 0:14.180 0:14.431 0:14.681 0:14.921 0:15.140 0:15.380 0:15.609 0:15.860 0:16.089 0:16.300 0:16.540 0:16.780 0:17.009 0:17.241 0:17.460 0:17.729 0:17.951 0:18.180 0:18.401 0:18.660 0:18.889 0:19.121 0:19.369 0:19.561 0:19.820 0:20.081 0:20.300 0:20.540 0:20.660 0:20.780 0:21.231 0:21.431 0:21.900 0:22.111 0:22.380 0:22.660 0:22.900 0:23.351 0:23.561 0:23.809 0:24.031 0:24.281 0:24.521 0:24.751 0:24.980 0:25.220 0:25.460 0:25.729 0:25.929 0:26.151 0:26.380 0:26.631 0:26.860 0:27.089 0:27.311 0:27.551 0:27.801 0:28.031 0:28.151 0:28.260 0:28.500 0:28.740 0:28.961 0:29.180 0:29.420 0:29.671 0:29.900 0:30.129 0:30.380 0:30.609 0:30.841`,
  );

  const matchRate = (from: number[], to: number[], tol: number): number => {
    const hits = from.filter((a) => to.some((b) => Math.abs(a - b) < tol));
    return hits.length / Math.max(1, from.length);
  };

  // Retier note: playtesting showed whole-keyboard typing caps humanly
  // playable density, so the tiers shifted one rung down: the player's
  // beat-tap reference now grounds NORMAL, and their beats+fills reference
  // grounds HARD. Their 8th-stream taps document the rhythm ceiling; the
  // game no longer charts it (phase agreement is still asserted).
  it('normal: phase-locked to the beat the player tapped', () => {
    const notes = times(generateNotes(input, 'normal'));
    expect(notes.length).toBeGreaterThan(20);
    // Every generated normal note is ON a beat (never an off-beat).
    for (const t of notes) {
      const k = Math.round((t - input.gridOffset) / (beat / 2));
      expect(k % 2).toBe(0);
    }
    // Generated notes overwhelmingly coincide with the player's beat taps
    // (within human tap jitter) over the span the player charted.
    const span = notes.filter((t) => t >= EASY_TAPS[0] - 0.1 && t <= EASY_TAPS.at(-1)! + 0.1);
    expect(matchRate(span, EASY_TAPS, 0.12)).toBeGreaterThanOrEqual(0.85);
  });

  it('easy: a strict rhythm subset of normal at half density', () => {
    const easy = times(generateNotes(input, 'easy'));
    const normal = times(generateNotes(input, 'normal'));
    expect(easy.length).toBeGreaterThan(8);
    expect(easy.length).toBeLessThan(normal.length * 0.7);
    for (const t of easy) expect(normal).toContain(t);
  });

  it('hard: every note lies on the 8th grid the player tapped as their ceiling', () => {
    const notes = times(generateNotes(input, 'hard'));
    const covered = notes.filter((t) => HARD_TAPS.some((h) => Math.abs(h - t) < 0.13));
    expect(covered.length / notes.length).toBeGreaterThanOrEqual(0.8);
  });

  it('never charts the off-beat-allegiance pattern the old generator produced', () => {
    // Old failure: whole sections of beat-spaced notes sitting on ODD slots
    // INSTEAD of the beats. Hard may now groove on off-beats the music
    // consistently plays, but the pulse must dominate: off-beats stay a
    // minority overall, and (almost) every bar keeps more beat notes than
    // off-beat notes — the exceptions being partial bars at chart edges.
    const notes = times(generateNotes(input, 'hard'));
    const ks = notes.map((t) => Math.round((t - input.gridOffset) / (beat / 2)));
    const odd = ks.filter((k) => k % 2 === 1).length;
    expect(odd / notes.length).toBeLessThan(0.4);

    const bars = new Map<number, { even: number; odd: number }>();
    for (const k of ks) {
      const bar = Math.floor(k / 8);
      const cur = bars.get(bar) ?? { even: 0, odd: 0 };
      if (k % 2 === 0) cur.even++;
      else cur.odd++;
      bars.set(bar, cur);
    }
    const offbeatDominated = [...bars.values()].filter((v) => v.odd >= v.even).length;
    expect(offbeatDominated / bars.size).toBeLessThanOrEqual(0.1);
  });
});

describe('generateNotes — fill support gating', () => {
  it('suppresses the bar-end fill when the rising destination bar has no beat support', () => {
    // Rising energy at the 8s bar line, but the loud side is a beatless wash
    // (events ~110ms off-grid): no fill — that was the "unjustified burst".
    const energy = constEnergy(20, 1).map((e) => (e.t < 8 ? { ...e, rms: 0.55 } : e));
    const onsets = [
      ...beatOnsets(8, 0.5),
      ...beatOnsets(20, 0.5, 8.11),
    ];
    const hard = times(generateNotes({ ...BASE, energy, onsets }, 'hard'));
    const fills = hard.filter((t) => Math.round(t / 0.25) % 2 === 1);
    expect(fills).toHaveLength(0);
  });
});

describe('generateNotes — fill needs an established pulse', () => {
  it('suppresses the fill when its own bar is sparse (patchy intro)', () => {
    // Rising transition at 8s with a supported destination, but the source
    // bar (6-8s) is patchy: one of its beats sits in an energy dip and gets
    // rest-filtered. No fill — that spike out of sparseness was the reported
    // "unjustified burst at the start of hard".
    const energy = constEnergy(20, 1).map((e) => {
      if (e.t < 8) return { ...e, rms: 0.55 };
      return e;
    }).map((e) => (e.t >= 6.5 && e.t < 7 ? { ...e, rms: 0.2 } : e));
    const notes = times(generateNotes({ ...BASE, energy }, 'hard'));
    expect(notes).not.toContain(6.75); // the dipped beat rested
    const fills = notes.filter((t) => t >= 7 && t < 8 && Math.round(t / 0.25) % 2 === 1);
    expect(fills).toHaveLength(0);
  });
});

describe('generateNotes — nesting invariant (the mania ladder law)', () => {
  it('holds the ladder through the BACKSTOPS, not just through pattern choice', () => {
    // The subtle way nesting dies. Patterns nest by construction, but the
    // hand-travel and density backstops run afterwards over the MERGED note
    // list — and a denser tier has more notes, so a section seam that was
    // comfortably spaced in easy can pinch in normal once a normal-only note
    // lands between two easy ones. The backstop then drops the later note,
    // which may be the easy one. It happened on the shipped corpus (bit-quest,
    // easy's 76.52s note missing from normal), and it only became reachable
    // once the tiers genuinely differed.
    //
    // Sections of very different energy at 190 BPM: seams are tight, patterns
    // differ per tier, and the backstops are live.
    const bpm = 190;
    const beat = 60 / bpm;
    const energy = constEnergy(40, 1).map((e) => {
      const phase = Math.floor(e.t / 6) % 3;
      return { ...e, rms: phase === 0 ? 0.5 : phase === 1 ? 0.75 : 1 };
    });
    const input: GenerateInput = {
      bpm,
      gridOffset: 0.07,
      durationSec: 40,
      energy,
      onsets: gridOnsets(40, beat, [0, 0.25, 0.5, 0.75], 0.07),
      grid: [0, 0.25, 0.5, 0.75],
    };
    const easy = times(generateNotes(input, 'easy'));
    const normal = times(generateNotes(input, 'normal'));
    const hard = generateNotes(input, 'hard');
    const hardTimes = times(hard);
    expect(easy.length).toBeGreaterThan(10);
    expect(hardTimes.length).toBeGreaterThan(normal.length);

    for (const t of easy) expect(normal, `easy ${t} missing from normal`).toContain(t);
    const coveredByHold = (t: number): boolean =>
      hard.some((n) => (n.d ?? 0) > 0 && t > n.t && t <= n.t + n.d! + 0.3);
    for (const t of normal) {
      expect(hardTimes.includes(t) || coveredByHold(t), `normal ${t} missing from hard`).toBe(true);
    }
  });

  it('easy ⊂ normal ⊂ hard (modulo slots consumed by a hold span)', () => {
    // A varied input: transition at 8s (rising) for fills, steady kick.
    const energy = constEnergy(20, 1).map((e) => (e.t < 8 ? { ...e, rms: 0.55 } : e));
    const input: GenerateInput = { ...BASE, energy };
    const easy = generateNotes(input, 'easy');
    const normal = generateNotes(input, 'normal');
    const hard = generateNotes(input, 'hard');

    const normalTimes = times(normal);
    for (const t of times(easy)) expect(normalTimes).toContain(t);

    const hardTimes = times(hard);
    const coveredByHold = (t: number): boolean =>
      hard.some((n) => (n.d ?? 0) > 0 && t > n.t && t <= n.t + n.d! + 0.3);
    for (const t of normalTimes) {
      expect(hardTimes.includes(t) || coveredByHold(t), `normal note ${t} in hard`).toBe(true);
    }
  });
});

/**
 * THE MEASURED GROOVE GRID. The bar's slots come from `groove.ts`, not from a
 * hard-coded half-beat assumption — which is the whole reason this generation
 * exists (see the module header). These tests are the contract: whatever grid
 * comes in, every note goes ON it, and nowhere else.
 */
describe('generateNotes — the bar is laid out by the measured grid', () => {
  const TRIPLET = [0, 1 / 3, 2 / 3];
  const SIXTEENTH = [0, 0.25, 0.5, 0.75];
  const SHUFFLE = [0, 0.29, 0.5, 0.79];

  it.each([
    ['straight 8ths', [0, 0.5]],
    ['compound / triplets', TRIPLET],
    ['straight 16ths', SIXTEENTH],
    ['shuffle', SHUFFLE],
  ])('places every note on the %s grid it was given', (_name, grid) => {
    const input: GenerateInput = {
      ...BASE,
      grid,
      onsets: gridOnsets(20, 0.5, grid),
    };
    for (const difficulty of ['easy', 'normal', 'hard'] as const) {
      const notes = generateNotes(input, difficulty);
      expect(notes.length).toBeGreaterThan(0);
      for (const phase of beatPhases(notes, input.bpm, input.gridOffset)) {
        // 1ms at 120 BPM is 0.002 of a beat; allow rounding slop, nothing more.
        expect(offGrid(phase, grid)).toBeLessThan(0.005);
      }
    }
  });

  it('NEVER lands on a half-beat when the music is compound — the "not in sync" bug', () => {
    // Angevin B's failure, reproduced: on a triplet feel the half-beat sits
    // between two real notes (83ms from either at 120 BPM), so the old grid's
    // off-beats registered as hits while feeling wrong. The chart must now
    // subdivide the way the music does or not subdivide at all.
    const input: GenerateInput = {
      ...BASE,
      grid: TRIPLET,
      onsets: gridOnsets(20, 0.5, TRIPLET),
    };
    const hard = generateNotes(input, 'hard');
    const phases = beatPhases(hard, input.bpm, input.gridOffset);
    // Hard genuinely uses the subdivision (this is not a beats-only chart)...
    expect(phases.some((p) => offGrid(p, [1 / 3, 2 / 3]) < 0.005)).toBe(true);
    // ...and not one note sits on the half-beat the old engine would have used.
    for (const p of phases) expect(Math.abs(p - 0.5)).toBeGreaterThan(0.1);
  });

  it('easy and normal stay on the pulse whatever the grid subdivides into', () => {
    // OFFBEATS_ALLOWED: the accessible tiers tap the beat, full stop — a
    // triplet grid must not sneak triplet 8ths into normal.
    const input: GenerateInput = {
      ...BASE,
      grid: TRIPLET,
      onsets: gridOnsets(20, 0.5, TRIPLET),
    };
    for (const difficulty of ['easy', 'normal'] as const) {
      const phases = beatPhases(generateNotes(input, difficulty), input.bpm, input.gridOffset);
      for (const p of phases) expect(p).toBeLessThan(0.005);
    }
  });

  it('nests across tiers on a triplet grid, exactly as on a straight one', () => {
    const input: GenerateInput = {
      ...BASE,
      grid: TRIPLET,
      onsets: gridOnsets(20, 0.5, TRIPLET),
    };
    const easy = times(generateNotes(input, 'easy'));
    const normal = times(generateNotes(input, 'normal'));
    const hard = times(generateNotes(input, 'hard'));
    for (const t of easy) expect(normal).toContain(t);
    for (const t of normal) expect(hard).toContain(t);
    expect(hard.length).toBeGreaterThan(normal.length);
  });

  it('accents the downbeat of the bar on any grid', () => {
    const input: GenerateInput = {
      ...BASE,
      grid: TRIPLET,
      onsets: gridOnsets(20, 0.5, TRIPLET),
    };
    for (const note of generateNotes(input, 'hard')) {
      const beatsIn = (note.t - input.gridOffset) / 0.5;
      const onDownbeat = Math.abs(beatsIn / 4 - Math.round(beatsIn / 4)) < 1e-6;
      expect(!!note.accent).toBe(onDownbeat);
    }
  });

  it('falls back to the half-beat grid when no grid is measured', () => {
    // An unmeasurable track charts on the pulse — legacy inputs behave exactly
    // as they did before groove measurement existed.
    const withGrid = generateNotes({ ...BASE, grid: [0, 0.5] }, 'hard');
    expect(generateNotes(BASE, 'hard')).toEqual(withGrid);
    expect(generateNotes({ ...BASE, grid: [] }, 'hard')).toEqual(withGrid);
  });
});

/**
 * THE SEAM ROLL. Hard's signature figure, and the one the old grammar could not
 * produce: every grid position of the two beats before a section change.
 */
describe('generateNotes — the seam roll', () => {
  it('rolls in the grid own subdivision: 16ths on a 16th grid', () => {
    const grid = [0, 0.25, 0.5, 0.75];
    // Beats-only music, so the PATTERN can only hold beats — every 16th in the
    // output must therefore have come from the roll.
    const energy = constEnergy(20, 1).map((e) => (e.t < 8 ? { ...e, rms: 0.55 } : e));
    const hard = times(generateNotes({ ...BASE, grid, energy }, 'hard'));

    const roll = hard.filter((t) => t >= 7 && t < 8);
    // Beats at 7.0 and 7.5, 16ths at 7.125/7.25/7.375/7.625/7.75/7.875.
    expect(roll).toEqual([7, 7.125, 7.25, 7.375, 7.5, 7.625, 7.75, 7.875]);
    // It lands ON the next section's downbeat.
    expect(hard).toContain(8);
    // And 16ths appear nowhere else — a roll, not a stream.
    const sixteenths = hard.filter((t) => Math.abs(((t / 0.5) % 0.5) - 0.25) < 1e-6);
    for (const t of sixteenths) expect(t).toBeGreaterThanOrEqual(7);
    for (const t of sixteenths) expect(t).toBeLessThan(8);
  });

  it('rolls into a DROP, not only into a rise', () => {
    // The reference chart's most important fill announces a BREAKDOWN: the
    // player rolls out of the chorus and into the quiet. A rise-only rule (the
    // old one) can never produce it.
    const energy = constEnergy(20, 1).map((e) => (e.t >= 8 ? { ...e, rms: 0.5 } : e));
    const hard = times(generateNotes({ ...BASE, energy }, 'hard'));
    // Off-beats in the two beats before the 8s seam, and nowhere else.
    const offbeats = hard.filter((t) => Math.round(t / 0.25) % 2 === 1);
    expect(offbeats).toEqual([7.25, 7.75]);
  });

  it('survives the density cap at the tempo the reference charts were tapped at', () => {
    // 134 BPM, 16th grid: the roll's spacing is 112ms and it bursts to 8.9
    // notes/sec — which is what the hand-tapped reference chart measures. The
    // shipped floor (0.16s) could not even REPRESENT a 112ms gap, and the
    // shipped density cap (5.5/s) would have deleted half the roll on top.
    const bpm = 134;
    const beat = 60 / bpm;
    const barLen = 4 * beat;
    const energy = constEnergy(30, 1).map((e) => (e.t < 8 ? { ...e, rms: 0.55 } : e));
    const hard = generateNotes(
      {
        bpm,
        gridOffset: 0,
        durationSec: 30,
        energy,
        onsets: beatOnsets(30, beat),
        grid: [0, 0.25, 0.5, 0.75],
      },
      'hard',
    );

    // The roll occupies the last two beats of the bar before the seam (bar 3).
    const from = 3 * barLen + 2 * beat;
    const roll = times(hard).filter((t) => t >= from - 1e-3 && t < from + 2 * beat - 1e-3);
    expect(roll).toHaveLength(8); // two beats of unbroken 16ths
    const gaps = roll.slice(1).map((t, i) => t - roll[i]);
    for (const g of gaps) expect(g).toBeCloseTo(beat / 4, 2); // 112ms
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(MIN_GAP_SEC.hard);

    // It really does exceed the old ceiling — that ceiling was the sculptor.
    expect(maxWindowCount(hard)).toBeGreaterThan(5.5);
    expect(maxWindowCount(hard)).toBeLessThanOrEqual(DENSITY_CAP.hard);
  });

  it('never asks for a roll the hands cannot play', () => {
    // 190 BPM on a 16th grid: a 16th is 79ms, under the hand-travel floor. No
    // roll — the grammar declines rather than emitting an unplayable burst.
    const bpm = 190;
    const beat = 60 / bpm;
    const energy = constEnergy(30, 1).map((e) => (e.t < 8 ? { ...e, rms: 0.55 } : e));
    const hard = generateNotes(
      {
        bpm,
        gridOffset: 0,
        durationSec: 30,
        energy,
        onsets: beatOnsets(30, beat),
        grid: [0, 0.25, 0.5, 0.75],
      },
      'hard',
    );
    const t = times(hard);
    for (let i = 1; i < t.length; i++) {
      expect(t[i] - t[i - 1]).toBeGreaterThanOrEqual(MIN_GAP_SEC.hard - 1e-9);
    }
  });
});

/**
 * THE CHART RESTS ONLY WHERE THE MUSIC HAS NO PULSE. There is no "breakdown
 * gate" — no rule that mutes a driving section because it feels like a rest.
 * One was built and measured out (see the long note in generate.ts); these tests
 * are what stop it coming back, because it is a very appealing idea.
 */
describe('generateNotes — resting is audible, never inferred', () => {
  it('charts a loud, driving section even when it "feels" like a breakdown', () => {
    // The reference track's breakdown: the pulse plays on and the upper voices
    // thin out. A gate keyed on that reproduced the player's rest on THIS track
    // and deleted 18.5% of their notes on another, where they played straight
    // through the identical acoustic signature. The music alone cannot say
    // which; the chart therefore keeps playing, and the player mutes it in the
    // editor if they want to.
    const notes = times(generateNotes(BASE, 'hard'));
    expect(notes.filter((t) => t >= 8 && t < 12).length).toBeGreaterThan(4);
  });

  it('rests where the pulse leaves: quiet bars, and bars with no grid support', () => {
    // The two rules that ARE grounded: below the rest threshold (quiet), and
    // audible-but-driveless (events exist, none of them on the grid).
    const quiet = constEnergy(20, 1).map((e) => (e.t >= 8 && e.t < 12 ? { ...e, rms: 0.05 } : e));
    expect(
      times(generateNotes({ ...BASE, energy: quiet }, 'hard')).filter((t) => t > 8.2 && t < 11.8),
    ).toHaveLength(0);

    const offGrid = [
      ...beatOnsets(8, 0.5),
      ...beatOnsets(12, 0.5, 8.11).filter((o) => o.t < 12),
      ...beatOnsets(20, 0.5, 12),
    ];
    expect(
      times(generateNotes({ ...BASE, onsets: offGrid }, 'hard')).filter(
        (t) => t > 8.2 && t < 11.8,
      ),
    ).toHaveLength(0);
  });
});

describe('generateNotes — physical floors hold on every grid', () => {
  it.each([
    ['triplets at 120', 120, [0, 1 / 3, 2 / 3]],
    ['16ths at 120', 120, [0, 0.25, 0.5, 0.75]],
    ['shuffle at 100', 100, [0, 0.29, 0.5, 0.79]],
    ['16ths at 200', 200, [0, 0.25, 0.5, 0.75]],
  ])('%s: no gap under the tier floor, except at a bar downbeat', (_name, bpm, grid) => {
    const beat = 60 / bpm;
    const energy = constEnergy(30, 1).map((e) => (e.t < 10 ? { ...e, rms: 0.55 } : e));
    const input: GenerateInput = {
      bpm,
      gridOffset: 0,
      durationSec: 30,
      energy,
      onsets: gridOnsets(30, beat, grid),
      grid,
    };
    for (const difficulty of ['easy', 'normal', 'hard'] as const) {
      const notes = generateNotes(input, difficulty);
      expect(notes.length).toBeGreaterThan(0);
      expect(maxWindowCount(notes)).toBeLessThanOrEqual(DENSITY_CAP[difficulty]);
      for (let i = 1; i < notes.length; i++) {
        const gap = notes[i].t - notes[i - 1].t;
        if (gap >= MIN_GAP_SEC[difficulty] - 1e-9) continue;
        // The one licensed exception: the pulse keeps its anchors.
        expect(notes[i].accent, `${difficulty} gap ${gap} at ${notes[i].t}`).toBe(true);
      }
    }
  });
});
