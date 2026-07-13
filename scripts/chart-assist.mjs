#!/usr/bin/env node
/**
 * Charting aid: onset envelope + BPM/phase estimation + draft beatmap from raw PCM.
 * Reference implementation for the Phase 3 in-app detector's golden tests.
 *
 * Usage:
 *   ffmpeg -i track.mp3 -ac 1 -ar 22050 -f f32le track.f32
 *   node scripts/chart-assist.mjs --pcm track.f32 --out analysis.json \
 *     [--sr 22050] [--chart normal] [--track-id my-track] [--max-sec 150]
 *
 * Output JSON: { sr, durationSec, bpm, gridOffset, onsets: [{t, s}], energy: [{t, rms}],
 *               beatmap? (when --chart) }
 */

import { readFileSync, writeFileSync } from 'node:fs';

// ---------- args ----------
const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
}
if (!args.pcm || !args.out) {
  console.error('usage: chart-assist.mjs --pcm <f32le mono file> --out <json> [--sr 22050] [--chart <difficulty>] [--track-id <id>] [--max-sec <s>]');
  process.exit(1);
}
const SR = Number(args.sr ?? 22050);
const WINDOW = 2048;
const HOP = 512;

// ---------- load PCM ----------
const buf = readFileSync(args.pcm);
const pcm = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
const durationSec = pcm.length / SR;

// ---------- FFT (radix-2, real input via complex transform) ----------
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1;
      let cwi = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k];
        const ui = im[i + k];
        const vr = re[i + k + len / 2] * cwr - im[i + k + len / 2] * cwi;
        const vi = re[i + k + len / 2] * cwi + im[i + k + len / 2] * cwr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nwr;
      }
    }
  }
}

// ---------- spectral flux onset envelope ----------
const hann = new Float32Array(WINDOW);
for (let i = 0; i < WINDOW; i++) hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (WINDOW - 1)));

const nFrames = Math.max(0, Math.floor((pcm.length - WINDOW) / HOP) + 1);
const bins = WINDOW / 2;
let prevMag = new Float32Array(bins);
const flux = new Float32Array(nFrames);
const re = new Float32Array(WINDOW);
const im = new Float32Array(WINDOW);

for (let f = 0; f < nFrames; f++) {
  const off = f * HOP;
  for (let i = 0; i < WINDOW; i++) {
    re[i] = pcm[off + i] * hann[i];
    im[i] = 0;
  }
  fft(re, im);
  let sum = 0;
  const mag = new Float32Array(bins);
  for (let b = 0; b < bins; b++) {
    mag[b] = Math.hypot(re[b], im[b]);
    const d = mag[b] - prevMag[b];
    if (d > 0) sum += d; // half-wave rectified increase
  }
  flux[f] = sum;
  prevMag = mag;
}

// light smoothing (3-frame moving average)
const env = new Float32Array(nFrames);
for (let f = 0; f < nFrames; f++) {
  env[f] = (flux[Math.max(0, f - 1)] + flux[f] + flux[Math.min(nFrames - 1, f + 1)]) / 3;
}
const frameTime = (f) => (f * HOP + WINDOW / 2) / SR;

// ---------- peak picking (adaptive threshold) ----------
const LOCAL = Math.round((1.0 * SR) / HOP); // ±1s
const onsets = [];
for (let f = 1; f < nFrames - 1; f++) {
  if (env[f] <= env[f - 1] || env[f] < env[f + 1]) continue;
  const lo = Math.max(0, f - LOCAL);
  const hi = Math.min(nFrames, f + LOCAL);
  let mean = 0;
  for (let i = lo; i < hi; i++) mean += env[i];
  mean /= hi - lo;
  let sd = 0;
  for (let i = lo; i < hi; i++) sd += (env[i] - mean) ** 2;
  sd = Math.sqrt(sd / (hi - lo));
  if (env[f] > mean + 1.5 * sd) {
    const t = frameTime(f);
    if (onsets.length === 0 || t - onsets[onsets.length - 1].t >= 0.05) {
      onsets.push({ t: +t.toFixed(4), s: env[f] });
    }
  }
}
// normalize strengths to [0,1]
const maxS = onsets.reduce((m, o) => Math.max(m, o.s), 1e-9);
for (const o of onsets) o.s = +(o.s / maxS).toFixed(4);

// ---------- BPM via autocorrelation of the envelope ----------
const fps = SR / HOP;
let best = { bpm: 0, score: -Infinity };
for (let bpm = 60; bpm <= 200; bpm += 0.25) {
  const lag = (60 / bpm) * fps;
  const l0 = Math.round(lag);
  if (l0 < 1 || l0 >= nFrames - 1) continue;
  let score = 0;
  let n = 0;
  for (let f = 0; f + l0 < nFrames; f++) {
    score += env[f] * env[f + l0];
    n++;
  }
  score /= n;
  // mild preference for the 110–150 window typical of EDM, tie-breaking octave errors
  const pref = bpm >= 110 && bpm <= 150 ? 1.05 : 1.0;
  score *= pref;
  if (score > best.score) best = { bpm, score };
}
let bpm = best.bpm;

