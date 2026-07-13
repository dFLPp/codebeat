/**
 * Beatmap generation — the SECTIONED PULSE GRAMMAR.
 *
 * WHY THIS SHAPE. Two grammars came before it, and each failed on the axis the
 * other owned:
 *
 *  - The fixed-stride pulse grammar (easy = every 2nd beat, normal = every
 *    beat, hard = beat + rare fills) was perfectly entrainable — the gap
 *    between notes never changed — and perfectly monotone. Audio only gated
 *    WHERE the chart was active, never what it played: the drop charted like
 *    the verse, hard was note-for-note identical to normal on 17 of 32
 *    bundled tracks, and the whole hard-vs-normal difference across the
 *    library was 40 fill notes out of 8341.
 *  - The salience-threshold experiment charted each half-beat slot on its own
 *    evidence, which read as musical on paper and as ARRHYTHMIA in play: a
 *    threshold over a continuously varying signal selects an aperiodic set of
 *    instants, and rhythm is a property of the INTERVAL SEQUENCE, not of the
 *    instants. Corpus measurement: the modal note gap fell from 98% of all
 *    gaps (metronomic) to 62%, and the longest run of identical gaps — how
 *    long a player gets to stay locked — fell from ~130 notes to ~20.
 *
 * The synthesis: decide WHAT TO PLAY once per SECTION, as a fixed bar-length
 * pattern, and then STAMP that pattern on every bar of the section.
 *
 *  - Within a section the chart is periodic by construction — the same figure
 *    repeats bar after bar, so the player can entrain and learn it.
 *  - The pattern itself is chosen from evidence AGGREGATED across the
 *    section's bars: a slot gets in only when the music sounds there in at
 *    least half of them (see CONSISTENCY_MIN). A syncopated groove the track
 *    actually leans on becomes part of the repeating figure; a one-off
 *    transient cannot drag the whole section off the pulse.
 *  - Pattern SIZE scales with the section's energy and the tier, so the drop
 *    is denser than the verse and hard is denser than easy — density is
 *    shaped between sections, never inside one.
 *  - The pattern changes exactly where the music changes (phrase-aligned
 *    energy shifts), so "the rhythm just changed" always coincides with an
 *    audible reason.
 *
 * The tiers NEST BY CONSTRUCTION: every section ranks its slots once, and
 * easy/normal/hard take prefixes of that one ranking (longer prefixes for
 * looser tiers). There is no per-tier re-decision that could disagree, so
 * easy ⊆ normal ⊆ hard is structural — the mania ladder law that a note you
 * learned on normal is still under your fingers on hard. Fills and holds are
 * strictly additive on top.
 *
 * Physical limits are properties of the KEYBOARD, not of a tier: every note is
 * a different key anywhere on the board, so hand travel caps density
 * (MIN_GAP_SEC) and a run of sub-beat notes must stay a fill, never a stream
 * (MAX_SUBBEAT_RUN). Limits only ever REMOVE candidates — nothing here has a
 * quota to fill, because a quota gets filled with notes the music never
 * played.
 *
 * WHERE THE SLOTS ARE is no longer this module's decision. Every version before
 * this one laid the bar out as 8 fixed slots — beats and half-beats — which
 * quietly asserted that all music divides its beat in two. It does not: of the
 * three tracks with hand-authored reference charts, one is straight, one is
 * COMPOUND (the beat divides in three) and one SHUFFLES, and on the old grid
 * 82% of the shuffle's melodic onsets were more than a judgment window from any
 * slot the generator could even address. So the bar's layout now comes from
 * `groove.ts`, which measures where the track puts its notes, and this module
 * speaks only in slot indices (see SlotLayout). "Off-beat" therefore means "a
 * measured grid position that is not the beat" — a triplet 8th here, a swung
 * 16th there — and the same grammar produces a different bar per track.
 *
 * Deterministic: no randomness, no Date, no locale/time dependence — same
 * audio in, same chart out.
 */

import type { Difficulty } from '../core/types';
import { TIMING_WINDOWS_MS } from '../game/judge';

/** Analysis inputs for one track: onsets, energy curve, and the fitted grid. */
export interface GenerateInput {
  /**
   * Picked onsets `{ t: seconds, s: full-band strength }`, optionally with
   * per-band strengths (low/mid/high in [0,1]). Placement uses times only;
   * the optional per-band fields are tolerated for legacy inputs and ignored.
   */
  onsets: Array<{ t: number; s: number; low?: number; mid?: number; high?: number }>;
  /**
   * Onsets picked independently per band (kick/mid/high). They widen the
   * support evidence: the full-band picker starves in dense mixes — its
   * adaptive threshold rides the whole mix's flux, so a kick can be inaudible
   * to it while dominating the low band. Optional for legacy inputs — the
   * full-band onsets stand in when absent.
   */
  bandOnsets?: {
    low: Array<{ t: number; s: number }>;
    mid: Array<{ t: number; s: number }>;
    high: Array<{ t: number; s: number }>;
  };
  /** 0.5s-block RMS energy curve `{ t: seconds, rms }`. */
  energy: Array<{ t: number; rms: number }>;
  /** Beats per minute of the fitted grid. */
  bpm: number;
  /** Phase of the beat grid, in seconds (first grid point, kick-anchored). */
  gridOffset: number;
  /**
   * THE SONG'S OWN NOTE POSITIONS, as fractions of a beat (see groove.ts).
   * `[0, 0.5]` is straight 8ths; `[0, 1/3, 2/3]` is a compound (triplet) feel;
   * `[0, 0.29, 0.5, 0.79]` is a shuffle. Every note this generator emits lands
   * on one of these positions — which is the whole reason the module exists,
   * because the fixed half-beat grid it replaces could not place a note where
   * two thirds of some tracks' music actually is. Optional; defaults to the
   * half-beat grid so legacy callers behave exactly as before.
   */
  grid?: readonly number[];
  /** Track duration in seconds. */
  durationSec: number;
}

