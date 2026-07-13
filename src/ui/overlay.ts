import type * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js';
import type { CharCell, Judgment } from '../core/types';
import type { Hop, NoteView } from '../game/scheduler';
import type { OverlayPalette } from './theme';
import { ballState, holdRemaining, samplePath, type HopGeometry, type HopTiming } from './ball';
import './overlay.css';

export interface OverlayDeps {
  editor: monaco.editor.IStandaloneCodeEditor;
  /** Pull model: upcoming note/cell pairs for landing dots. Called per frame. */
  visible(tFrom: number, tTo: number): NoteView[];
  /** Map-timeline hop around a song time (resolution-independent). */
  hopAt(tSong: number): Hop;
  now(): number;
  /** Lookahead window for landing dots + first-note approach. Clamped ≤ 2.5. */
  approachSec: number;
  palette: OverlayPalette;
  /** The ball struck `cell` (map time, once per note). Drives the char squash. */
  onStrike?(cell: CharCell): void;
}

export interface Overlay {
  start(): void;
  stop(): void;
  /** Push a resolved judgment for a grade-colored flash at the cell. */
  pushJudgment(judgment: Judgment, cell: CharCell): void;
  /** Too-early press: a muted "not yet" blink at the cell. Judges nothing. */
  pushStray(cell: CharCell): void;
  /** Swap colors on theme change. */
  setPalette(palette: OverlayPalette): void;
  dispose(): void;
}

const MAX_APPROACH_SEC = 2.5;
/** Judgment flash lifetime, seconds. */
const FLASH_LIFE_SEC = 0.3;
/** Map-time impact ripple lifetime, seconds. */
const RIPPLE_LIFE_SEC = 0.22;
/** Strikes older than this on the first frame never fire onStrike/ripples. */
const STRIKE_FRESHNESS_SEC = 0.25;
/** Trajectory sampling density. */
const PATH_SAMPLES = 16;

// Keep Monaco type-only in this module. `satisfies` makes a Monaco upgrade
// fail typechecking if these public EditorOption enum values ever change.
const FONT_INFO_OPTION = 59 satisfies monaco.editor.EditorOption.fontInfo;
const FONT_SIZE_OPTION = 61 satisfies monaco.editor.EditorOption.fontSize;
const LINE_HEIGHT_OPTION = 75 satisfies monaco.editor.EditorOption.lineHeight;

interface Anchor {
  /** Char top-center, canvas px. */
  x: number;
  y: number;
  /** Cell box width (indent cells are wider than one char). */
  w: number;
}

interface JudgmentFlash {
  cell: CharCell;
  grade: Judgment['grade'];
  startedAt: number;
}

interface ImpactRipple {
  cell: CharCell;
  color: string;
  startedAt: number;
}

