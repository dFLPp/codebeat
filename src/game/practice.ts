/**
 * Practice mode: a synthesized in-browser metronome track with one note per
 * click and one repeated character per line, cycling through the home row so
 * every line brings a fresh finger. A controlled environment to learn the
 * ball, verify calibration, and feel the judgment windows — no music, no
 * layout surprises, fully deterministic, generated at selection time (no
 * bundled asset). Difficulty changes the metronome, not the drill: easy is
 * a slow beat, normal the standard beat, hard an eighth-note stream.
 */
import type { Beatmap, Difficulty, Note, Snippet, TrackMeta } from '../core/types';

export const PRACTICE_TRACK_ID = 'practice-metronome';
/** Audio time of the first click / first note, seconds. */
export const PRACTICE_GRID_OFFSET = 0.5;
/** 12 lines × (7 chars + Enter) − trailing Enter = 95 typed cells = 95 notes. */
export const PRACTICE_LINES = 12;
export const PRACTICE_CHARS_PER_LINE = 7;
/** One letter per line, cycling — home row first, then the inner reaches. */
export const PRACTICE_LINE_CHARS = ['j', 'f', 'k', 'd', 'l', 's', 'a', 'h', 'g', 'j', 'f', 'k'] as const;

/** Metronome shape per difficulty: tempo and clicks-per-beat. */
export const PRACTICE_CONFIG: Record<Difficulty, { bpm: number; notesPerBeat: 1 | 2 }> = {
  easy: { bpm: 75, notesPerBeat: 1 },
  normal: { bpm: 100, notesPerBeat: 1 },
  hard: { bpm: 100, notesPerBeat: 2 },
};

const SAMPLE_RATE = 44100;
/** Audio tail after the last click, seconds. */
const TAIL_SEC = 1.5;

/** Seconds between consecutive practice notes at a difficulty. */
export function practiceNoteInterval(difficulty: Difficulty): number {
  const { bpm, notesPerBeat } = PRACTICE_CONFIG[difficulty];
  return 60 / bpm / notesPerBeat;
}

/** Notes per downbeat cycle (4 beats worth of clicks). */
function notesPerBar(difficulty: Difficulty): number {
  return 4 * PRACTICE_CONFIG[difficulty].notesPerBeat;
}

export function practiceNoteCount(): number {
  return PRACTICE_LINES * (PRACTICE_CHARS_PER_LINE + 1) - 1;
}

export function practiceDurationSec(difficulty: Difficulty): number {
  return PRACTICE_GRID_OFFSET + practiceNoteCount() * practiceNoteInterval(difficulty) + TAIL_SEC;
}

export function buildPracticeSnippet(): Pick<Snippet, 'id' | 'title' | 'code' | 'lang'> {
  return {
    id: 'practice-single-key',
    title: 'Single-key practice',
    code: Array.from({ length: PRACTICE_LINES }, (_, line) =>
      PRACTICE_LINE_CHARS[line % PRACTICE_LINE_CHARS.length].repeat(PRACTICE_CHARS_PER_LINE),
    ).join('\n'),
    lang: 'plaintext',
  };
}

export function buildPracticeBeatmap(difficulty: Difficulty): Beatmap {
  const interval = practiceNoteInterval(difficulty);
  const bar = notesPerBar(difficulty);
  const notes: Note[] = [];
  for (let i = 0; i < practiceNoteCount(); i++) {
    notes.push({
      id: i,
      kind: 'tap',
      time: +(PRACTICE_GRID_OFFSET + i * interval).toFixed(3),
      duration: 0,
      accent: i % bar === 0,
    });
  }
  return { trackId: PRACTICE_TRACK_ID, difficulty, notes };
}

export function buildPracticeTrackMeta(difficulty: Difficulty): Omit<TrackMeta, 'audioUrl'> {
  return {
    id: PRACTICE_TRACK_ID,
    title: 'Metronome practice',
    artist: 'CodeBeat',
    license: 'CC0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    bpm: PRACTICE_CONFIG[difficulty].bpm,
    gridOffset: PRACTICE_GRID_OFFSET,
    // A metronome divides its beat in two, by construction (see
    // practiceNoteInterval): no measurement needed, and none possible.
    grid: [0, 0.5],
    durationSec: practiceDurationSec(difficulty),
  };
}

/**
 * Render the metronome click track as a mono 16-bit WAV Blob: a short
 * exponentially-decaying sine per beat — brighter and louder on downbeats.
 */
export function buildPracticeWav(difficulty: Difficulty): Blob {
  const durationSec = practiceDurationSec(difficulty);
  const interval = practiceNoteInterval(difficulty);
  const bar = notesPerBar(difficulty);
  const { notesPerBeat } = PRACTICE_CONFIG[difficulty];
  const nSamples = Math.ceil(durationSec * SAMPLE_RATE);
  const pcm = new Float32Array(nSamples);

  const clickLenSamples = Math.floor(0.045 * SAMPLE_RATE);
  const decay = 0.012 * SAMPLE_RATE; // exponential decay constant, samples

  for (let i = 0; i < practiceNoteCount(); i++) {
    const start = Math.floor((PRACTICE_GRID_OFFSET + i * interval) * SAMPLE_RATE);
    const downbeat = i % bar === 0;
    // Hard's off-beat eighths click quieter and lower, so the underlying
    // beat stays audible inside the faster stream.
    const offBeat = notesPerBeat === 2 && i % 2 === 1;
    const freq = downbeat ? 1568 : offBeat ? 784 : 1046.5; // G6 / G5 / C6
    const amp = downbeat ? 0.85 : offBeat ? 0.4 : 0.55;
    for (let s = 0; s < clickLenSamples && start + s < nSamples; s++) {
      pcm[start + s] +=
        amp * Math.exp(-s / decay) * Math.sin((2 * Math.PI * freq * s) / SAMPLE_RATE);
    }
  }

  // 44-byte WAV header + 16-bit PCM payload.
  const bytesPerSample = 2;
  const dataSize = nSamples * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, 'data');
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < nSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(44 + i * bytesPerSample, Math.round(clamped * 32767), true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}