/** A generated note in the RawBeatmap JSON shape. */
export interface RawNote {
  t: number;
  d?: number;
  accent?: boolean;
}

/**
 * Max notes per sliding 1s window, by difficulty — hard ceilings the grammar
 * must respect (guards against extreme BPM). Sized to ADMIT each tier's full
 * intended pattern: a 128 BPM beat pulse packs 3 notes into a sliding second
 * (0, 0.469, 0.938), so a 2.5 cap would silently decimate every third beat —
 * the backstop is a guard, never the sculptor.
 *
 * HARD's cap is its hand-travel floor restated as a rate (1 / MIN_GAP_SEC.hard
 * = 9.5 notes/sec). It was 5.5, and at that value it was the sculptor: hard's
 * defining figure is the seam roll — every grid position of the last two beats
 * before a section change — which is a 16th roll, and the hand-authored
 * reference charts burst to 8.9 notes/sec in exactly those bars. A cap below
 * the physical floor's own rate can only delete the figure the grammar just
 * decided to play. What still binds hard is MIN_GAP_SEC (physics),
 * MAX_SUBBEAT_RUN (a run must breathe) and RATE_CEILING (sustained density);
 * this cap now only catches a pile-up where a roll abuts a dense next section.
 */
export const DENSITY_CAP: Record<Difficulty, number> = { easy: 2.5, normal: 3.5, hard: 9.5 };

/**
 * Pattern size range per tier, in slots per bar: `[in the quietest active
 * section, at full tilt]`. Interpolated by SECTION intensity — the section's
 * energy relative to the track's own 90th-percentile bar, so a quiet track
 * still earns its full dynamic range.
 *
 * The ranges are what make the tiers FEEL different while nesting: at full
 * tilt easy plays beats (fully predictable), normal plays the whole pulse,
 * hard plays the pulse plus the off-beats the section genuinely grooves on.
 * The hard ceiling of 6 sits under the playtest bound: the player's own
 * hand-tapped HARD reference runs ~4.1 taps/sec and the shipped fixed-stride
 * charts peaked at 2.3 (the "hard plays easy" complaint); 6 slots of a
 * 4-beat bar at 128 BPM is 3.2 notes/sec — denser than the old ceiling,
 * still clear of the tapped bound to leave room for hand travel.
 */
const PATTERN_SIZE: Record<Difficulty, readonly [number, number]> = {
  easy: [1, 2],
  normal: [2, 4],
  hard: [3, 6],
};

/**
 * Per-tier note-rate ceiling in notes/second, applied to the pattern size on
 * top of PATTERN_SIZE (whichever is smaller wins). PATTERN_SIZE alone is a
 * per-bar count, and a bar shrinks with tempo: four beats at 200 BPM is 3.3
 * notes/sec of arbitrary-key travel, past what the hands manage. Grounded in
 * the playtest data: the hand-tapped HARD ceiling ran ~4.1 one-finger
 * taps/sec; 3.6 leaves room for travel between arbitrary keys, which a
 * one-finger test does not measure. Ordered easy < normal < hard, so the cap
 * can never break tier nesting.
 */
const RATE_CEILING: Record<Difficulty, number> = { easy: 1.8, normal: 2.8, hard: 3.6 };

/**
 * WHO MAY SYNCOPATE. Easy and normal chart beats only: the playtest ground
 * truth (the player's hand-tapped reference charts) shows players tap the
 * BEAT pulse through everything, including off-beat bass grooves — so the
 * accessible tiers stay on the pulse unconditionally. Off-beats are hard's
 * vocabulary, and even there the pattern must stay beat-dominant (see
 * buildPatterns): an off-beat is an ornament ON the pulse, never a
 * replacement for it. This is the single strongest guard against the
 * "off-beat allegiance" failure, where whole stretches of chart sat on the
 * and's and read as out of sync even though every note had audio under it.
 *
 * "Off-beat" now means "any measured grid position that is not the beat" —
 * which is a triplet 8th in compound music and a swung 16th in a shuffle, not
 * merely the half-beat the old fixed grid could express.
 */
const OFFBEATS_ALLOWED: Record<Difficulty, boolean> = { easy: false, normal: false, hard: true };

/**
 * A slot joins a section's pattern only when the music sounds there in at
 * least this fraction of the section's bars. This is the "aggregated
 * evidence" gate: it is what lets a genuine groove (kick on the and-of-2,
 * every bar) into the repeating figure while keeping a single stray
 * transient from bending the whole section around itself.
 */
const CONSISTENCY_MIN = 0.5;

/**
 * Metrical weight of each BEAT within a bar: the downbeat anchors, beat 3
 * answers it, beats 2 and 4 are the backbeat.
 */
