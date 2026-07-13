#!/usr/bin/env node
/**
 * rhythm-report — measures whether a chart has a PULSE, i.e. whether its note
 * SEQUENCE is periodic enough for a player to entrain to, independent of
 * whether each individual note sits on a real sound.
 *
 * A chart can be 100% "on the grid" and still feel completely out of sync:
 * rhythm perception locks onto repeating INTERVALS (isochrony), not onto
 * isolated coincidences. These metrics quantify that:
 *
 *   pulse%   share of inter-note gaps equal to the modal gap. ~1.0 = steady
 *            pulse (metronomic, entrainable). Low = aperiodic sprinkle.
 *   run      longest streak of consecutive IDENTICAL gaps — how long the
 *            player gets to stay locked before the pattern breaks.
 *   onbeat%  notes on the beat vs on a subdivision of it.
 *   uniq/bar distinct per-bar slot patterns / bars-with-notes. Low = the same
 *            figure repeats bar after bar (learnable); high = every bar is a
 *            new pattern (nothing to learn).
 *   offgrid  max |t - nearest grid position| in ms — sanity check that the
 *            chart is on its own declared grid.
 *
 * EVERY metric counts on the TRACK'S OWN grid (registry `grid`, measured by
 * analysis/groove.ts): a "gap of 1" is one grid step of this track — a 16th here,
 * a triplet 8th there, a swung 16th somewhere else. This tool used to assume a
 * half-beat lattice for everything, which made a correct compound chart look
 * 83ms off-grid and aperiodic: a statement about the ruler, not about the chart.
 *
 * Usage:
 *   node scripts/rhythm-report.mjs                    # worktree charts
 *   node scripts/rhythm-report.mjs --ref=HEAD         # charts at a git rev
 *   node scripts/rhythm-report.mjs --compare          # worktree vs HEAD table
 *   node scripts/rhythm-report.mjs --track=bit-quest --diff=hard --dump
 *        # per-note dump: slot position within the bar + gap to previous note
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const TRACK_DIR = 'src/data/tracks';
const DIFFS = ['easy', 'normal', 'hard'];

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  }),
);

function readAt(ref, path) {
  if (!ref) return readFileSync(path, 'utf8');
  return execFileSync('git', ['show', `${ref}:${path}`], { encoding: 'utf8' });
}

function loadCorpus(ref) {
  const meta = JSON.parse(readAt(ref, `${TRACK_DIR}/registry-meta.json`));
  const corpus = [];
  for (const m of meta) {
    for (const diff of DIFFS) {
      let raw;
      try {
        raw = readAt(ref, `${TRACK_DIR}/${m.id}.${diff}.json`);
      } catch {
        continue; // track absent at this ref
      }
      corpus.push({ meta: m, diff, notes: JSON.parse(raw).notes });
    }
  }
  return corpus;
}

/**
 * The track's own slot lattice: `positions` grid points per beat, taken from the
 * MEASURED groove (registry `grid`). Older registries have no grid; those tracks
 * fall back to half-beats, which is what they were generated on.
 *
 * Everything below counts in slots, so "gap = 1" means "one grid step of THIS
 * track" — a 16th on a 16th grid, a triplet 8th on a compound one. Measuring a
 * triplet chart against a half-beat lattice (what this tool used to do) reports
 * every note as 83ms off-grid and every interval as noise, which says nothing
 * about the chart and everything about the ruler.
 */
function lattice(meta) {
  const beat = 60 / meta.bpm;
  const fractions = Array.isArray(meta.grid) && meta.grid.length > 0 ? meta.grid : [0, 0.5];
  const positions = fractions.length;
  return {
    beat,
    fractions,
    positions,
    slotsPerBar: 4 * positions,
    /** Nearest slot index to `t`, and how far off it is (seconds). */
    nearest(t) {
      const beatsIn = (t - meta.gridOffset) / beat;
      const k0 = Math.floor(beatsIn);
      let bestSlot = 0;
      let bestErr = Infinity;
      for (let k = k0 - 1; k <= k0 + 1; k++) {
        for (let i = 0; i < positions; i++) {
          const err = Math.abs(meta.gridOffset + (k + fractions[i]) * beat - t);
          if (err < bestErr) {
            bestErr = err;
            bestSlot = k * positions + i;
          }
        }
      }
      return { slot: bestSlot, errSec: bestErr };
    },
  };
}

