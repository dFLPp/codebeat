/**
 * Records a short scripted CodeBeat run with Playwright and converts the video
 * into `docs/demo.gif` via ffmpeg.
 *
 * Usage:
 *   pnpm build          # produce dist/ (the preview server serves it)
 *   node scripts/demo-gif.mjs
 *
 * The script owns its own `vite preview` server, drives ~15s of gameplay
 * (menu -> play -> a landed hit -> a few seconds of the beatmap scrolling),
 * records a WebM, and runs ffmpeg (palettegen/paletteuse) to emit a compact,
 * looping GIF scaled to ~800px wide. Re-run it any time the UI changes; commit
 * the regenerated GIF.
 */
import { chromium } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE_URL = 'http://localhost:4173';
const RECORD_MS = 15_000;
const VIDEO_SIZE = { width: 1280, height: 720 };
const OUTPUT_GIF = 'docs/demo.gif';
const GIF_FPS = 15;
const GIF_WIDTH = 800;

// The bundled chart's first note (see src/data/tracks/edm-detection-mode.*.json)
// and full track length — used to burst the correct key across the first note's
// window so the GIF shows a scored judgment, not just misses.
const NOTE0_SEC = 1.891;
const TRACK_SEC = 105.04;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Server not up yet.
    }
    await sleep(300);
  }
  throw new Error(`Preview server at ${url} did not become ready in ${timeoutMs}ms`);
}

async function main() {
  mkdirSync('docs', { recursive: true });
  const videoDir = mkdtempSync(join(tmpdir(), 'codebeat-demo-'));

  console.log('Starting vite preview...');
  const server = spawn('pnpm', ['preview'], { stdio: 'inherit' });
  let browser;
  try {
    await waitForServer(BASE_URL, 60_000);

    browser = await chromium.launch({
      args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
    });
    const context = await browser.newContext({
      viewport: VIDEO_SIZE,
      recordVideo: { dir: videoDir, size: VIDEO_SIZE },
    });
    const page = await context.newPage();

    console.log('Recording scripted run...');
    await page.goto(BASE_URL);
    await page.getByRole('button', { name: 'Play', exact: true }).click(); // Home -> Play menu
    await page.getByRole('button', { name: 'Play', exact: true }).click(); // Quick Play
    await page.locator('canvas.cb-overlay').waitFor({ state: 'visible', timeout: 15_000 });

    // Burst the first note's key across its timing window (mirrors the e2e
    // driver) so the HUD shows a real hit / combo.
    await page.evaluate(
      async ({ noteSec, trackSec }) => {
        const fill = document.querySelector('.progress-bar-fill');
        const songTime = () =>
          ((parseFloat(fill?.style.width ?? '0') || 0) / 100) * trackSec;
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const deadline = performance.now() + 8_000;
        while (songTime() < noteSec - 0.45 && performance.now() < deadline) await wait(25);
        while (songTime() < noteSec + 0.3 && performance.now() < deadline) {
          window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'f', cancelable: true, bubbles: true }),
          );
          await wait(30);
        }
      },
      { noteSec: NOTE0_SEC, trackSec: TRACK_SEC },
    );

    // Let the beatmap scroll for the remainder of the clip.
    await sleep(RECORD_MS);

    const video = page.video();
    await context.close(); // finalizes the video file
    const videoPath = video ? await video.path() : null;
    if (!videoPath) throw new Error('Playwright did not produce a video file');

    console.log('Converting to GIF with ffmpeg...');
    const filter =
      `fps=${GIF_FPS},scale=${GIF_WIDTH}:-1:flags=lanczos,` +
      'split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer';
    execFileSync('ffmpeg', ['-y', '-i', videoPath, '-vf', filter, '-loop', '0', OUTPUT_GIF], {
      stdio: 'inherit',
    });
    console.log(`Wrote ${OUTPUT_GIF}`);
  } finally {
    if (browser) await browser.close();
    server.kill('SIGTERM');
    rmSync(videoDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
