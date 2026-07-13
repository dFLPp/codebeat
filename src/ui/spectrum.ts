/**
 * The spectrum ring: the beat circle rendered as a SPEAKER. Radial bars ride
 * the circle's rim, driven by the real playback signal (an AnalyserNode tap
 * in playback.ts) — bass at the bottom arc, highs sweeping to the top,
 * mirrored left/right so it reads like pressure waves leaving a cone.
 *
 * Split in two so the interesting parts stay testable without audio or
 * canvas: pure bin math (foldBins / stepEnvelope) and a dumb painter
 * (createSpectrumRing) that just draws whatever bars it is handed. The
 * Game screen's existing beat-circle rAF driver feeds the painter; pausing
 * simply stops feeding it, freezing the ring with the rest of the game.
 */

/** Bars per semicircle (mirrored, so 2× strokes per frame — trivial). */
export const SPECTRUM_BARS = 28;

/**
 * Quiet intro bars must not flatline the ring — a speaker at rest still
 * reads as a speaker. Applied after the envelope, so decay settles here.
 */
export const SPECTRUM_IDLE_FLOOR = 0.04;

/** Fall time constant, seconds. Attack is instant: hits snap, releases breathe. */
const DECAY_TAU_SEC = 0.16;

/**
 * Fold linear FFT bins into `barCount` log-spaced bars in [0, 1] — musical
 * spacing, one bar ≈ a third-octave. Every bin above DC lands in exactly one
 * bar (a bar averages its bins); bar edges grow geometrically but always
 * advance by at least one bin so low bars stay disjoint.
 */
export function foldBins(freq: Uint8Array, barCount: number): number[] {
  const bins = freq.length;
  const bars = new Array<number>(barCount).fill(0);
  if (bins <= 1 || barCount <= 0) return bars;

  // Geometric edges over bin indices [1, bins]; DC (bin 0) is skipped.
  const first = 1;
  const ratio = Math.pow(bins / first, 1 / barCount);
  let start = first;
  for (let bar = 0; bar < barCount; bar++) {
    const idealEnd = Math.round(first * Math.pow(ratio, bar + 1));
    const end = bar === barCount - 1 ? bins : Math.max(start + 1, Math.min(idealEnd, bins));
    let sum = 0;
    for (let i = start; i < end; i++) sum += freq[i];
    bars[bar] = sum / (end - start) / 255;
    start = end;
    if (start >= bins) break; // remaining bars stay 0 (degenerate barCount > bins)
  }
  return bars;
}

/**
 * Per-bar fast-attack / slow-decay envelope, frame-rate independent:
 * rising values are adopted instantly, falling ones decay exponentially.
 * `prev === null` (first frame) adopts `next` outright.
 */
export function stepEnvelope(
  prev: readonly number[] | null,
  next: readonly number[],
  dtSec: number,
): number[] {
  const decay = Math.exp(-Math.max(0, dtSec) / DECAY_TAU_SEC);
  return next.map((value, i) => {
    const held = prev?.[i] ?? 0;
    const out = value >= held ? value : value + (held - value) * decay;
    return Math.max(SPECTRUM_IDLE_FLOOR, Math.min(1, out));
  });
}

/**
 * Auto-gain control: absolute FFT magnitudes hover midscale on loud mixes,
 * saturating every bar into a uniform corona that reads as decoration, not
 * music. Normalizing against a slowly-adapting running peak keeps the ring
 * relative — the loudest band SLAMS, quiet bands sit low, and the shape
 * tracks the actual arrangement at any mastering level.
 */
export interface AgcState {
  /** Adaptive peak the bars are scaled against. */
  peak: number;
}

export const INITIAL_AGC: AgcState = { peak: 0.3 };

/** Below this, bars are treated as silence (analyser noise floor). */
const AGC_FLOOR = 0.06;
/** The peak falls toward quieter passages with this time constant. */
const AGC_RELEASE_TAU_SEC = 2.5;
/** The peak never shrinks below this — silence must not amplify noise. */
const AGC_MIN_PEAK = 0.18;