// ---------- refine BPM + phase by half-beat grid fit ----------
// Autocorrelation alone lands near the truth but can lock onto a sideband
// (observed: picked 126.25 where 128 fits 97% of onsets). The decider is which
// (bpm, offset) grid captures the most onset energy at half-beat resolution.
function bestOffset(candBpm) {
  const half = 60 / candBpm / 2;
  let bo = { offset: 0, score: -Infinity };
  for (let off = 0; off < 60 / candBpm; off += 0.002) {
    let s = 0;
    for (const o of onsets) {
      const k = Math.round((o.t - off) / half);
      if (k < 0) continue;
      const dist = Math.abs(o.t - (off + k * half));
      if (dist < 0.03) s += o.s;
    }
    if (s > bo.score) bo = { offset: off, score: s };
  }
  return bo;
}

const candidateSet = new Set();
for (const base of [bpm / 2, bpm, bpm * 2]) {
  if (base < 55 || base > 205) continue;
  for (let d = -4; d <= 4; d += 0.5) {
    const c = Math.round((base + d) * 2) / 2;
    if (c >= 60 && c <= 200) candidateSet.add(c);
  }
}
if (args.bpm) {
  candidateSet.clear();
  candidateSet.add(Number(args.bpm));
}
let chosen = { bpm, offset: 0, score: -Infinity };
for (const c of candidateSet) {
  const bo = bestOffset(c);
  if (bo.score > chosen.score) chosen = { bpm: c, offset: bo.offset, score: bo.score };
}
bpm = +chosen.bpm.toFixed(2);
const gridOffset = +chosen.offset.toFixed(3);

// ---------- energy curve (0.5s RMS blocks) ----------
const energy = [];
const BLOCK = Math.round(0.5 * SR);
for (let i = 0; i + BLOCK <= pcm.length; i += BLOCK) {
  let sum = 0;
  for (let j = i; j < i + BLOCK; j++) sum += pcm[j] * pcm[j];
  energy.push({ t: +(i / SR).toFixed(2), rms: +Math.sqrt(sum / BLOCK).toFixed(5) });
}

// ---------- draft chart (optional) ----------
let beatmap;
if (args.chart) {
  const difficulty = args.chart;
  const caps = { easy: 2.5, normal: 3.5, hard: 6.0 };
  const cap = caps[difficulty] ?? 3.5;
  const maxSec = Number(args['max-sec'] ?? durationSec);
  const beat = 60 / bpm;
  const half = beat / 2;

  // snap onsets to the half-beat grid; keep the strongest onset per grid slot
  const slots = new Map();
  for (const o of onsets) {
    if (o.t > maxSec - 1) continue;
    const k = Math.round((o.t - gridOffset) / half);
    if (k < 0) continue;
    const snapT = gridOffset + k * half;
    if (Math.abs(o.t - snapT) > 0.05) continue; // off-grid: not chartable at this subdivision
    const prev = slots.get(k);
    if (!prev || o.s > prev.s) slots.set(k, { t: snapT, s: o.s, k });
  }

  // median RMS as the rest threshold: slots inside low-energy blocks are dropped
  const rmsSorted = [...energy.map((e) => e.rms)].sort((a, b) => a - b);
  const medianRms = rmsSorted[Math.floor(rmsSorted.length / 2)] ?? 0;
  const rmsAt = (t) => energy[Math.min(energy.length - 1, Math.floor(t / 0.5))]?.rms ?? 0;

  let notes = [...slots.values()]
    .filter((s) => rmsAt(s.t) > medianRms * 0.45)
    .sort((a, b) => a.t - b.t);

  // density cap: sliding 1s window, drop weakest beyond cap (never drop downbeats)
  const isDownbeat = (k) => k % 8 === 0; // every 4 beats on the half-beat grid
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < notes.length; i++) {
      const winStart = notes[i].t;
      const win = notes.filter((n) => n.t >= winStart && n.t < winStart + 1);
      if (win.length > cap) {
        const removable = win.filter((n) => !isDownbeat(n.k)).sort((a, b) => a.s - b.s)[0];
        if (removable) {
          notes = notes.filter((n) => n !== removable);
          changed = true;
          break;
        }
      }
    }
  }

  beatmap = {
    trackId: args['track-id'] ?? 'unknown',
    difficulty,
    notes: notes.map((n) => ({
      t: +n.t.toFixed(3),
      ...(isDownbeat(n.k) ? { accent: true } : {}),
    })),
  };
}

const out = { sr: SR, durationSec: +durationSec.toFixed(3), bpm, gridOffset, onsets, energy };
if (beatmap) out.beatmap = beatmap;
writeFileSync(args.out, JSON.stringify(out));
if (args['emit-envelope']) {
  // Golden-test fixture for the in-app pipeline (src/analysis): envelope + onsets + energy.
  writeFileSync(
    args['emit-envelope'],
    JSON.stringify({
      sr: SR,
      hop: HOP,
      window: WINDOW,
      durationSec: +durationSec.toFixed(3),
      envelope: Array.from(env, (v) => +v.toFixed(5)),
      onsets,
      energy,
    }),
  );
}
console.log(
  `duration=${durationSec.toFixed(1)}s bpm=${bpm} gridOffset=${gridOffset} onsets=${onsets.length}` +
    (beatmap ? ` chart[${beatmap.difficulty}]=${beatmap.notes.length} notes` : ''),
);
