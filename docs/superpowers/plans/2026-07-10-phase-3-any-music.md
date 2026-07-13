# CodeBeat Phase 3 — Any Music Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Review cadence: TDD + self-review per task, controller gates per task, ONE batch review after Tasks 1–3 (the DSP cluster), final whole-branch review via multi-agent workflow before merge.

**Goal:** Drop in any steady-tempo electronic track: client-side analysis (decode → onset envelope → BPM/phase → beatmap generation) with caching, an Upload screen, and a validation gate against the hand-made charts.

**Architecture:** The analysis pipeline is pure TS mirroring `scripts/chart-assist.mjs` (the validated reference implementation — BPM 128/offset 0.016 ground truth for the bundled track). Pure stages (onsets/tempo/generate) are golden-tested headless against a committed onset-envelope fixture (~20KB, generated from the real track by the reference tool) — no audio decoding in unit tests. Decoding and orchestration run in a Web Worker with progress messages. Results cache in the existing IndexedDB stores (`audio` keyed by SHA-256, `beatmaps` keyed by [hash, difficulty]) — deterministic given (hash, difficulty).

**Tech Stack:** As Phase 2. No new runtime deps (hand-rolled FFT, crypto.subtle for hashing, Vite `?worker`).

## Global Constraints

- All prior Global Constraints stay binding.
- Analysis parameters (fixed, from the reference implementation): mono 22050Hz; STFT window 2048, hop 512, Hann; half-wave-rectified spectral flux, 3-frame moving average; adaptive peak threshold mean+1.5σ over ±1s, 50ms min onset separation; BPM search 60–200 via autocorrelation THEN grid-fit refinement over candidates {best/2, best, best×2} ± 4 in 0.5 steps, offset scan step 2ms, snap tolerance 30ms (the refinement is mandatory — raw autocorrelation picked 126.25 where 128 fit 96.8% of onsets).
- Generation (per difficulty): snap onsets to half-beat grid (50ms tolerance), strongest-per-slot; rest filter: drop slots whose 0.5s-block RMS < 0.45 × median RMS **of the analyzed span**; density caps easy 2.5 / normal 3.5 / hard 6.0 notes per sliding 1s (downbeats never dropped); accents on downbeats (every 4th beat from gridOffset); holds (hard only, v1): gap ≥ 1.0s with sustained RMS ≥ 0.35 × median → duration min(gap − 0.36, 2 beats), min 1 beat, must satisfy the loader's hold-overlap rule.
- Determinism: identical (file bytes, difficulty) → identical beatmap. No randomness, no Date.
- Upload caps: 15MB file size, 8 minutes duration — reject with friendly errors before analysis.
- Analysis runs in a Web Worker; the main thread only sends the File/ArrayBuffer... EXCEPTION: `decodeAudioData` requires a main-thread-adjacent AudioContext in some browsers — decode via `OfflineAudioContext` on the MAIN thread (it's async and doesn't block), then transfer the mono Float32Array to the worker (transferable) for the heavy STFT/tempo/generate stages. Progress protocol: worker posts `{stage: 'onsets'|'tempo'|'generate', pct}`; main thread renders the bar.
- Quality gate (golden tests): on the bundled track's envelope fixture — BPM = 128 ± 0.5; |gridOffset − 0.016| ≤ 0.03; generated normal chart matches ≥ 60% of the hand-made normal chart's note times within 30ms and violates no density cap.
- "Your audio never leaves your device" copy on the Upload screen.
- ASCII, strict TS, all gates green every commit.

## File Structure

```
src/analysis/
  fft.ts          # radix-2 FFT (pure)                         (Task 1)
  onsets.ts       # STFT + flux envelope + peak picking (pure) (Task 1)
  tempo.ts        # autocorr + grid-fit refinement (pure)      (Task 2)
  generate.ts     # (onsets, grid, energy, difficulty) → RawBeatmap-shaped notes (pure) (Task 3)
  pipeline.ts     # orchestration: PCM → {bpm, gridOffset, onsets, energy, beatmaps} (pure, progress callback) (Task 4)
  analysis.worker.ts  # worker wrapper around pipeline (Task 4)
  decode.ts       # File → mono 22050 Float32Array via OfflineAudioContext (main thread) (Task 4)
src/persistence/db.ts   # + audio blob & beatmap cache APIs (Task 5)
src/game/hash.ts        # sha-256 hex of ArrayBuffer via crypto.subtle (Task 5)
src/ui/screens/Upload.tsx  # upload + progress + cached list + difficulty + play (Task 6)
src/data/fixtures/edm-envelope.json  # controller-provided envelope fixture (Tasks 2-3 goldens)
e2e/upload.spec.ts      # synthetic-WAV upload flow (Task 7)
```

---

### Task 1: FFT + onset envelope (`analysis/fft.ts`, `analysis/onsets.ts`)