const BEAT_WEIGHT = [1.0, 0.7, 0.85, 0.7] as const;

/**
 * Metrical weight of a position WITHIN a beat: the beat itself, then the
 * mid-beat (the "and" of a straight feel, the middle of a shuffle), then
 * everything else. Slot ranking multiplies beat weight by position weight by
 * measured consistency, so an off-beat must be played roughly twice as
 * consistently as a beat to outrank it — the chart leans on the pulse and
 * departs from it only when the music insists. (Reproduces the old fixed
 * [1.0, 0.5, 0.7, 0.5, …] table on a half-beat grid, and generalizes it to
 * triplet and swung grids the old table could not describe at all.)
 */
const POSITION_ON_BEAT = 1.0;
const POSITION_MID_BEAT = 0.55;
const POSITION_OTHER = 0.45;

/**
 * Hand-travel floor per tier: the shortest gap between two notes we will ever
 * ask for, in seconds.
 *
 * This used to be a single 0.16s for every tier, justified as "a property of
 * the keyboard, not of the difficulty". The keyboard part is true; the number
 * was wrong, and it silently forbade the most characteristic figure in the
 * hand-authored reference charts. Measured from those charts: the player's own
 * 16th-note fills run 110-120ms between keys, and they burst to ~6 taps/sec.
 * A floor of 0.16 makes a 16th note at 134 BPM (112ms) UNREPRESENTABLE — so
 * the generator could not have charted the player's fills even with a correct
 * grid. Hard now goes to the measured human bound; easy and normal keep a
 * roomier floor because their whole promise is that you are never rushed.
 *
 * Nesting survives a per-tier floor: `chosen` accumulates up the ladder, and a
 * looser floor only ever ADMITS more slots.
 */
export const MIN_GAP_SEC: Record<Difficulty, number> = { easy: 0.2, normal: 0.16, hard: 0.105 };

/**
 * THE CHART MUST BREATHE: the longest run of consecutive notes packed at
 * sub-beat spacing, per tier. A steady 8th line (hats, arpeggios) yields
 * near-identical evidence on every 8th, so no consistency cutoff can take
 * some and not the others — the limit has to be stated directly, as the
 * physical fact it is. Rising with tier because this is most of what
 * separates them: easy plays a pair of 8ths at most, hard may rip a
 * half-bar fill and then breathe. Patterns repeat every bar, so the check
 * wraps around the bar boundary.
 */
const MAX_SUBBEAT_RUN: Record<Difficulty, number> = { easy: 2, normal: 3, hard: 4 };
/** Gaps below this fraction of a beat count as "packed" for the run limit. */
const SUBBEAT_FRACTION = 0.75;

/** Rest threshold as a fraction of median RMS. */
const REST_FACTOR = 0.45;

/*
 * THERE IS NO BREAKDOWN GATE, AND THAT IS A FINDING — do not re-add one.
 *
 * The player's hand-authored chart for the reference track leaves a 15-second
 * stretch completely blank while the music plays on. A gate that reproduces it
 * was built, and it worked: upper-voice ("lead") energy falls to 0.61-0.69x its
 * median there while total RMS holds at 0.82-0.88x, and thresholding that
 * divergence, restricted to phrase-long runs, silenced EXACTLY those bars and
 * no others — deleting 0 of the player's 535 taps.
 *
 * It was removed anyway, because measured against the other two hand-authored
 * charts it is not a rule about music, it is a rule about one song:
 *
 *   - On Cut and Run the same divergence appears three times, and the player
 *     played straight through all of it. The gate deletes 142 of their 766
 *     notes — 18.5% of a chart they wanted.
 *   - On Angevin B the player never rests at all.
 *   - Gated on lead ATTACK density instead (the signal that actually
 *     corresponds to "is there anything to hit"), nothing is found on ANY
 *     track, including the reference breakdown: acoustically, that stretch has
 *     normal onset density. There are notes there.
 *
 * Which is what the player said: "It does have a cool pattern/rhythm/notes I
 * could have used, but I opted to avoid it." The rest is a JUDGMENT about that
 * song, not a property of its audio — no acoustic feature separates it from the
 * passages other songs' charts play through, because the difference is not
 * acoustic. Every automatic detector for it either misses it entirely or
 * destroys another track's chart, and one tuned to fit the single positive
 * example is fitted to n=1.
 *
 * So resting is left to the human, in the chart editor, which is equipped for
 * exactly this: it draws every lead-voice attack as a ghost candidate and lets
 * the player take the ones they want and delete the ones they don't. The
 * machine finds the notes; the person decides which are music.
 */

/** No notes before this song time: the player needs an on-ramp. */
const MIN_CHART_START_SEC = 1.5;
/** Energy block width, in seconds (matches the analysis energy curve). */
const BLOCK_SEC = 0.5;
/** A grid position is "supported" when an event sounds within this window. */
const SUPPORT_TOL_SEC = 0.09;
/** Bars per phrase: sections snap to phrase edges so patterns get room to repeat. */
const BARS_PER_PHRASE = 4;
/**
 * Adjacent phrases whose mean RMS differs by at least this ratio start a new
 * section. Below it they merge, so one section spans the whole verse rather
 * than flickering pattern changes every four bars.
 */
