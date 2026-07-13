import { useEffect, useRef, useState } from 'react';
import { decodeToMono22050, findCandidatesInWorker } from '../../analysis/decode';
import { MIN_GAP_SEC } from '../../analysis/generate';
import type { Difficulty } from '../../core/types';
import {
  deleteChartOverride,
  getChartOverride,
  saveChartOverride,
  type RawNotes,
} from '../../persistence/db';
import { loadSettings } from '../../persistence/settings';
import { computeRmsEnvelope, formatTimecode } from '../inspect/envelope';
import {
  DUPLICATE_GAP_SEC,
  addMarks,
  hitTest,
  insertNote,
  removeAt,
  snapTime,
  toggleAccent,
} from '../inspect/editing';

/**
 * Chart editor (grown out of the read-only inspector): listen to a track while
 * watching its chart against the audio energy and the beat grid, then CHANGE
 * it — drop M-marks and fold them in as notes, click the note lane to add or
 * delete, and save the result as a per-difficulty override that every play
 * mode uses instead of the generated chart. Reset restores the default.
 *
 * Two things here exist because the generator alone could not be made to chart
 * like a human, and were built to give the human the machine's precision instead
 * of the machine the human's taste:
 *
 *  - The GRID is the track's measured groove (see analysis/groove.ts), so snap
 *    pulls a tap onto a position this music actually plays — a triplet 8th on a
 *    compound track, a swung 16th on a shuffle. Snapping to half-beats (what
 *    this editor did first) moved correctly-tapped notes as much as 113ms AWAY
 *    from the music.
 *  - CANDIDATES are the lead-voice onsets (analysis/onsets.ts): every attack of
 *    the melody and the things over the bass, drawn as ghost ticks. Clicking one
 *    charts it exactly where the music strikes — no motor latency, no jitter.
 *    Which of them belong in the chart stays entirely the player's call.
 */
export interface InspectSelection {
  trackId: string;
  title: string;
  bpm: number;
  gridOffset: number;
  /** The track's measured groove: beat-relative note positions (groove.ts). */
  grid: readonly number[];
  audio: { kind: 'url'; url: string } | { kind: 'blob'; blob: Blob };
  /** Shipped/generated chart per difficulty; null = that tier has no default. */
  defaults: Record<Difficulty, RawNotes | null>;
}

export interface InspectProps {
  selection: InspectSelection;
  initialDifficulty: Difficulty;
  onBack(): void;
}

/** Seconds of timeline shown around the playhead. */
const WINDOW_SEC = 8;
/** The top band of the timeline is the note lane: clicks there edit, not seek. */
const LANE_BAND_FRAC = 0.32;
/** Click-to-delete tolerance, in pixels along the timeline. */
const HIT_TOLERANCE_PX = 10;
/** Click-to-accept tolerance for a ghost candidate, in pixels. */
const CANDIDATE_TOLERANCE_PX = 8;
/** Edit steps kept per difficulty (a chart session, not a text editor). */
const UNDO_LIMIT = 100;

const DIFFICULTIES: readonly Difficulty[] = ['easy', 'normal', 'hard'];

interface Loaded {
  buffer: AudioBuffer;
  envelope: Float32Array;
  envBlockSec: number;
}

/** A lead-voice onset the player may chart with one click. */
interface Candidate {
  t: number;
  /** Normalized strength in [0,1] — drawn as tick height. */
  s: number;
}

/**
 * How close a note has to be for a candidate to read as "already charted":
 * HALF A GRID STEP, floored at the duplicate gap. With snap on, charting a
 * candidate moves it to the nearest grid position — up to half a step away — so
 * a fixed 50ms test would leave the ghost lit and invite a second click that
 * `insertNote` then silently refuses.
 */
function takenToleranceSec(fractions: readonly number[], beatSec: number): number {
  if (fractions.length < 2) return Math.max(DUPLICATE_GAP_SEC, 0.5 * beatSec);
  let step = 1 - fractions[fractions.length - 1]; // the wrap into the next beat
  for (let i = 1; i < fractions.length; i++) {
    step = Math.min(step, fractions[i] - fractions[i - 1]);
  }
  return Math.max(DUPLICATE_GAP_SEC, 0.5 * step * beatSec);
}