export function normalizeBars(
  bars: readonly number[],
  agc: AgcState,
  dtSec: number,
): { bars: number[]; agc: AgcState } {
  const frameMax = Math.max(AGC_MIN_PEAK, ...bars);
  const decay = Math.exp(-Math.max(0, dtSec) / AGC_RELEASE_TAU_SEC);
  // Instant attack (a new peak re-scales immediately), slow release.
  const peak = frameMax >= agc.peak ? frameMax : frameMax + (agc.peak - frameMax) * decay;
  const span = Math.max(0.08, peak - AGC_FLOOR);
  return {
    bars: bars.map((b) => Math.min(1, Math.max(0, (b - AGC_FLOOR) / span))),
    agc: { peak },
  };
}

export interface SpectrumPalette {
  /** Bar color at rest (theme's tap-note color). */
  normal: string;
  /** Bar color at full magnitude (theme's downbeat color). */
  accent: string;
}

/** '#rrggbb' → [r, g, b]; anything unparsable falls back to a neutral gray. */
function parseHex(color: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return [128, 128, 128];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

export interface SpectrumRing {
  /**
   * Paint one frame. `bars` are envelope outputs in [0, 1], bass first;
   * `pulse` (0..1, the beat circle's own strength) widens the strokes so
   * the ring breathes with the pulse the circle already shows.
   */
  draw(bars: readonly number[], pulse: number): void;
}

/**
 * Radial-bar painter around the center of `canvas`. The canvas is expected
 * to be a square centered on the beat circle; bars start just outside
 * `innerRadiusFraction` of the half-size and grow outward with magnitude.
 */
export function createSpectrumRing(
  canvas: HTMLCanvasElement,
  palette: SpectrumPalette,
  innerRadiusFraction = 0.62,
): SpectrumRing {
  const ctx = canvas.getContext('2d');
  const lo = parseHex(palette.normal);
  const hi = parseHex(palette.accent);
  let cssSize = -1;
  let dpr = -1;

  function fit(): void {
    const rect = canvas.getBoundingClientRect();
    const size = Math.min(rect.width, rect.height);
    const nextDpr = window.devicePixelRatio || 1;
    if (size === cssSize && nextDpr === dpr) return;
    cssSize = size;
    dpr = nextDpr;
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
  }

  return {
    draw(bars: readonly number[], pulse: number): void {
      if (!ctx) return;
      fit();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      ctx.clearRect(0, 0, w, h);
      const cx = w / 2;
      const cy = h / 2;
      const half = Math.min(w, h) / 2;
      const r0 = half * innerRadiusFraction;
      const span = half - r0 - 2;
      ctx.lineCap = 'round';
      ctx.lineWidth = 3.5 + pulse * 1.5;

      const n = bars.length;
      for (let i = 0; i < n; i++) {
        // Contrast curve on the AGC-normalized magnitude: quiet stays low,
        // the dominant bands slam.
        const mag = Math.pow(bars[i], 1.4);
        // Bass at the bottom, sweeping up the LEFT semicircle; mirrored right.
        const t = (i + 0.5) / n; // 0 bottom → 1 top
        const angleLeft = Math.PI / 2 + t * Math.PI; // canvas coords, y down
        const angleRight = Math.PI / 2 - t * Math.PI;
        const len = span * mag;
        // Color rides magnitude; alpha dips toward the top arc so the bars
        // never fight the grade word inside the circle.
        const r = Math.round(lo[0] + (hi[0] - lo[0]) * mag);
        const g = Math.round(lo[1] + (hi[1] - lo[1]) * mag);
        const b = Math.round(lo[2] + (hi[2] - lo[2]) * mag);
        const alpha = (0.85 - 0.45 * t) * (0.35 + 0.65 * mag);
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
        for (const angle of [angleLeft, angleRight]) {
          const ux = Math.cos(angle);
          const uy = Math.sin(angle);
          ctx.beginPath();
          ctx.moveTo(cx + ux * r0, cy + uy * r0);
          ctx.lineTo(cx + ux * (r0 + len), cy + uy * (r0 + len));
          ctx.stroke();
        }
      }
    },
  };
}