const SECTION_SPLIT_RATIO = 1.35;
/**
 * A section change whose energy steps by at least this ratio — in EITHER
 * direction — is a seam worth announcing, and hard rolls into it.
 */
const TRANSITION_RATIO = 1.5;

/** Minimum gap that can host a hold, in seconds. */
const HOLD_MIN_GAP = 0.9;
/**
 * A hold's gap must also span at least this fraction of a bar. Without it,
 * any regular two-notes-per-bar pattern below ~133 BPM has every single gap
 * hold-eligible and the tier turns into wall-to-wall holds. Requiring most
 * of a bar means holds appear only where the chart genuinely rests — across
 * rest bars, section seams, and sparse-pattern breathing room — which is
 * where a sustain reads as musical.
 */
const HOLD_MIN_GAP_BARS = 0.75;
/** Sustained-energy threshold for holds, as a fraction of median RMS. */
const HOLD_RMS_FACTOR = 0.35;
/** Loader's required clearance between a hold's end and the next note. */
const HOLD_OVERLAP_BUFFER_SEC = (TIMING_WINDOWS_MS.ok * 2) / 1000;
/** Slack between a hold's end and the next note. Must exceed the buffer above. */
const HOLD_TAIL_SEC = Math.max(0.36, HOLD_OVERLAP_BUFFER_SEC + 0.05);
/** Hold length cap, in beats. */
const HOLD_MAX_BEATS = 2;
/** Holds per tier. Easy never holds — one key at a time is enough there. */
const HOLDS_ALLOWED: Record<Difficulty, boolean> = { easy: false, normal: true, hard: true };

/** The tiers, easiest first: each takes a longer prefix of the same ranking. */
const LADDER: readonly Difficulty[] = ['easy', 'normal', 'hard'];

/** Round to millisecond precision for stable, JSON-friendly output. */
function ms(x: number): number {
  return +x.toFixed(3);
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** True when any event in the time-sorted list lies within `tol` of `t`. */
function hasEventNear(sorted: readonly number[], t: number, tol: number): boolean {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < t - tol) lo = mid + 1;
    else hi = mid - 1;
  }
  return lo < sorted.length && sorted[lo] <= t + tol;
}

/** One section: a run of consecutive active bars charted with one pattern. */
interface Section {
  /** First bar (inclusive). */
  fromBar: number;
  /** Last bar (exclusive). */
  toBar: number;
  /** Section energy in [0,1], relative to the track's 90th-percentile bar. */
  intensity: number;
  /** Slot indices (0..slotsPerBar-1) of the section's pattern, per tier, sorted. */
  pattern: Record<Difficulty, number[]>;
}

/**
 * The bar's slot layout, derived from the measured groove.
 *
 * A slot index `p` addresses beat `floor(p / positions)` of the bar at grid
 * position `p % positions`. On a straight grid that is the familiar 8 slots per
 * bar; on a triplet grid it is 12; on a shuffle it is 16 with the off positions
 * pushed late. Everything downstream — pattern building, consistency,
 * stamping, fills — speaks slot indices and asks this object for times, so the
 * grammar never again hard-codes what "off-beat" means.
 */
interface SlotLayout {
  /** Grid positions per beat (the measured groove's fractions). */
  fractions: readonly number[];
  /** Positions per beat. */
  positions: number;
  /** Slots per bar (4 beats x positions). */
  slotsPerBar: number;
  /** Seconds from the bar start to slot `p`. */
  offsetOf(p: number): number;
  /** True when slot `p` lands on a beat (grid position 0). */
  isBeat(p: number): boolean;
  /** Metrical weight of slot `p`. */
  weightOf(p: number): number;
}

function makeLayout(fractions: readonly number[], beat: number): SlotLayout {
  const positions = fractions.length;
  const slotsPerBar = 4 * positions;
  // The mid-beat position (nearest 0.5) carries the "and" of the feel.
  let midIndex = -1;
  let bestDist = Infinity;
  for (let i = 1; i < positions; i++) {
    const d = Math.abs(fractions[i] - 0.5);
    if (d < bestDist) {
      bestDist = d;
      midIndex = i;
    }
  }
  return {
    fractions,
    positions,
    slotsPerBar,
    offsetOf: (p) => (Math.floor(p / positions) + fractions[p % positions]) * beat,
    isBeat: (p) => p % positions === 0,
    weightOf: (p) => {
      const pos = p % positions;
      const positionWeight =
        pos === 0 ? POSITION_ON_BEAT : pos === midIndex ? POSITION_MID_BEAT : POSITION_OTHER;
      return BEAT_WEIGHT[Math.floor(p / positions) % 4] * positionWeight;
    },
  };
}

/**
 * Physical admissibility of adding slot `p` to a bar pattern that repeats
 * every bar: hand-travel gap and packed-run length, both evaluated
 * CYCLICALLY (the last slot of one bar precedes slot 0 of the next).
 */