interface StrayBlink {
  cell: CharCell;
  startedAt: number;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function createOverlay(container: HTMLElement, deps: OverlayDeps): Overlay {
  const canvas = document.createElement('canvas');
  canvas.className = 'cb-overlay';

  const maybeContext = canvas.getContext('2d');
  if (maybeContext === null) {
    throw new Error('createOverlay: 2D canvas context is unavailable');
  }
  const ctx: CanvasRenderingContext2D = maybeContext;

  container.append(canvas);

  const approachSec = Math.min(deps.approachSec, MAX_APPROACH_SEC);
  let palette = deps.palette;

  // Editor metrics, refreshed event-driven (layout/config changes, DPR
  // switches) with a cheap per-frame backstop in resizeCanvas.
  let charWidth = 0;
  let fontSize = 0;
  let lineHeight = 0;

  let flashes: JudgmentFlash[] = [];
  let ripples: ImpactRipple[] = [];
  let strays: StrayBlink[] = [];
  /** Note id of the last hop origin we fired a strike for. */
  let lastStruckId: number | null = null;

  let cssWidth = -1;
  let cssHeight = -1;
  let dpr = -1;
  let rafHandle: number | null = null;
  let running = false;
  let disposed = false;

  function refreshMetrics(): void {
    charWidth = deps.editor.getOption(FONT_INFO_OPTION).typicalHalfwidthCharacterWidth;
    fontSize = deps.editor.getOption(FONT_SIZE_OPTION);
    lineHeight = deps.editor.getOption(LINE_HEIGHT_OPTION);
  }
  refreshMetrics();

  function resizeCanvas(): void {
    const nextCssWidth = container.clientWidth;
    const nextCssHeight = container.clientHeight;
    const nextDpr = window.devicePixelRatio;

    if (nextCssWidth === cssWidth && nextCssHeight === cssHeight && nextDpr === dpr) {
      return;
    }

    cssWidth = nextCssWidth;
    cssHeight = nextCssHeight;
    dpr = nextDpr;
    canvas.width = Math.max(1, Math.round(cssWidth * dpr));
    canvas.height = Math.max(1, Math.round(cssHeight * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // Event-driven re-measure: container relayouts (resize, browser zoom) and
  // font/config changes land here immediately instead of waiting a frame.
  const layoutSub = deps.editor.onDidLayoutChange(() => {
    if (disposed) return;
    resizeCanvas();
    refreshMetrics();
  });
  const configSub = deps.editor.onDidChangeConfiguration(() => {
    if (disposed) return;
    refreshMetrics();
  });

  // DPR changes (browser zoom, monitor hop) re-arm a one-shot media query.
  let dprQuery: MediaQueryList | null = null;
  const onDprChange = (): void => {
    if (disposed) return;
    resizeCanvas();
    armDprListener();
  };
  function armDprListener(): void {
    dprQuery?.removeEventListener('change', onDprChange);
    dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    dprQuery.addEventListener('change', onDprChange, { once: true });
  }
  armDprListener();

  /** Char top-center in canvas px, or null when the cell is not renderable. */
  function anchorFor(cell: CharCell): Anchor | null {
    const position = deps.editor.getScrolledVisiblePosition({
      lineNumber: cell.line + 1,
      column: cell.col + 1,
    });
    if (position === null) return null;
    const widthInCharacters = Math.max(1, cell.isEnter ? 1 : Math.min(cell.text.length, 4));
    const w = charWidth * widthInCharacters;
    // position.top is the LINE BOX top; with lineHeight 1.9 the glyph sits
    // ~0.45em lower. Anchor at the glyph's cap so the ball strikes the
    // character, not the air above it.
    const glyphTop = position.top + Math.max(0, (position.height - fontSize) / 2);
    return { x: position.left + w / 2, y: glyphTop, w };
  }

  function noteColor(view: { note: { accent: boolean }; cell: CharCell }): string {
    if (view.cell.needsShift) return palette.ballShift;
    return view.note.accent ? palette.ballAccent : palette.ballNormal;
  }

  function ballRadius(): number {
    return Math.max(3, fontSize * 0.17);
  }

  function dotRadius(accent: boolean): number {
    const base = Math.max(2, fontSize * 0.11);
    return accent ? base * 1.45 : base;
  }

  /** Flight lift: stays inside the interline strip at any font size. */
  function apexPx(): number {
    return Math.max(6, 0.6 * (lineHeight - fontSize));
  }

  function drawLandingDots(tNow: number): void {
    const views = deps.visible(tNow, tNow + approachSec);
    for (const view of views) {
      const anchor = anchorFor(view.cell);
      if (anchor === null) continue;
      const closeness = clamp01(1 - (view.note.time - tNow) / approachSec);
      const color = noteColor(view);

      ctx.save();
      ctx.globalAlpha = 0.35 + 0.5 * closeness;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(anchor.x, anchor.y - 1, dotRadius(view.note.accent), 0, Math.PI * 2);
      ctx.fill();

      // Invisible-key targets get a symbol under the dot: Enter lands one
      // column past the last glyph (otherwise a ball aiming at the void),
      // and Tab/Space targets are blank glyphs the eye can't name.
      const symbol = view.cell.isEnter
        ? '↵'
        : view.cell.isTab
          ? '⇥'
          : view.cell.isSpace
            ? '␣'
            : null;
      if (symbol !== null) {
        ctx.font = `${Math.round(fontSize * 0.85)}px monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(symbol, anchor.x, anchor.y + Math.max(2, fontSize * 0.12));
      }

      // Hold hint: a short line to the right of the dot, sized by duration —
      // "this one you keep pressed".
      if (view.note.duration > 0 && view.phase === 'upcoming') {
        const len = Math.min(2.5 * anchor.w, view.note.duration * 40);
        ctx.globalAlpha = 0.3 + 0.3 * closeness;
        ctx.lineWidth = 2;
        ctx.strokeStyle = color;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(anchor.x + dotRadius(true) + 2, anchor.y - 1);
        ctx.lineTo(anchor.x + dotRadius(true) + 2 + len, anchor.y - 1);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function drawHoldDrain(anchor: Anchor, remaining: number, color: string): void {
    const maxLen = 2.5 * anchor.w;
    const len = maxLen * remaining;
    if (len <= 0) return;
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(anchor.x + ballRadius() + 2, anchor.y - 1);
    ctx.lineTo(anchor.x + ballRadius() + 2 + len, anchor.y - 1);
    ctx.stroke();
    ctx.restore();
  }

  function drawTrajectory(geo: HopGeometry, timing: HopTiming, tNow: number): void {
    if (timing.endTime - Math.max(timing.startTime, tNow) <= 0.02) return;
    const points = samplePath(
      geo,
      timing,
      Math.max(timing.startTime, tNow),
      timing.endTime,
      PATH_SAMPLES,
    );
    ctx.save();
    ctx.globalAlpha = 0.28;
    ctx.strokeStyle = palette.path;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 5]);
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
    ctx.stroke();
    ctx.restore();
  }

  function drawBall(x: number, y: number, color: string): void {
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y - ballRadius(), ballRadius(), 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.45;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  /** The ball + its current hop. Returns without drawing when the chart is idle. */
  function drawBallSystem(tNow: number): void {
    const hop = deps.hopAt(tNow);
    if (hop.from === null && hop.to === null) return;

    const fromEnd =
      hop.from !== null ? hop.from.note.time + hop.from.note.duration : null;

    // Hold in progress: ball sits on the held char; the drain line is the
    // release countdown. The next hop departs at the hold's end.
    if (
      hop.from !== null &&
      hop.from.note.duration > 0 &&
      fromEnd !== null &&
      tNow < fromEnd
    ) {
      const anchor = anchorFor(hop.from.cell);
      if (anchor !== null) {
        drawHoldDrain(anchor, holdRemaining(hop.from.note, tNow), noteColor(hop.from));
        drawBall(anchor.x, anchor.y, noteColor(hop.from));
      }
      return;
    }

    if (hop.to === null) {
      // Chart tail: ball rests briefly on the last char, then fades out.
      if (hop.from !== null && fromEnd !== null && tNow - fromEnd < 0.6) {
        const anchor = anchorFor(hop.from.cell);
        if (anchor !== null) {
          ctx.save();
          ctx.globalAlpha = clamp01(1 - (tNow - fromEnd) / 0.6);
          drawBall(anchor.x, anchor.y, noteColor(hop.from));
          ctx.restore();
        }
      }
      return;
    }

    const toAnchor = anchorFor(hop.to.cell);
    if (toAnchor === null) return;

    // Origin: previous note's char; before the first note the ball rises and
    // lands in place on the first target (a vertical intro hop).
    const fromAnchor = hop.from !== null ? anchorFor(hop.from.cell) : toAnchor;
    if (fromAnchor === null) return;

    const startTime =
      hop.from !== null && fromEnd !== null ? fromEnd : hop.to.note.time - approachSec;

    const geo: HopGeometry = {
      fromX: fromAnchor.x,
      fromY: fromAnchor.y,
      toX: toAnchor.x,
      toY: toAnchor.y,
      apex: apexPx(),
    };
    const timing: HopTiming = { startTime, endTime: hop.to.note.time };

    drawTrajectory(geo, timing, tNow);
    const state = ballState(geo, timing, tNow);
    drawBall(state.x, state.y, noteColor(hop.to));
  }

  /** Fire onStrike + spawn a ripple when the hop origin advances (map time). */
  function detectStrike(tNow: number): void {
    const hop = deps.hopAt(tNow);
    const from = hop.from;
    if (from === null) return;
    if (from.note.id === lastStruckId) return;
    const fresh = tNow - from.note.time <= STRIKE_FRESHNESS_SEC;
    lastStruckId = from.note.id;
    if (!fresh) return; // stale on first frame / after pauses: no FX burst
    ripples.push({ cell: from.cell, color: noteColor(from), startedAt: tNow });
    deps.onStrike?.(from.cell);
  }

  function drawRipples(tNow: number): void {
    ripples = ripples.filter((r) => tNow - r.startedAt < RIPPLE_LIFE_SEC);
    for (const ripple of ripples) {
      const anchor = anchorFor(ripple.cell);
      if (anchor === null) continue;
      const progress = clamp01((tNow - ripple.startedAt) / RIPPLE_LIFE_SEC);
      ctx.save();
      ctx.globalAlpha = 0.7 * (1 - progress);
      ctx.strokeStyle = ripple.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(anchor.x, anchor.y - 1, ballRadius() * (1 + progress * 1.6), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  /** "Not yet": a muted X-less blink — two short flat bars bracketing the cell. */
  function drawStrayBlinks(tNow: number): void {
    strays = strays.filter((s) => tNow - s.startedAt < 0.2);
    for (const stray of strays) {
      const anchor = anchorFor(stray.cell);
      if (anchor === null) continue;
      const progress = clamp01((tNow - stray.startedAt) / 0.2);
      const gap = anchor.w / 2 + 3 + progress * 4;
      ctx.save();
      ctx.globalAlpha = 0.6 * (1 - progress);
      ctx.strokeStyle = palette.path;
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(anchor.x - gap - 5, anchor.y - 1);
      ctx.lineTo(anchor.x - gap, anchor.y - 1);
      ctx.moveTo(anchor.x + gap, anchor.y - 1);
      ctx.lineTo(anchor.x + gap + 5, anchor.y - 1);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawJudgmentFlashes(tNow: number): void {
    flashes = flashes.filter((f) => tNow - f.startedAt < FLASH_LIFE_SEC);
    for (const flash of flashes) {
      const anchor = anchorFor(flash.cell);
      if (anchor === null) continue;
      const progress = clamp01((tNow - flash.startedAt) / FLASH_LIFE_SEC);
      ctx.save();
      ctx.globalAlpha = 0.85 * (1 - progress);
      ctx.strokeStyle = palette.grades[flash.grade];
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(
        anchor.x,
        anchor.y - 1,
        ballRadius() * (1.2 + progress * 2),
        0,
        Math.PI * 2,
      );
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawFrame(): void {
    resizeCanvas(); // per-frame backstop; the event path usually got here first
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const tNow = deps.now();
    detectStrike(tNow);
    drawLandingDots(tNow);
    drawBallSystem(tNow);
    drawRipples(tNow);
    drawStrayBlinks(tNow);
    drawJudgmentFlashes(tNow);
  }

  function frame(): void {
    rafHandle = null;
    if (!running || disposed) return;

    drawFrame();

    if (running && !disposed) {
      rafHandle = requestAnimationFrame(frame);
    }
  }

  function stopLoop(): void {
    if (!running) return;
    running = false;
    if (rafHandle !== null) {
      cancelAnimationFrame(rafHandle);
      rafHandle = null;
    }
  }

  return {
    start(): void {
      if (disposed || running) return;
      running = true;
      rafHandle = requestAnimationFrame(frame);
    },
    stop(): void {
      stopLoop();
    },
    pushJudgment(judgment: Judgment, cell: CharCell): void {
      if (disposed) return;
      flashes.push({ cell, grade: judgment.grade, startedAt: deps.now() });
    },
    pushStray(cell: CharCell): void {
      if (disposed) return;
      strays.push({ cell, startedAt: deps.now() });
    },
    setPalette(next: OverlayPalette): void {
      if (disposed) return;
      palette = next;
    },
    dispose(): void {
      if (disposed) return;
      stopLoop();
      disposed = true;
      layoutSub.dispose();
      configSub.dispose();
      dprQuery?.removeEventListener('change', onDprChange);
      canvas.remove();
    },
  };
}