**Produces:**
```ts
// fft.ts
export function fftInPlace(re: Float32Array, im: Float32Array): void; // radix-2, length power of 2, throws otherwise

// onsets.ts
export interface OnsetAnalysis {
  /** Smoothed spectral-flux envelope, one value per STFT frame. */
  envelope: Float32Array;
  /** Seconds per frame center: frameTime(i) = (i * HOP + WINDOW/2) / sr. */
  frameTimes: Float32Array;
  /** Picked onsets, strength normalized to [0,1]. */
  onsets: Array<{ t: number; s: number }>;
  /** 0.5s-block RMS energy curve. */
  energy: Array<{ t: number; rms: number }>;
}
export const STFT_WINDOW = 2048; export const STFT_HOP = 512;
export function analyzeOnsets(pcm: Float32Array, sampleRate: number, onProgress?: (pct: number) => void): OnsetAnalysis;
```
Port `scripts/chart-assist.mjs` faithfully (window/hop/Hann/flux/smoothing/threshold/min-separation/energy). `onProgress` called every ~200 frames with fraction of frames done.

**Tests (synthetic, no audio files):** FFT: impulse → flat magnitude; sine at bin k → peak at k; throws on non-power-of-2. Onsets: silence → zero onsets; a click train at 2Hz over 5s of 22050Hz PCM (write the generator in the test: 1-sample impulses through a short decay) → onsets within 30ms of each click, count exact; strengths normalized ≤ 1; energy curve length = floor(duration/0.5); envelope length = frame count formula.

Commit: `feat: FFT and spectral-flux onset analysis`

---

### Task 2: Tempo estimation (`analysis/tempo.ts`)

**Controller-provided:** `src/data/fixtures/edm-envelope.json` — `{ sr, hop, window, envelope: number[], onsets: [{t,s}], energy: [{t,rms}] }` generated by the reference tool from the bundled track (committed before dispatch).

**Produces:**
```ts
export interface TempoEstimate { bpm: number; gridOffset: number; confidence: number; }
/** confidence = grid-fit onset-energy fraction in [0,1] (fraction of onset strength within 30ms of the half-beat grid). */
export function estimateTempo(onsets: Array<{t:number;s:number}>, envelope: Float32Array, framesPerSecond: number): TempoEstimate;
```
Autocorrelation over 60–200 BPM (0.25 steps) on the envelope, then the mandatory grid-fit refinement (Global Constraints) using the onsets. Also export the internal `gridFitScore(onsets, bpm, offset)` for tests.

**Tests:** synthetic: onsets exactly every 0.46875s (128 BPM) with offset 0.1 → bpm 128 ± 0.1, offset 0.1 ± 0.005, confidence > 0.9; octave trap: onsets alternating strong/weak at 8th notes of 64 BPM → grid-fit picks the tempo whose half-beat grid captures the energy (assert refinement beats raw autocorr — construct the case, assert final bpm). GOLDEN: load the fixture → bpm 128 ± 0.5, |offset − 0.016| ≤ 0.03, confidence ≥ 0.9.

Commit: `feat: tempo estimation with grid-fit refinement`

---

### Task 3: Beatmap generation (`analysis/generate.ts`)

**Produces:**
```ts
export interface GenerateInput {
  onsets: Array<{t:number;s:number}>; energy: Array<{t:number;rms:number}>;
  bpm: number; gridOffset: number; durationSec: number;
}
/** Returns notes in the RawBeatmap JSON shape ({t, d?, accent?}), sorted, deterministic. */
export function generateNotes(input: GenerateInput, difficulty: Difficulty): Array<{t:number; d?:number; accent?:boolean}>;
```
Implements the Generation constraints verbatim (snap/strongest-per-slot/rest filter with median over the analyzed span/density caps with downbeat protection/accents/holds hard-only + overlap rule).

**Tests:** synthetic grids (assert snapping, rest dropping, cap enforcement via sliding window, downbeat survival, hold emission + overlap safety). GOLDEN (fixture + bpm 128/offset 0.016/duration 105.04): normal chart matches ≥ 60% of `src/data/tracks/edm-detection-mode.normal.json` note times within 30ms; all three difficulties respect caps; determinism (two calls deep-equal).

Commit: `feat: difficulty-capped beatmap generation`

---

### Task 4: Decode + worker pipeline (`analysis/decode.ts`, `pipeline.ts`, `analysis.worker.ts`)