function analyze({ meta, notes }) {
  if (notes.length < 2) return null;
  const grid = lattice(meta);
  const S = grid.slotsPerBar;

  // Slot index of each note on the track's OWN grid, plus its distance from it.
  let maxOffGridMs = 0;
  const slots = notes.map((n) => {
    const { slot, errSec } = grid.nearest(n.t);
    const off = errSec * 1000;
    if (off > maxOffGridMs) maxOffGridMs = off;
    return slot;
  });

  // Inter-onset intervals in grid steps.
  const iois = [];
  for (let i = 1; i < slots.length; i++) iois.push(slots[i] - slots[i - 1]);
  const hist = new Map();
  for (const g of iois) hist.set(g, (hist.get(g) ?? 0) + 1);
  const sortedHist = [...hist.entries()].sort((a, b) => b[1] - a[1]);
  const [modalGap, modalCount] = sortedHist[0];
  const pulseShare = modalCount / iois.length;

  // Longest streak of identical consecutive gaps: how long entrainment holds.
  let bestRun = 1;
  let run = 1;
  for (let i = 1; i < iois.length; i++) {
    run = iois[i] === iois[i - 1] ? run + 1 : 1;
    if (run > bestRun) bestRun = run;
  }

  const onBeat =
    slots.filter((k) => (((k % grid.positions) + grid.positions) % grid.positions) === 0).length /
    slots.length;

  // Per-bar slot-occupancy patterns.
  const bars = new Map();
  for (const k of slots) {
    const bar = Math.floor(k / S);
    bars.set(bar, (bars.get(bar) ?? 0) | (1 << (((k % S) + S) % S)));
  }
  const patterns = new Set(bars.values());
  const uniqPerBar = patterns.size / bars.size;

  return {
    n: notes.length,
    pulseShare,
    modalGap,
    bestRun,
    onBeat,
    uniqPerBar,
    maxOffGridMs,
    groove: meta.groove ?? 'binary-2',
    top3: sortedHist
      .slice(0, 3)
      .map(([g, c]) => `${g}×${((c / iois.length) * 100).toFixed(0)}%`)
      .join(' '),
  };
}

function fmt(r) {
  if (!r) return 'n<2';
  return [
    r.groove.padEnd(10),
    String(r.n).padStart(4),
    (r.pulseShare * 100).toFixed(0).padStart(6) + '%',
    String(r.modalGap).padStart(5),
    String(r.bestRun).padStart(4),
    (r.onBeat * 100).toFixed(0).padStart(7) + '%',
    r.uniqPerBar.toFixed(2).padStart(8),
    r.maxOffGridMs.toFixed(0).padStart(7),
    '  ' + r.top3,
  ].join(' ');
}

const HEADER =
  `${'track'.padEnd(30)} ${'diff'.padEnd(6)} ${'groove'.padEnd(10)} notes pulse% modal  run onbeat% uniq/bar offgrid  top gaps(grid steps)`;

function report(ref, label) {
  const corpus = loadCorpus(ref);
  console.log(`\n=== ${label} ===`);
  console.log(HEADER);
  const acc = { pulse: 0, run: 0, onbeat: 0, uniq: 0, offgrid: 0, n: 0 };
  for (const entry of corpus) {
    if (args.track && entry.meta.id !== args.track) continue;
    if (args.diff && entry.diff !== args.diff) continue;
    const r = analyze(entry);
    console.log(`${entry.meta.id.padEnd(30)} ${entry.diff.padEnd(6)} ${fmt(r)}`);
    if (r) {
      acc.pulse += r.pulseShare;
      acc.run += r.bestRun;
      acc.onbeat += r.onBeat;
      acc.uniq += r.uniqPerBar;
      acc.offgrid += r.maxOffGridMs;
      acc.n++;
    }
  }
  if (acc.n > 1) {
    console.log(
      `${'MEAN'.padEnd(30)} ${''.padEnd(6)} ${''.padEnd(10)}      ${((acc.pulse / acc.n) * 100).toFixed(0).padStart(6)}%       ${(acc.run / acc.n).toFixed(1).padStart(4)} ${((acc.onbeat / acc.n) * 100).toFixed(0).padStart(7)}% ${(acc.uniq / acc.n).toFixed(2).padStart(8)} ${acc.offgrid.toFixed(0).padStart(7)}`,
    );
  }
}

if (args.dump) {
  const ref = args.ref === true ? 'HEAD' : args.ref || null;
  const corpus = loadCorpus(ref);
  const entry = corpus.find((e) => e.meta.id === args.track && e.diff === (args.diff ?? 'normal'));
  if (!entry) {
    console.error('track/diff not found');
    process.exit(1);
  }
  const grid = lattice(entry.meta);
  const S = grid.slotsPerBar;
  let prevK = null;
  console.log(
    `${entry.meta.id} ${entry.diff} @ ${entry.meta.bpm} bpm  groove ${entry.meta.groove ?? 'binary-2'} ` +
      `[${grid.fractions.map((f) => f.toFixed(3)).join(' ')}]  (pos = slot within bar 0..${S - 1}; pos % ${grid.positions} === 0 is ON a beat)`,
  );
  for (const n of entry.notes) {
    const { slot: k } = grid.nearest(n.t);
    const pos = ((k % S) + S) % S;
    const gap = prevK === null ? '' : `gap=${k - prevK}`;
    console.log(
      `t=${n.t.toFixed(3).padStart(8)}  bar=${String(Math.floor(k / S)).padStart(4)} pos=${String(pos).padStart(2)} ${pos % grid.positions === 0 ? 'BEAT' : ' off'}  ${gap}`,
    );
    prevK = k;
  }
  process.exit(0);
}

if (args.compare) {
  report(null, 'WORKTREE (chart-grammar-rework, uncommitted)');
  report(args.ref === true ? 'HEAD' : args.ref || 'HEAD', 'COMMITTED (main / HEAD)');
} else {
  const ref = args.ref === true ? 'HEAD' : args.ref || null;
  report(ref, ref ?? 'WORKTREE');
}