function fitsPattern(
  chosen: ReadonlySet<number>,
  p: number,
  layout: SlotLayout,
  barLen: number,
  beat: number,
  minGap: number,
  maxRun: number,
): boolean {
  if (chosen.size === 0) return true;
  const times = [...chosen, p].sort((a, b) => a - b).map((s) => layout.offsetOf(s));
  const n = times.length;
  const packedLimit = SUBBEAT_FRACTION * beat; // a "packed" gap, in seconds

  // Cyclic gaps; the wrap gap crosses the barline into the pattern's repeat.
  const gaps: number[] = [];
  for (let i = 0; i < n; i++) {
    const g = i + 1 < n ? times[i + 1] - times[i] : times[0] + barLen - times[i];
    if (g < minGap) return false;
    gaps.push(g);
  }

  // Longest packed run of notes over the repeating cycle. If EVERY gap is
  // packed the run never breathes at all, which no tier permits.
  if (gaps.every((g) => g < packedLimit)) return false;
  let maxSeen = 1;
  let run = 1;
  // Walk two full cycles so a run that wraps the barline is measured whole.
  for (let i = 0; i < 2 * n; i++) {
    if (gaps[i % n] < packedLimit) {
      run++;
      if (run > maxSeen) maxSeen = run;
    } else {
      run = 1;
    }
  }
  return maxSeen <= maxRun;
}

/**
 * Rank a section's slots and build the nested per-tier patterns.
 *
 * One ranking (metrical weight x consistency, ties to the earlier slot), one
 * walk per tier over that same ranking with the tier's size and run limits.
 * A tier's walk starts from the previous tier's chosen set — that inclusion
 * IS the nesting, and it is legal because every limit only loosens up the
 * ladder (size and run limit rise; the hand-travel floor is shared).
 */
function buildPatterns(
  consistency: number[],
  intensity: number,
  layout: SlotLayout,
  beat: number,
): Record<Difficulty, number[]> {
  const barLen = 4 * beat;
  const beatSlots: number[] = [];
  const offSlots: number[] = [];
  for (let p = 0; p < layout.slotsPerBar; p++) {
    (layout.isBeat(p) ? beatSlots : offSlots).push(p);
  }

  // THE IMPLIED PULSE. A section whose events sit (almost) exclusively on the
  // off-beats — an off-beat bass groove, a reggae skank — still has a pulse,
  // and the playtest reference shows players tap straight through it on the
  // beats. So when the beats themselves lack direct evidence but the
  // off-beats carry a consistent groove, the beats inherit that consistency:
  // the groove IS the evidence for the pulse it decorates.
  const effective = [...consistency];
  const beatEligible = beatSlots.filter((p) => consistency[p] >= CONSISTENCY_MIN).length;
  const offEligible = offSlots.filter((p) => consistency[p] >= CONSISTENCY_MIN).length;
  if (beatEligible < 2 && offEligible >= 2) {
    const grooveMax = Math.max(...offSlots.map((p) => consistency[p]));
    for (const p of beatSlots) {
      effective[p] = Math.max(effective[p], grooveMax);
    }
  }

  const ranked: Array<{ p: number; score: number }> = [];
  for (let p = 0; p < layout.slotsPerBar; p++) {
    if (effective[p] < CONSISTENCY_MIN) continue;
    ranked.push({ p, score: layout.weightOf(p) * effective[p] });
  }
  ranked.sort((a, b) => b.score - a.score || a.p - b.p);

  const chosen = new Set<number>();
  const patterns = {} as Record<Difficulty, number[]>;

  for (const tier of LADDER) {
    const [lo, hi] = PATTERN_SIZE[tier];
    const size = Math.min(
      Math.round(lo + (hi - lo) * intensity),
      Math.max(1, Math.floor(RATE_CEILING[tier] * barLen)),
    );
    const maxRun = MAX_SUBBEAT_RUN[tier];
    const minGap = MIN_GAP_SEC[tier];

    for (const r of ranked) {
      if (chosen.size >= size) break;
      if (chosen.has(r.p)) continue;
      if (!layout.isBeat(r.p)) {
        if (!OFFBEATS_ALLOWED[tier]) continue;
        // Beat dominance: an off-beat joins only while beats clearly outnumber
        // off-beats, so the pattern can never tip into off-beat allegiance.
        const beats = [...chosen].filter((q) => layout.isBeat(q)).length;
        const offs = chosen.size - beats;
        if (beats < offs + 2) continue;
      }
      if (!fitsPattern(chosen, r.p, layout, barLen, beat, minGap, maxRun)) continue;
      chosen.add(r.p);
    }
    patterns[tier] = [...chosen].sort((a, b) => a - b);
  }
  return patterns;
}

/** The tier one rung down the ladder — the set this tier must contain. */
const TIER_BELOW: Record<Difficulty, Difficulty | null> = {
  easy: null,
  normal: 'easy',
  hard: 'normal',
};

/**
 * Generate notes for one difficulty, sorted ascending by time. Returns `[]`
 * when nothing is chartable (no onsets, or non-positive/non-finite bpm).
 */
export function generateNotes(input: GenerateInput, difficulty: Difficulty): RawNote[] {
  return keyedNotes(input, difficulty).map((n) => {
    const note: RawNote = { t: ms(n.t) };
    if (n.d > 0) note.d = ms(n.d);
    if (n.accent) note.accent = true;
    return note;
  });
}

/** A generated note plus its absolute slot key — the currency of nesting. */
interface KeyedNote {
  t: number;
  k: number;
  d: number;
  accent: boolean;
}