**Produces:**
```ts
// decode.ts (main thread)
export interface DecodedAudio { pcm: Float32Array; sampleRate: 22050; durationSec: number; }
export function decodeAudioFile(file: File): Promise<DecodedAudio>; // OfflineAudioContext resample to mono 22050; throws on >15MB, >480s, or undecodable — each with a distinct message

// pipeline.ts (pure)
export interface AnalysisResult {
  bpm: number; gridOffset: number; confidence: number; durationSec: number;
  beatmaps: Record<Difficulty, Array<{t:number; d?:number; accent?:boolean}>>;
}
export function runPipeline(pcm: Float32Array, sampleRate: number, durationSec: number, onProgress?: (stage: string, pct: number) => void): AnalysisResult;

// analysis.worker.ts
// onmessage: { pcm (transferred), sampleRate, durationSec } → progress posts {type:'progress', stage, pct} → final {type:'done', result} | {type:'error', message}
export function analyzeInWorker(decoded: DecodedAudio, onProgress: (stage: string, pct: number) => void): Promise<AnalysisResult>; // wrapper that spawns the worker (Vite ?worker import), transfers the buffer
```
**Tests:** pipeline unit-tested in node with the click-train generator from Task 1 (end-to-end pure path: pcm → result with expected bpm and non-empty normal chart) + fixture-free determinism. decode/worker are browser-only (e2e).

Commit: `feat: decode and worker-based analysis pipeline`

---

### Task 5: Audio + beatmap caching (`persistence/db.ts` extension, `game/hash.ts`)

**Produces:**
```ts
// hash.ts
export function sha256Hex(data: ArrayBuffer): Promise<string>; // crypto.subtle

// db.ts additions
export interface CachedTrack { fileHash: string; name: string; sizeBytes: number; durationSec: number; bpm: number; gridOffset: number; confidence: number; addedAt: number; blob: Blob; }
export async function saveTrack(rec: CachedTrack): Promise<void>;          // 'audio' store, key = fileHash
export async function listTracks(): Promise<Omit<CachedTrack,'blob'>[]>;   // newest first, no blobs
export async function getTrackBlob(fileHash: string): Promise<Blob | null>;
export type RawNotes = Array<{t:number; d?:number; accent?:boolean}>;
export async function saveCachedBeatmap(fileHash: string, difficulty: Difficulty, notes: RawNotes): Promise<void>; // 'beatmaps' store, key [fileHash, difficulty]
export async function getCachedBeatmap(fileHash: string, difficulty: Difficulty): Promise<RawNotes | null>;
```
Same graceful-degradation contract as scores. Tests with fake-indexeddb: round-trips, listTracks ordering + blob omission, cache hit/miss, degradation.

Commit: `feat: audio blob and beatmap caching in IndexedDB`

---

### Task 6: Upload screen + session integration

**Files:** Create `src/ui/screens/Upload.tsx`; modify `App.tsx`, `Menu.tsx` (Upload nav), `Game.tsx`/session config (accept a TrackMeta built from analysis + a Beatmap parsed via the existing `parseBeatmap` — reuse it: wrap generated notes as `{trackId: fileHash, difficulty, notes}`), `src/style.css` (additive).

Flow: file input (accept audio/*) → size/duration validation errors inline → hash → cache check (hit: skip analysis, show "cached") → decode (progress "Decoding…") → worker analysis (staged progress bar) → save track + 3 beatmaps → difficulty select (easy/normal/hard buttons + confidence display; confidence < 0.55 shows a "this track may not chart well" warning) → Play (audioUrl = `URL.createObjectURL(blob)`, revoked on session dispose — thread through). Cached tracks list (name, duration, bpm, date) with Play (re-select difficulty) and the privacy copy. Keep React chrome-only: analysis calls live in a small plain-TS `uploadController` inside the screen file or adjacent — implementer's judgment, documented.

Gates incl. e2e staying green.
Commit: `feat: upload flow with client-side analysis, caching, difficulty select`

---

### Task 7: Upload e2e + CI

**Files:** Create `e2e/upload.spec.ts`; modify `.github/workflows/ci.yml` only if needed.

The test generates a WAV in-test (Node: 16-bit PCM mono 22050Hz, 20s click track at 120 BPM — write a tiny wav-encoder helper in the spec) → `setInputFiles` → progress appears → difficulty select appears with plausible BPM (120 ± 2 displayed or via a data attribute) → Play → editor + overlay visible, judgments occur (reuse gameloop patterns) → quit. Second test: re-upload same file → cached path (no analysis progress, immediate difficulty select). Non-vacuous baselines throughout.

Commit: `test: upload-analyze-play e2e with synthetic WAV`

---

## Acceptance (Phase 3 gate)

- All gates green (typecheck, unit incl. goldens, e2e ×2, build).
- Five-track validation workflow (controller-run, after merge candidate): 5 varied electronic tracks through the reference tool vs the in-app pipeline outputs — ≥4/5 must produce BPM within 1 of reference, confidence ≥ 0.55, cap-respecting charts. Results recorded in the ledger; failures spawn fix tasks before merge.
- User playtest: upload a real track, feel the chart musicality (deferred per continuous-build directive).