/** Per-difficulty editing state; drafts are immutable snapshots (see editing.ts). */
interface TierState {
  draft: RawNotes;
  undo: RawNotes[];
  dirty: boolean;
  /** An override for this tier is saved in IndexedDB. */
  overridden: boolean;
}

type Charts = Record<Difficulty, TierState>;

export function Inspect({ selection, initialDifficulty, onBack }: InspectProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [markers, setMarkers] = useState<number[]>([]);
  const [copied, setCopied] = useState(false);
  const [difficulty, setDifficulty] = useState<Difficulty>(initialDifficulty);
  const [charts, setCharts] = useState<Charts | null>(null);
  const [snap, setSnap] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  /** null = still analyzing; [] = analyzed, nothing found. */
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [candidateError, setCandidateError] = useState<string | null>(null);
  const [showCandidates, setShowCandidates] = useState(true);

  // Audio machinery lives in refs: it must survive re-renders untouched.
  const ctxRef = useRef<AudioContext | null>(null);
  const timecodeRef = useRef<HTMLSpanElement>(null);
  // Read by the rAF renderer and window key handler without re-subscribing.
  const markersRef = useRef<number[]>([]);
  const draftRef = useRef<RawNotes>([]);
  const difficultyRef = useRef<Difficulty>(initialDifficulty);
  const loadedRef = useRef<Loaded | null>(null);
  const candidatesRef = useRef<Candidate[]>([]);
  const showCandidatesRef = useRef(true);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const playingRef = useRef(false);
  /** Song position when paused; while playing, add (ctxTime - startedCtx). */
  const offsetRef = useRef(0);
  const startedCtxRef = useRef(0);

  function songTime(): number {
    const ctx = ctxRef.current;
    if (!ctx || !playingRef.current) return offsetRef.current;
    return offsetRef.current + (ctx.currentTime - startedCtxRef.current);
  }

  function stopSource(): void {
    const source = sourceRef.current;
    sourceRef.current = null;
    if (source) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
      source.disconnect();
    }
  }

  function pause(): void {
    if (!playingRef.current) return;
    offsetRef.current = songTime();
    playingRef.current = false;
    setPlaying(false);
    stopSource();
  }

  function playFrom(offsetSec: number): void {
    const ctx = ctxRef.current;
    const data = loadedRef.current;
    if (!ctx || !data) return;
    stopSource();
    const clamped = Math.max(0, Math.min(offsetSec, data.buffer.duration - 0.01));
    const source = ctx.createBufferSource();
    source.buffer = data.buffer;
    source.connect(ctx.destination);
    source.onended = () => {
      // Natural end: park the playhead at the end, paused.
      if (sourceRef.current === source) {
        offsetRef.current = data.buffer.duration;
        playingRef.current = false;
        setPlaying(false);
        sourceRef.current = null;
      }
    };
    source.start(0, clamped);
    sourceRef.current = source;
    offsetRef.current = clamped;
    startedCtxRef.current = ctx.currentTime;
    playingRef.current = true;
    setPlaying(true);
  }

  function togglePlay(): void {
    if (playingRef.current) pause();
    else playFrom(offsetRef.current);
  }

  function seekTo(seconds: number): void {
    const data = loadedRef.current;
    if (!data) return;
    const clamped = Math.max(0, Math.min(seconds, data.buffer.duration));
    if (playingRef.current) playFrom(clamped);
    else offsetRef.current = clamped;
  }

  function addMarker(): void {
    // A tap lands late by the listener's whole input chain (motor + audio
    // output latency) — the exact sum the calibration wizard measures.
    // Subtract it so the marker sits where the beat was HEARD, not where the
    // keypress arrived (~100-200ms later on typical setups).
    const offsetSec = loadSettings().userOffsetMs / 1000;
    const t = Math.max(0, songTime() - offsetSec);
    setMarkers((prev) => [...prev, t].sort((a, b) => a - b));
  }

  /** Applies an edit to the ACTIVE tier's draft, recording the undo step. */
  function applyEdit(edit: (draft: RawNotes) => RawNotes): void {
    const tier = difficultyRef.current;
    setCharts((prev) => {
      if (prev === null) return prev;
      const state = prev[tier];
      const next = edit(state.draft);
      if (next === state.draft) return prev;
      return {
        ...prev,
        [tier]: {
          ...state,
          draft: next,
          undo: [...state.undo.slice(-(UNDO_LIMIT - 1)), state.draft],
          dirty: true,
        },
      };
    });
  }

  function undoEdit(): void {
    const tier = difficultyRef.current;
    setCharts((prev) => {
      if (prev === null) return prev;
      const state = prev[tier];
      const last = state.undo[state.undo.length - 1];
      if (last === undefined) return prev;
      return {
        ...prev,
        [tier]: { ...state, draft: last, undo: state.undo.slice(0, -1), dirty: true },
      };
    });
  }

  function applyMarks(): void {
    // Computed OUTSIDE the state updater: updaters run at render time, so a
    // result captured inside one would not be readable here.
    if (charts === null || markers.length === 0) return;
    const result = addMarks(charts[difficulty].draft, markers, {
      snap,
      bpm: selection.bpm,
      gridOffset: selection.gridOffset,
      grid: selection.grid,
    });
    if (result.added > 0) applyEdit(() => result.notes);
    setMarkers([]);
    setNotice(
      `Added ${result.added} note${result.added === 1 ? '' : 's'}` +
        (result.skipped > 0
          ? ` · ${result.skipped} mark${result.skipped === 1 ? '' : 's'} already had a note`
          : ''),
    );
  }

  /**
   * Charts every visible candidate at once, thinned to what the tier's hands can
   * actually play (MIN_GAP_SEC). A dense mix has more lead-voice attacks per
   * second than anyone can type, so an unthinned bulk accept would hand back an
   * unplayable chart from one click; the skipped count says exactly what the
   * floor removed, so nothing is dropped silently.
   */
  function acceptVisibleCandidates(): void {
    if (charts === null || candidates === null || candidates.length === 0) return;
    const tNow = songTime();
    const from = tNow - WINDOW_SEC / 2;
    const to = tNow + WINDOW_SEC / 2;
    const visible = candidates.filter((c) => c.t >= from && c.t <= to).map((c) => c.t);
    if (visible.length === 0) {
      setNotice('No candidates in view.');
      return;
    }
    const result = addMarks(charts[difficulty].draft, visible, {
      snap,
      bpm: selection.bpm,
      gridOffset: selection.gridOffset,
      grid: selection.grid,
      minGapSec: MIN_GAP_SEC[difficulty],
    });
    if (result.added > 0) applyEdit(() => result.notes);
    setNotice(
      `Added ${result.added} note${result.added === 1 ? '' : 's'} from candidates` +
        (result.skipped > 0
          ? ` · ${result.skipped} skipped (already charted, or closer than ${Math.round(
              MIN_GAP_SEC[difficulty] * 1000,
            )}ms — unplayable on ${difficulty})`
          : ''),
    );
  }

  async function saveDraft(): Promise<void> {
    const tier = difficultyRef.current;
    const state = charts?.[tier];
    if (state === undefined) return;
    try {
      await saveChartOverride(selection.trackId, tier, state.draft);
      setCharts((prev) =>
        prev === null
          ? prev
          : { ...prev, [tier]: { ...prev[tier], dirty: false, overridden: true } },
      );
      setNotice(`Saved: ${tier} chart now uses your edit (${state.draft.length} notes)`);
    } catch (err) {
      setNotice(`Save FAILED — your edit is not stored: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function resetToDefault(): Promise<void> {
    const tier = difficultyRef.current;
    const state = charts?.[tier];
    if (state === undefined) return;
    if (!window.confirm(`Reset the ${tier} chart to the default? (Undo can bring your edit back until you leave.)`)) {
      return;
    }
    try {
      if (state.overridden) await deleteChartOverride(selection.trackId, tier);
      setCharts((prev) => {
        if (prev === null) return prev;
        const current = prev[tier];
        return {
          ...prev,
          [tier]: {
            draft: selection.defaults[tier] ?? [],
            undo: [...current.undo.slice(-(UNDO_LIMIT - 1)), current.draft],
            dirty: false,
            overridden: false,
          },
        };
      });
      setNotice(`Reset: ${tier} chart is back to the default`);
    } catch (err) {
      setNotice(`Reset FAILED — the saved edit still applies: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function guardedBack(): void {
    const anyDirty = charts !== null && DIFFICULTIES.some((d) => charts[d].dirty);
    if (anyDirty && !window.confirm('Discard unsaved chart edits?')) return;
    onBack();
  }

  // Load + decode once per selection, then find the lead-voice candidates.
  useEffect(() => {
    let cancelled = false;
    const ctx = new AudioContext();
    ctxRef.current = ctx;
    setCandidates(null);
    setCandidateError(null);
    void (async () => {
      try {
        const bytes =
          selection.audio.kind === 'url'
            ? await (await fetch(selection.audio.url)).arrayBuffer()
            : await selection.audio.blob.arrayBuffer();
        // decodeAudioData DETACHES its input, and the candidate pass needs the
        // encoded bytes too (at a different sample rate). Copy before decoding.
        const forAnalysis = bytes.slice(0);
        const buffer = await ctx.decodeAudioData(bytes);
        if (cancelled) return;
        const envBlockSec = 0.02;
        const envelope = computeRmsEnvelope(
          buffer.getChannelData(0),
          buffer.sampleRate,
          envBlockSec,
        );
        loadedRef.current = { buffer, envelope, envBlockSec };
        setLoaded(true);

        // The timeline is already usable; candidates arrive when they arrive.
        // A failure here costs the ghosts, never the editor — report and move on.
        try {
          const decoded = await decodeToMono22050(forAnalysis);
          const onsets = await findCandidatesInWorker(decoded);
          if (!cancelled) setCandidates(onsets);
        } catch (err) {
          if (!cancelled) {
            setCandidates([]);
            setCandidateError(err instanceof Error ? err.message : String(err));
          }
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
      stopSource();
      playingRef.current = false;
      loadedRef.current = null;
      ctxRef.current = null;
      void ctx.close().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);

  // Editing state: each tier starts from its saved override, else the default.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next = {} as Charts;
      for (const tier of DIFFICULTIES) {
        const override = await getChartOverride(selection.trackId, tier);
        next[tier] = {
          draft: override ?? selection.defaults[tier] ?? [],
          undo: [],
          dirty: false,
          overridden: override !== null,
        };
      }
      if (!cancelled) setCharts(next);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);

  // Keyboard: Space play/pause, M marker, arrows seek ±2s, Ctrl/Cmd+Z undo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        undoEdit();
      } else if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'm' || e.key === 'M') {
        addMarker();
      } else if (e.key === 'ArrowLeft') {
        seekTo(songTime() - 2);
      } else if (e.key === 'ArrowRight') {
        seekTo(songTime() + 2);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Timeline renderer.
  useEffect(() => {
    let raf = 0;
    const draw = (): void => {
      raf = requestAnimationFrame(draw);
      const canvas = canvasRef.current;
      const data = loadedRef.current;
      if (!canvas || !data) return;
      const dpr = window.devicePixelRatio;
      const cssW = canvas.clientWidth;
      const cssH = canvas.clientHeight;
      if (canvas.width !== Math.round(cssW * dpr)) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }
      const g = canvas.getContext('2d');
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, cssW, cssH);

      const styles = getComputedStyle(document.documentElement);
      const token = (name: string, fallback: string) =>
        styles.getPropertyValue(name).trim() || fallback;
      const cAccent = token('--cb-accent', '#4fc1ff');
      const cMuted = token('--cb-fg-muted', '#9d9d9d');
      const cWarn = token('--cb-warn', '#ffd25e');
      const cDanger = token('--cb-danger', '#f14c4c');

      const tNow = songTime();
      if (timecodeRef.current) timecodeRef.current.textContent = formatTimecode(tNow);
      const t0 = tNow - WINDOW_SEC / 2;
      const xOf = (t: number) => ((t - t0) / WINDOW_SEC) * cssW;

      // Note lane backdrop: the clickable edit zone reads as a distinct strip.
      g.fillStyle = cAccent;
      g.globalAlpha = 0.05;
      g.fillRect(0, 0, cssW, cssH * LANE_BAND_FRAC);
      g.globalAlpha = 1;

      // Energy envelope (mirrored bars around the vertical center).
      const midY = cssH * 0.52;
      const ampH = cssH * 0.3;
      g.fillStyle = cMuted;
      g.globalAlpha = 0.45;
      const { envelope, envBlockSec } = data;
      const bFrom = Math.max(0, Math.floor(t0 / envBlockSec));
      const bTo = Math.min(envelope.length, Math.ceil((t0 + WINDOW_SEC) / envBlockSec));
      const bw = Math.max(1, (envBlockSec / WINDOW_SEC) * cssW - 0.5);
      for (let b = bFrom; b < bTo; b++) {
        const h = envelope[b] * ampH;
        g.fillRect(xOf(b * envBlockSec), midY - h, bw, h * 2);
      }
      g.globalAlpha = 1;

      // Beat grid — the track's MEASURED positions, not an assumed half-beat.
      // On a compound track these lines are triplet 8ths; on a shuffle they are
      // pushed late. What the player snaps to is what they see, and both are
      // what the music plays.
      const beatSec = 60 / selection.bpm;
      const fractions = selection.grid.length > 0 ? selection.grid : [0, 0.5];
      const firstBeat = Math.floor((t0 - selection.gridOffset) / beatSec);
      for (let k = firstBeat; ; k++) {
        const beatStart = selection.gridOffset + k * beatSec;
        if (beatStart > t0 + WINDOW_SEC) break;
        for (let i = 0; i < fractions.length; i++) {
          const t = beatStart + fractions[i] * beatSec;
          if (t < t0 || t > t0 + WINDOW_SEC) continue;
          const x = xOf(t);
          const onBeat = i === 0;
          const downbeat = onBeat && (((k % 4) + 4) % 4) === 0;
          g.globalAlpha = downbeat ? 0.6 : onBeat ? 0.3 : 0.12;
          g.strokeStyle = cMuted;
          g.lineWidth = downbeat ? 1.5 : 1;
          g.beginPath();
          g.moveTo(x, cssH * 0.1);
          g.lineTo(x, cssH * 0.94);
          g.stroke();
        }
      }
      g.globalAlpha = 1;

      const laneY = cssH * 0.16;

      // Ghost candidates: every lead-voice attack, tick height by strength.
      // A candidate the chart already covers is dimmed, so what stands out is
      // exactly what the player has not decided about yet. "Covers" is half a
      // grid step, not a fixed 50ms: with snap on, charting a candidate moves
      // it to the nearest grid position, and it must still read as taken.
      if (showCandidatesRef.current) {
        const draft = draftRef.current;
        const takenTol = takenToleranceSec(fractions, beatSec);
        g.strokeStyle = cAccent;
        g.lineWidth = 1.5;
        for (const candidate of candidatesRef.current) {
          if (candidate.t < t0 || candidate.t > t0 + WINDOW_SEC) continue;
          const x = xOf(candidate.t);
          const taken = draft.some((note) => Math.abs(note.t - candidate.t) < takenTol);
          g.globalAlpha = taken ? 0.14 : 0.5;
          const h = 5 + candidate.s * 9;
          g.beginPath();
          g.moveTo(x, laneY + 10);
          g.lineTo(x, laneY + 10 + h);
          g.stroke();
        }
        g.globalAlpha = 1;
      }

      // Draft notes: dots on the lane; holds draw their span.
      for (const note of draftRef.current) {
        const duration = note.d ?? 0;
        const end = note.t + duration;
        if (end < t0 || note.t > t0 + WINDOW_SEC) continue;
        const x = xOf(note.t);
        const color = note.accent ? cWarn : cAccent;
        if (duration > 0) {
          g.strokeStyle = color;
          g.lineWidth = 3;
          g.globalAlpha = 0.7;
          g.beginPath();
          g.moveTo(x, laneY);
          g.lineTo(xOf(end), laneY);
          g.stroke();
          g.globalAlpha = 1;
        }
        g.fillStyle = color;
        g.beginPath();
        g.arc(x, laneY, note.accent ? 6 : 4.5, 0, Math.PI * 2);
        g.fill();
      }

      // Markers.
      for (const marker of markersRef.current) {
        const x = xOf(marker);
        if (x < 0 || x > cssW) continue;
        g.strokeStyle = cDanger;
        g.lineWidth = 2;
        g.setLineDash([5, 4]);
        g.beginPath();
        g.moveTo(x, 0);
        g.lineTo(x, cssH);
        g.stroke();
        g.setLineDash([]);
      }

      // Playhead (center) + second ticks with labels.
      g.strokeStyle = cAccent;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(cssW / 2, 0);
      g.lineTo(cssW / 2, cssH);
      g.stroke();
      g.fillStyle = cMuted;
      g.font = '11px system-ui';
      g.textAlign = 'center';
      for (let s = Math.ceil(t0); s <= t0 + WINDOW_SEC; s++) {
        if (s < 0) continue;
        g.globalAlpha = 0.8;
        g.fillText(formatTimecode(s).slice(0, -4), xOf(s), cssH - 2);
        g.globalAlpha = 1;
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);

  markersRef.current = markers;
  difficultyRef.current = difficulty;
  candidatesRef.current = candidates ?? [];
  showCandidatesRef.current = showCandidates;
  const active = charts?.[difficulty] ?? null;
  draftRef.current = active?.draft ?? [];

  async function copyMarkers(): Promise<void> {
    const text = markers.map((m) => formatTimecode(m)).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable — the visible list remains the fallback.
    }
  }

  function onTimelineClick(e: React.MouseEvent<HTMLCanvasElement>): void {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = (e.clientX - rect.left) / rect.width;
    const t = songTime() - WINDOW_SEC / 2 + frac * WINDOW_SEC;
    const inLane = (e.clientY - rect.top) / rect.height <= LANE_BAND_FRAC;
    if (!inLane || charts === null) {
      seekTo(t);
      return;
    }
    const toleranceSec = (HIT_TOLERANCE_PX / rect.width) * WINDOW_SEC;
    const hit = hitTest(draftRef.current, t, toleranceSec);
    if (hit !== null) {
      applyEdit((draft) => (e.shiftKey ? toggleAccent(draft, hit) : removeAt(draft, hit)));
      return;
    }
    if (e.shiftKey) return; // shift toggles accents; it never creates notes

    // Clicking at (or near) a ghost charts the ONSET, not the pixel: the music's
    // own attack time beats anything a mouse can resolve at 8 seconds per screen.
    const candidateTol = (CANDIDATE_TOLERANCE_PX / rect.width) * WINDOW_SEC;
    let source = t;
    if (showCandidates) {
      let best: number | null = null;
      let bestDistance = candidateTol;
      for (const candidate of candidatesRef.current) {
        const distance = Math.abs(candidate.t - t);
        if (distance <= bestDistance) {
          best = candidate.t;
          bestDistance = distance;
        }
      }
      if (best !== null) source = best;
    }
    const at = snap
      ? snapTime(source, selection.bpm, selection.gridOffset, selection.grid)
      : Math.max(0, source);
    applyEdit((draft) => insertNote(draft, at).notes);
  }

  if (error !== null) {
    return (
      <div className="inspect inspect-error">
        <p>Could not load the track: {error}</p>
        <button onClick={onBack}>Back</button>
      </div>
    );
  }

  return (
    <div className="inspect">
      <div className="inspect-header">
        <button onClick={guardedBack}>Back</button>
        <h1 className="inspect-title">Edit chart: {selection.title}</h1>
        <span ref={timecodeRef} className="inspect-timecode">
          0:00.000
        </span>
      </div>
      <div className="inspect-tiers" role="group" aria-label="Difficulty">
        {DIFFICULTIES.map((tier) => {
          const state = charts?.[tier];
          return (
            <button
              key={tier}
              type="button"
              className="inspect-tier"
              aria-pressed={difficulty === tier}
              onClick={() => setDifficulty(tier)}
            >
              {tier}
              {state?.overridden && <span className="inspect-tier-edited"> · edited</span>}
              {state?.dirty && (
                <span className="inspect-tier-dirty" title="Unsaved changes">
                  {' '}
                  ●
                </span>
              )}
            </button>
          );
        })}
        <span className="inspect-notecount">
          {active === null ? 'loading charts…' : `${active.draft.length} notes`}
          {active !== null && selection.defaults[difficulty] === null && !active.overridden && (
            <span className="inspect-nodefault"> · no default chart — author one</span>
          )}
        </span>
      </div>
      <canvas
        ref={canvasRef}
        className="inspect-timeline"
        onClick={onTimelineClick}
        aria-label="Chart timeline: click the top lane to add or delete notes; click below to seek"
      />
      <div className="inspect-controls">
        <button onClick={togglePlay} disabled={!loaded}>
          {playing ? 'Pause' : 'Play'} (Space)
        </button>
        <button onClick={addMarker} disabled={!loaded}>
          Mark (M)
        </button>
        <button
          className="inspect-apply-marks"
          onClick={applyMarks}
          disabled={markers.length === 0 || charts === null}
        >
          Marks → notes ({markers.length})
        </button>
        <button
          className="inspect-accept-candidates"
          onClick={acceptVisibleCandidates}
          disabled={charts === null || candidates === null || candidates.length === 0}
          title="Chart every lead-voice onset in the visible 8 seconds"
        >
          {candidates === null ? 'Finding candidates…' : 'Chart candidates in view'}
        </button>
        <label className="inspect-snap">
          <input
            type="checkbox"
            checked={showCandidates}
            onChange={(e) => setShowCandidates(e.currentTarget.checked)}
          />
          show candidates
        </label>
        <label className="inspect-snap">
          <input
            type="checkbox"
            checked={snap}
            onChange={(e) => setSnap(e.currentTarget.checked)}
          />
          snap to grid
        </label>
        <button onClick={undoEdit} disabled={active === null || active.undo.length === 0}>
          Undo (Ctrl+Z)
        </button>
        <button
          className="inspect-save"
          onClick={() => void saveDraft()}
          disabled={active === null || !active.dirty}
        >
          Save
        </button>
        <button
          className="inspect-reset"
          onClick={() => void resetToDefault()}
          disabled={active === null || (!active.overridden && !active.dirty)}
        >
          Reset to default
        </button>
        <button onClick={() => void copyMarkers()} disabled={markers.length === 0}>
          {copied ? 'Copied!' : 'Copy markers'}
        </button>
      </div>
      <div className="inspect-status" role="status" aria-live="polite">
        {notice}
        {candidateError !== null && (
          <span className="inspect-candidate-error">
            {' '}
            · candidates unavailable: {candidateError}
          </span>
        )}
      </div>
      {markers.length > 0 && (
        <ul className="inspect-markers">
          {markers.map((marker, index) => (
            <li key={`${marker}-${index}`}>
              <button className="inspect-marker-jump" onClick={() => seekTo(marker)}>
                {formatTimecode(marker)}
              </button>
              <button
                className="inspect-marker-delete"
                aria-label={`Delete marker ${formatTimecode(marker)}`}
                onClick={() => setMarkers((prev) => prev.filter((_, i) => i !== index))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="inspect-legend">
        top lane: click = add note (snaps to the nearest candidate, then to the
        grid), click a dot = delete, shift-click = accent · M drops a marker where
        you HEAR a beat (calibration-shifted) and “Marks → notes” charts them ·
        dots = notes (gold = accent, line = hold) · small ticks = candidates,
        every attack of the melody and the voices above the bass — taller = louder,
        dim = already charted · vertical lines = this track’s measured grid (strong
        = downbeat; they are triplets or swung 16ths when the music is) · gray =
        audio energy · red dashes = markers · Save stores your chart for this
        difficulty; every mode plays it · ←/→ seek 2s · click below the lane to jump
      </p>
    </div>
  );
}