/**
 * The chart for one tier, with slot keys attached.
 *
 * Recurses DOWN the ladder first: a tier is generated only after the tier below
 * it, and the notes that tier kept are LOCKED — no backstop here may drop one.
 *
 * That lock is what makes `easy ⊆ normal ⊆ hard` true rather than merely
 * intended. Pattern selection alone nests by construction (each tier extends the
 * previous tier's chosen set), but the backstops that run afterwards do not:
 * they walk the merged note list, and a denser tier has MORE notes, so a section
 * seam that was comfortably spaced in easy can pinch in normal once a
 * normal-only note lands between two easy ones. The backstop then drops the
 * later note — which may be the easy one. Measured on the shipped corpus, that
 * is exactly what happened (bit-quest, easy's note at 76.52s absent from
 * normal). The bug was always there; it only became reachable once the tiers
 * genuinely differed, because before this generation hard was a note-for-note
 * clone of normal on 18 of 32 tracks.
 */
function keyedNotes(input: GenerateInput, difficulty: Difficulty): KeyedNote[] {
  const { onsets, energy, bpm, gridOffset, durationSec } = input;
  if (!Number.isFinite(bpm) || bpm <= 0 || onsets.length === 0) return [];

  const below = TIER_BELOW[difficulty];
  const locked: ReadonlySet<number> =
    below === null ? new Set() : new Set(keyedNotes(input, below).map((n) => n.k));

  const beat = 60 / bpm;
  const barLen = 4 * beat;
  const layout = makeLayout(
    input.grid !== undefined && input.grid.length > 0 ? input.grid : [0, 0.5],
    beat,
  );
  const S = layout.slotsPerBar;
  const slotTime = (bar: number, p: number): number =>
    gridOffset + bar * barLen + layout.offsetOf(p);
  // The last second is not chartable (matches the reference cutoff).
  const lastChartable = durationSec - 1;
  if (lastChartable <= gridOffset) return [];

  // --- Support evidence: union of full-band and per-band event times. ---
  const supportTimes = (
    input.bandOnsets
      ? [
          ...onsets.map((o) => o.t),
          ...input.bandOnsets.low.map((o) => o.t),
          ...input.bandOnsets.mid.map((o) => o.t),
          ...input.bandOnsets.high.map((o) => o.t),
        ]
      : onsets.map((o) => o.t)
  ).sort((a, b) => a - b);

  // --- Energy: per-bar RMS, rest gate, and section intensity reference. ---
  const rmsAt = (t: number): number => {
    if (energy.length === 0) return 0;
    const i = Math.min(energy.length - 1, Math.max(0, Math.floor(t / BLOCK_SEC)));
    return energy[i].rms;
  };
  const barCount = Math.max(0, Math.floor((durationSec - gridOffset) / barLen));
  const barRms: number[] = [];
  for (let j = 0; j < barCount; j++) {
    const from = gridOffset + j * barLen;
    let sum = 0;
    let n = 0;
    for (let t = from; t < from + barLen; t += BLOCK_SEC) {
      sum += rmsAt(t);
      n++;
    }
    barRms.push(n > 0 ? sum / n : 0);
  }
  const rmsSorted = [...barRms].sort((a, b) => a - b);
  const medianRms = rmsSorted.length > 0 ? rmsSorted[Math.floor(rmsSorted.length / 2)] : 0;
  const restThreshold = medianRms * REST_FACTOR;

  /**
   * A bar is chartable when it is audible AND carries the grid: at least two
   * of its beats, or two of its off-beats, must have an event sounding within
   * the support window. A loud but drive-less wash — a pad intro, a riser, a
   * melodic smear whose events sit between the slots — rests instead of being
   * asked to carry a pulse the music only implies. (Two hits, matching the
   * old grammar's measured-on-the-reference-track gate: one lone event is a
   * pickup, not a pulse.)
   *
   * This is the ONLY rest rule. The chart rests where the music has no pulse to
   * follow — never because a section "feels like" a rest (see the note above
   * THERE IS NO BREAKDOWN GATE).
   */
  const barActive = (j: number): boolean => {
    if (barRms[j] < restThreshold) return false;
    let beats = 0;
    let offbeats = 0;
    for (let p = 0; p < S; p++) {
      if (!hasEventNear(supportTimes, slotTime(j, p), SUPPORT_TOL_SEC)) continue;
      if (layout.isBeat(p)) beats++;
      else offbeats++;
    }
    return beats >= 2 || offbeats >= 2;
  };

  /**
   * "Full tilt" reference: the 90th-percentile bar, not the single loudest — one
   * freak-loud bar (a crash, a clipped transient) would otherwise divide every
   * other bar down and flatten the whole dynamic range.
   *
   * Deliberately NOT normalized against a floor. Rescaling intensity to span the
   * track's full active range — quietest charted section at 0, loudest at 1 —
   * is the obvious improvement, it makes section density genuinely swing, and it
   * was measured and REJECTED: it costs 13 points of F1 against the player's own
   * hard chart for Cut and Run (47 -> 34) and thins two bundled tracks below the
   * quality gate outright. The player does not halve their density through a
   * quiet verse. Their note-density variation (CV 0.29-0.33, against this
   * grammar's 0.21) is LOCAL — fills, rolls, bursts — not sectional, so a
   * sectional knob is the wrong instrument for it and turning it up only makes
   * the chart sparser than the music.
   */
  const peakRms =
    rmsSorted.length > 0
      ? rmsSorted[Math.min(rmsSorted.length - 1, Math.floor(rmsSorted.length * 0.9))]
      : 0;

  // --- Sections: runs of active bars, split at phrase-edge energy shifts. ---
  const phraseMean = (fromBar: number, toBar: number): number => {
    let sum = 0;
    let n = 0;
    for (let j = fromBar; j < toBar && j < barCount; j++) {
      sum += barRms[j];
      n++;
    }
    return n > 0 ? sum / n : 0;
  };
  const makeSection = (fromBar: number, toBar: number): Section => {
    const intensity = peakRms > 0 ? clamp01(phraseMean(fromBar, toBar) / peakRms) : 0;
    // Per-slot consistency: in how many of the section's bars does the music
    // sound at this slot?
    const consistency = new Array<number>(S).fill(0);
    for (let p = 0; p < S; p++) {
      let hits = 0;
      for (let j = fromBar; j < toBar; j++) {
        if (hasEventNear(supportTimes, slotTime(j, p), SUPPORT_TOL_SEC)) hits++;
      }
      consistency[p] = hits / (toBar - fromBar);
    }
    return {
      fromBar,
      toBar,
      intensity,
      pattern: buildPatterns(consistency, intensity, layout, beat),
    };
  };
  const sections: Section[] = [];
  const flush = (from: number, to: number): void => {
    if (from < 0 || to <= from) return;
    // Split the run at phrase edges where the energy steps materially.
    let segStart = from;
    for (let j = from + BARS_PER_PHRASE; j < to; j++) {
      if ((j - from) % BARS_PER_PHRASE !== 0) continue;
      const before = phraseMean(Math.max(segStart, j - BARS_PER_PHRASE), j);
      const after = phraseMean(j, Math.min(to, j + BARS_PER_PHRASE));
      if (
        before > 0 &&
        after > 0 &&
        (after >= before * SECTION_SPLIT_RATIO || before >= after * SECTION_SPLIT_RATIO)
      ) {
        sections.push(makeSection(segStart, j));
        segStart = j;
      }
    }
    sections.push(makeSection(segStart, to));
  };
  let runStart = -1;
  for (let j = 0; j < barCount; j++) {
    if (barActive(j)) {
      if (runStart < 0) runStart = j;
    } else if (runStart >= 0) {
      flush(runStart, j);
      runStart = -1;
    }
  }
  if (runStart >= 0) flush(runStart, barCount);

  // --- Stamp each section's pattern onto its bars. ---
  const chosen = new Map<number, { t: number; k: number }>(); // key: absolute slot k
  const addSlot = (bar: number, p: number): void => {
    if (bar < 0 || p < 0 || p >= S) return;
    const t = slotTime(bar, p);
    if (t < MIN_CHART_START_SEC) return; // on-ramp: no notes at song start
    if (t > lastChartable) return;
    chosen.set(bar * S + p, { t, k: bar * S + p });
  };
  for (const s of sections) {
    for (let j = s.fromBar; j < s.toBar; j++) {
      for (const p of s.pattern[difficulty]) addSlot(j, p);
    }
  }

  // --- Hard's seam fill: the bar-end roll into a section change. ---
  // The last two beats before a section boundary get every grid position they
  // have — a 16th roll on a 16th grid, a triplet roll on a compound grid. This
  // is where the hand-authored reference charts spend their extra notes: five
  // such rolls, each starting around beat 3 and landing on the next downbeat.
  //
  // Two corrections the reference forced. (1) Fills fire at ANY strong section
  // change, not only a rise: the single most important fill in the reference
  // chart rolls into a DROP — the player announces the breakdown, and the old
  // rising-only rule made that unreachable. (2) The roll is the section's own
  // subdivision, not a hard-coded 8th.
  //
  // The roll fills every position of those two beats INCLUDING the beats
  // themselves. A quiet section legitimately plays only three of the four beats
  // (that is what low intensity means), so a roll that emitted subdivisions but
  // not beats would leave a hole exactly where it lands.
  //
  // Justification gates (each covers an observed "unjustified burst"):
  //  * the destination pattern must actually carry a pulse (>= 2 beat slots);
  //  * the fill's own section must already carry a pulse — at least 3 of the 4
  //    beats. A fill is an intensification of an established pulse, not a spike
  //    out of a sparse intro. (It used to demand all four, which silently
  //    forbade the commonest fill in music once sections gained a real dynamic
  //    range: the quiet verse rolling into the drop.)
  //  * the fill bar's energy must hold up throughout: a bar with an energy
  //    pothole is patchy, and a run-up out of a patchy bar is exactly the
  //    reported "unjustified burst";
  //  * the roll's own spacing must be physically reachable at this tempo.
  if (difficulty === 'hard') {
    const barEnergySolid = (j: number): boolean => {
      const from = gridOffset + j * barLen;
      for (let t = from; t < from + barLen; t += BLOCK_SEC) {
        if (rmsAt(t) < restThreshold) return false;
      }
      return true;
    };
    // The roll's own spacing: the tightest gap between consecutive grid
    // positions (index 0's predecessor is the last position of the beat before).
    const rollGap =
      beat *
      Math.min(
        ...layout.fractions.map((f, i) =>
          i === 0 ? 1 - layout.fractions[layout.positions - 1] : f - layout.fractions[i - 1],
        ),
      );
    for (let i = 1; i < sections.length; i++) {
      const prev = sections[i - 1];
      const next = sections[i];
      if (next.fromBar !== prev.toBar) continue; // rest gap between them: no fill
      const prevMean = phraseMean(prev.fromBar, prev.toBar);
      const nextMean = phraseMean(next.fromBar, next.toBar);
      if (prevMean <= 0 || nextMean <= 0) continue;
      const rises = nextMean >= prevMean * TRANSITION_RATIO;
      const drops = prevMean >= nextMean * TRANSITION_RATIO;
      if (!rises && !drops) continue;
      const destBeats = next.pattern.hard.filter((p) => layout.isBeat(p)).length;
      if (destBeats < 2) continue;
      const src = new Set(prev.pattern.hard);
      const srcBeats = [0, 1, 2, 3].filter((b) => src.has(b * layout.positions)).length;
      if (srcBeats < 3) continue;
      if (!barEnergySolid(next.fromBar - 1)) continue;
      if (rollGap < MIN_GAP_SEC.hard) continue;
      // Every position of the bar's last two beats — the beats included.
      for (let p = 2 * layout.positions; p < S; p++) addSlot(next.fromBar - 1, p);
    }
  }

  let notes = [...chosen.values()].sort((a, b) => a.t - b.t);

  /**
   * A note no backstop may remove: the bar's downbeat (the pulse keeps its
   * anchors — `k % S === 0`, since k = bar * S + p makes the residue the slot
   * index), or a note the tier below kept (nesting is not negotiable).
   */
  const isLocked = (n: { k: number }): boolean => n.k % S === 0 || locked.has(n.k);

  // --- Hand-travel backstop across section seams and fills. ---
  // Patterns satisfy the gap floor internally; the seam between two sections
  // (or a fill note against the next downbeat) can still pinch. Resolve each
  // pinch by dropping the note that is NOT locked — preferring the later one
  // when neither is. Two locked notes cannot pinch: both survived the tier
  // below, whose floor is wider than this one's.
  const gapFloor = MIN_GAP_SEC[difficulty];
  const dropped = new Set<number>();
  let previous: { t: number; k: number } | null = null;
  for (const n of notes) {
    if (previous !== null && n.t - previous.t < gapFloor) {
      if (!isLocked(n)) {
        dropped.add(n.k);
        continue; // `previous` stands; the crowding note is gone
      }
      if (!isLocked(previous)) {
        dropped.add(previous.k);
      }
      // Both locked: keep both. The tier below already played this pair at a
      // WIDER floor, so it is playable here by construction.
    }
    previous = n;
  }
  notes = notes.filter((n) => !dropped.has(n.k));

  // --- Density-cap backstop (pattern sizes keep this rarely active). ---
  const cap = DENSITY_CAP[difficulty];
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < notes.length; i++) {
      const winStart = notes[i].t;
      const win = notes.filter((n) => n.t >= winStart && n.t < winStart + 1);
      if (win.length > cap) {
        // Drop the latest unlocked note in the window. When everything in it is
        // load-bearing the window stays over cap — an honest outcome, and one
        // the tier below already proved playable.
        const removable = [...win].reverse().find((n) => !isLocked(n));
        if (removable !== undefined) {
          notes = notes.filter((n) => n !== removable);
          changed = true;
          break;
        }
      }
    }
  }

  // --- Holds: only over gaps that are ALREADY rests. ---
  // A hold has to find its own silence in the chart — it never deletes the
  // notes it would have covered (the old transition holds did, which is how
  // hard charts ended up with FEWER notes than normal). Musically a hold
  // marks a sustained passage the chart is resting through.
  const withHolds: KeyedNote[] = notes.map((n) => ({
    ...n,
    d: 0,
    accent: n.k % S === 0,
  }));
  if (HOLDS_ALLOWED[difficulty]) {
    const holdThreshold = medianRms * HOLD_RMS_FACTOR;
    for (let i = 0; i < withHolds.length - 1; i++) {
      const cur = withHolds[i];
      const next = withHolds[i + 1];
      const gap = next.t - cur.t;
      if (gap < HOLD_MIN_GAP || gap < HOLD_MIN_GAP_BARS * barLen) continue;
      if (!isSustained(cur.t, next.t, energy, holdThreshold)) continue;
      const d = Math.min(gap - HOLD_TAIL_SEC, HOLD_MAX_BEATS * beat);
      if (d < beat) continue; // a hold shorter than a beat is just a tap
      // Emit only if the ROUNDED output still clears the loader's overlap rule.
      if (ms(next.t) >= ms(cur.t) + ms(d) + HOLD_OVERLAP_BUFFER_SEC) {
        cur.d = d;
      }
    }
  }

  return withHolds;
}

/**
 * True when every 0.5s energy block overlapping `[a, b)` has RMS >= `threshold`
 * (and there is energy to sample). Used to gate hold emission on sustained loud
 * passages — a hold through a gap where the music drops out is a lie.
 */
function isSustained(
  a: number,
  b: number,
  energy: Array<{ t: number; rms: number }>,
  threshold: number,
): boolean {
  if (energy.length === 0) return false;
  const lo = Math.max(0, Math.floor(a / BLOCK_SEC));
  const hi = Math.min(energy.length - 1, Math.floor(b / BLOCK_SEC));
  for (let i = lo; i <= hi; i++) {
    if (energy[i].rms < threshold) return false;
  }
  return true;
}
