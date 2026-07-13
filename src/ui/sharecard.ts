import type { SessionResult } from '../game/session';

// Share-card dimensions: the de-facto Open Graph / Twitter summary-large-image
// size, so the PNG previews cleanly when posted to social sites.
const WIDTH = 1200;
const HEIGHT = 630;

// Palette mirrors src/style.css so the card matches the in-app Results screen.
const COLOR_BG = '#1e1e1e';
const COLOR_PANEL = '#252526';
const COLOR_BORDER = '#3c3c3c';
const COLOR_ACCENT = '#4fc1ff';
const COLOR_TEXT = '#d4d4d4';
const COLOR_MUTED = '#9d9d9d';

const FONT_STACK =
  "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** Truncate `text` with a trailing ellipsis so it fits within `maxWidth` px. */
function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '...';
  let end = text.length;
  // Shrink from the end until the text plus the ellipsis fits. maxWidth is
  // assumed wide enough for the ellipsis alone (true for all card fields).
  while (end > 0 && ctx.measureText(text.slice(0, end) + ellipsis).width > maxWidth) {
    end--;
  }
  return text.slice(0, end).trimEnd() + ellipsis;
}

/** Draw a rounded rectangle path (fill handled by the caller). */
function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

interface StatField {
  label: string;
  value: string;
}

function statFields(result: SessionResult): StatField[] {
  return [
    { label: 'Accuracy', value: `${(result.accuracy * 100).toFixed(1)}%` },
    { label: 'Score', value: String(result.score.score) },
    { label: 'Max combo', value: `×${result.score.maxCombo}` },
    { label: 'Effective WPM', value: String(result.effectiveWpm) },
  ];
}

/**
 * Render a 1200x630 dark-theme share card for a finished run. Pure aside from
 * `document.createElement('canvas')`: it reads only its arguments, so the same
 * inputs always produce the same pixels. Layout is verified end-to-end (Task 7)
 * rather than by drawing-command capture.
 */
export function renderShareCard(
  result: SessionResult,
  trackTitle: string,
  snippetTitle: string,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    // Non-2D-capable environment: return the blank sized canvas rather than
    // throwing, so a download still produces a valid (empty) PNG.
    return canvas;
  }

  // Background.
  ctx.fillStyle = COLOR_BG;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  const margin = 64;

  // Wordmark (top-left).
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.font = `700 40px ${FONT_STACK}`;
  ctx.fillStyle = COLOR_ACCENT;
  ctx.fillText('CodeBeat', margin, margin + 24);

  // Grade letter (dominant, left side).
  ctx.textAlign = 'center';
  ctx.font = `800 300px ${FONT_STACK}`;
  ctx.fillStyle = COLOR_ACCENT;
  const gradeCenterX = margin + 220;
  ctx.fillText(result.letter, gradeCenterX, 420);

  ctx.textAlign = 'center';
  ctx.font = `500 30px ${FONT_STACK}`;
  ctx.fillStyle = COLOR_MUTED;
  ctx.fillText('GRADE', gradeCenterX, 470);

  // Stats panel (right side).
  const panelX = 560;
  const panelY = 150;
  const panelW = WIDTH - panelX - margin;
  const panelH = 320;
  ctx.fillStyle = COLOR_PANEL;
  roundedRect(ctx, panelX, panelY, panelW, panelH, 16);
  ctx.fill();
  ctx.strokeStyle = COLOR_BORDER;
  ctx.lineWidth = 2;
  ctx.stroke();

  const fields = statFields(result);
  const rowH = panelH / fields.length;
  const labelX = panelX + 36;
  const valueX = panelX + panelW - 36;
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    const rowMidY = panelY + rowH * i + rowH / 2 + 12;
    ctx.textAlign = 'left';
    ctx.font = `500 30px ${FONT_STACK}`;
    ctx.fillStyle = COLOR_MUTED;
    ctx.fillText(field.label, labelX, rowMidY);
    ctx.textAlign = 'right';
    ctx.font = `700 38px ${FONT_STACK}`;
    ctx.fillStyle = COLOR_TEXT;
    ctx.fillText(field.value, valueX, rowMidY);
  }

  // Titles (bottom band). Track title emphasised, snippet title muted beneath.
  const titleMaxW = WIDTH - margin * 2;
  ctx.textAlign = 'left';
  ctx.font = `600 40px ${FONT_STACK}`;
  ctx.fillStyle = COLOR_TEXT;
  ctx.fillText(fitText(ctx, trackTitle, titleMaxW), margin, 540);

  ctx.font = `400 30px ${FONT_STACK}`;
  ctx.fillStyle = COLOR_MUTED;
  ctx.fillText(fitText(ctx, snippetTitle, titleMaxW), margin, 586);

  return canvas;
}

/**
 * Export a rendered share card as a PNG download. Encodes the canvas to a PNG
 * Blob, drives an anchor click on a transient object URL, then revokes the URL
 * on a delay: Firefox/WebKit resolve the blob URL asynchronously after
 * click(), so a synchronous revoke silently aborts the download there.
 */
export function downloadShareCard(canvas: HTMLCanvasElement): void {
  canvas.toBlob((blob) => {
    if (blob === null) return; // encoding unsupported/failed - nothing to save
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'codebeat-result.png';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }, 'image/png');
}
