import { statSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';

const GAME_BOOT_TIMEOUT_MS = 15_000;

async function readNumber(locator: Locator): Promise<number> {
  const text = await locator.innerText();
  const match = text.match(/\d+(?:\.\d+)?/);
  if (!match) throw new Error(`Expected a number in ${JSON.stringify(text)}`);
  return Number(match[0]);
}

/** Current width (0..100) of the HUD progress bar fill. */
async function progressWidth(page: Page): Promise<number> {
  return page.evaluate(() => {
    const fill = document.querySelector<HTMLElement>('.progress-bar-fill');
    return (parseFloat(fill?.style.width ?? '0') || 0);
  });
}

/**
 * Count of Monaco `.view-line` DOM nodes. Monaco virtualizes, so this saturates
 * at the viewport's capacity for very tall documents — and since play auto-fit
 * enlarged the font, the viewport now caps out well below the grown document.
 * Still useful as a baseline sanity bound; useless for growth assertions.
 *
 * (The `.lines-content` height cannot be used for growth either: Monaco pins
 * that layer at its 2^24 px maximum regardless of the real line count.)
 */
async function viewLineCount(page: Page): Promise<number> {
  return page.evaluate(() => document.querySelectorAll('.view-line').length);
}

/**
 * Real Monaco model line count via the editor's e2e probe — the only
 * virtualization-proof signal that endless appendCode actually grew the doc.
 */
async function modelLineCount(page: Page): Promise<number> {
  return page.evaluate(() => window.__cbEditorLines?.() ?? 0);
}

const CLICK_SAMPLE_RATE = 22_050;

function writeAscii(view: DataView, offset: number, value: string): void {
  for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
}

/**
 * A short 16-bit PCM mono WAV of 120 BPM eighth-note clicks (same detectable
 * click pattern as `upload.spec.ts`, shortened). Kept deliberately brief so it
 * plays to its natural end quickly — see the track-cycle test for why length
 * matters in headless audio.
 */
function makeShortClickWav(durationSec: number): Buffer {
  const sampleCount = CLICK_SAMPLE_RATE * durationSec;
  const bytesPerSample = 2;
  const dataBytes = sampleCount * bytesPerSample;
  const wav = Buffer.alloc(44 + dataBytes);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, CLICK_SAMPLE_RATE, true);
  view.setUint32(28, CLICK_SAMPLE_RATE * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);
  const pcm = new Float64Array(sampleCount);
  const eighthSec = 60 / 120 / 2;
  const clickSamples = Math.round(CLICK_SAMPLE_RATE * 0.018);
  for (let click = 1; click * eighthSec < durationSec; click++) {
    const start = Math.round(click * eighthSec * CLICK_SAMPLE_RATE);
    const amplitude = click % 8 === 0 ? 0.95 : click % 2 === 0 ? 0.82 : 0.7;
    for (let i = 0; i < clickSamples && start + i < sampleCount; i++) {
      const t = i / CLICK_SAMPLE_RATE;
      const envelope = Math.exp(-t * 190);
      const transient =
        Math.sin(2 * Math.PI * 1_200 * t) + 0.55 * Math.sin(2 * Math.PI * 3_100 * t);
      pcm[start + i] += amplitude * envelope * transient * 0.62;
    }
  }
  for (let i = 0; i < sampleCount; i++) {
    const sample = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(44 + i * bytesPerSample, Math.round(sample * 0x7fff), true);
  }
  return wav;
}

/** Locates the `<dd>` value following an endless-results `<dt>` with exact text. */
function endlessStat(page: Page, label: string): Locator {
  return page
    .locator('.results-endless dt', { hasText: new RegExp(`^${label}$`) })
    .locator('xpath=following-sibling::dd[1]');
}

test('learn flow: filters narrow the corpus and starting runs a judged endless session', async ({
  page,
}) => {
  test.setTimeout(45_000);
  await page.goto('/');

  await page.getByRole('button', { name: 'Play', exact: true }).click(); // Home -> Play menu
  await page.getByRole('button', { name: 'Learn', exact: true }).click();
  await expect(page.locator('.learn-title')).toHaveText('Learn');

  const count = page.locator('.learn-count');
  // Non-vacuous baseline: the whole 32-snippet corpus matches with no filters.
  await expect(count).toHaveText('32 snippets match');

  // Language filter narrows the pool (Java has 5 snippets, Python has 11).
  await page.getByRole('button', { name: 'Java', exact: true }).click();
  await expect(count).toHaveText('5 snippets match');
  await page.getByRole('button', { name: 'Python', exact: true }).click();
  await expect(count).toHaveText('11 snippets match');

  // Cap snippet difficulty at 1 (range Home = min): only the 8 easiest python
  // snippets survive — proving the difficulty slider actually filters.
  const cap = page.locator('#learn-difficulty');
  await cap.focus();
  await page.keyboard.press('Home');
  await expect(page.locator('output[for="learn-difficulty"]')).toContainText('1');
  await expect(count).toHaveText('8 snippets match');

  await page.getByRole('button', { name: '∞ Endless', exact: true }).click(); // flow is the default
  await page.locator('.learn-start').click();
  await expect(page.locator('.monaco-editor')).toBeVisible({ timeout: GAME_BOOT_TIMEOUT_MS });
  await expect(page.locator('canvas.cb-overlay')).toBeVisible();

  // Judgments occur: with no input the first note is missed and accuracy falls
  // from its pristine 100%.
  const accuracy = page.locator('.hud-accuracy');
  await expect(accuracy).toHaveText('100.0%');
  await expect
    .poll(() => readNumber(accuracy), {
      timeout: 15_000,
      intervals: [100, 250, 500],
      message: 'a judged miss should drop accuracy in the endless session',
    })
    .toBeLessThan(100);

  await page.getByRole('button', { name: 'Quit', exact: true }).click();
  await expect(page.locator('.results')).toBeVisible();
  // Endless results surface the aggregate counters (Task 4): one song so far.
  await expect(endlessStat(page, 'Songs played')).toHaveText('1');
});

test('endless mode chains snippets into Monaco and cycles to a second track', async ({
  page,
}) => {
  // Environment-neutral by design (must pass on CI ubuntu AND WSL2 alike). Two
  // properties make it so, both independent of real-time playback SPEED:
  //
  //   * The uploaded WAV is short (~18s), so it reaches its *natural* end — and
  //     fires cycleTrack — quickly. The bundled 105s track is deliberately NOT
  //     the first song: some headless audio stacks let an AudioContext clock
  //     advance for only ~20-25s before it starves, so a run that waited for a
  //     105s song to finish would hang. A short first song sidesteps that
  //     entirely.
  //   * Document growth is asserted at the moment of the *cycle*, not from
  //     playback progress. When the second (bundled, dense hard chart) song starts, the
  //     coordinator synchronously front-loads enough snippets to cover its notes
  //     — a real `appendCode` into Monaco that happens regardless of how far the
  //     audio clock has advanced.
  //
  // The per-cell offset math behind chaining (shiftCells across the seam, the
  // coordinator's snippet-boundary accounting, and scheduler.appendPairs mid-run)
  // is exhaustively unit-tested in src/game/endless.test.ts and
  // src/game/scheduler.test.ts; this test covers the DOM-observable integration:
  // real appendCode grows the real editor, real judgments resolve in the endless
  // session, and a real second Playback begins on cycleTrack.
  test.setTimeout(90_000);

  const wav = makeShortClickWav(18);

  await page.goto('/');

  // 1. Upload the short WAV so it lands in the IndexedDB cache; Learn's endless
  // pool cycles bundled tracks + cached uploads.
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.locator('.lib-file-input').setInputFiles({
    name: 'codebeat-endless-cycle.wav',
    mimeType: 'audio/wav',
    buffer: wav,
  });
  await expect(page.locator('.lib-track-card')).toHaveCount(1, { timeout: 40_000 });

  // 2. Back to the menu, pick hard (the bundled track's densest chart), open Learn.
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Play', exact: true }).click(); // Home -> Play menu
  const hard = page.getByRole('button', { name: 'hard', exact: true });
  await hard.click();
  await expect(hard).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Learn', exact: true }).click();

  // A single-snippet pool makes the chain deterministic: only
  // py-fibonacci-iterative carries the 'iteration' topic, so snippet 1 is a
  // known 9-line fibonacci and every appended snippet is another copy — any
  // growth beyond 9 rendered lines is unambiguously an appendCode chain.
  await page.getByRole('button', { name: 'Python', exact: true }).click();
  await page.getByRole('button', { name: 'iteration', exact: true }).click();
  await expect(page.locator('.learn-count')).toHaveText('1 snippet match');

  await page.getByRole('button', { name: '∞ Endless', exact: true }).click(); // flow is the default

  // Pin the Learn track shuffle deterministically, stubbing at the LAST
  // possible moment (an init-script stub gets its first calls eaten by
  // Monaco's own Math.random use). The soundtrack pool is [33 bundled...,
  // uploaded wav]; Fisher-Yates walks i = n-1 -> 1, so one j=0 pick on the
  // first call moves the LAST entry (the short wav) to the front and ~1
  // thereafter keeps the rest in place — song 1 ends fast, song 2 is a
  // dense bundled chart. If the pin failed, song 1 would be a 2-4 minute
  // track that cannot cycle inside the timeout — self-checking. (The
  // single-snippet pool consumes no randomness.)
  await page.evaluate(() => {
    let calls = 0;
    Math.random = () => (calls++ === 0 ? 0.01 : 0.999999);
  });
  await page.locator('.learn-start').click();
  await expect(page.locator('.monaco-editor')).toBeVisible({ timeout: GAME_BOOT_TIMEOUT_MS });
  await expect(page.locator('canvas.cb-overlay')).toBeVisible();

  // Baseline: the short first song's sparse chart does NOT front-load extra
  // snippets, so the editor holds just the single 9-line fibonacci. This makes
  // the later growth assertion non-vacuous.
  await page.waitForTimeout(800);
  const linesAtStart = await viewLineCount(page);
  expect(linesAtStart).toBeLessThanOrEqual(12);

  // cycleTrack: wait for song 1 to climb near its end and then RESET against the
  // second song's fresh lead-in anchor — the DOM-visible signal that a second
  // Playback started. Polled by hand so we can require the "climbed high, then
  // dropped" shape rather than a bare low reading.
  let sawHigh = false;
  let cycled = false;
  const cycleDeadline = Date.now() + 45_000;
  while (Date.now() < cycleDeadline) {
    const p = await progressWidth(page);
    if (p > 60) sawHigh = true;
    if (sawHigh && p < 30) {
      cycled = true;
      break;
    }
    await page.waitForTimeout(400);
  }
  expect(cycled, 'song 1 should reach its end and cycle into a second song').toBe(true);

  // Document growth: starting the second (205-note hard) song front-loads the
  // cell buffer, so the real Monaco document is now strictly larger than the
  // single-snippet baseline — proof that appendCode chained a snippet in.
  // Asserted on the model line count (probe): one more 9-line fibonacci plus
  // its separator pushes the 9-line document to exactly 19+ model lines.
  await expect
    .poll(() => modelLineCount(page), {
      timeout: 10_000,
      message: 'the second song should chain more snippets into the editor via appendCode',
    })
    .toBeGreaterThanOrEqual(19);

  await page.getByRole('button', { name: 'Quit', exact: true }).click();
  await expect(page.locator('.results')).toBeVisible();

  // cycleTrack ran a second Playback -> two songs started (songsPlayed counts
  // STARTED songs: 1 at session start, incremented on each addSong/cycle).
  await expect.poll(() => readNumber(endlessStat(page, 'Songs played'))).toBeGreaterThanOrEqual(2);
  // Real judgments kept resolving throughout the endless session (no input, so
  // every note is a miss) — dozens of them, well beyond a vacuous handful.
  const miss = page
    .locator('.results-stats dt', { hasText: /^Miss$/ })
    .locator('xpath=following-sibling::dd[1]');
  // Retiered hard ≈ 2 notes/s: the 18s song 1 plus the start of song 2
  // accumulates ~30 unattended misses (was >40 under the old 8th-stream).
  await expect.poll(() => readNumber(miss)).toBeGreaterThan(25);
});

test('results share card downloads a non-trivial PNG', async ({ page }) => {
  test.setTimeout(45_000);
  await page.goto('/');

  // A quick single-mode run is the fastest route to a Results screen with real
  // stats to render onto the card.
  await page.getByRole('button', { name: 'Play', exact: true }).click(); // Home -> Play menu
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.locator('canvas.cb-overlay')).toBeVisible({ timeout: GAME_BOOT_TIMEOUT_MS });
  await page.waitForTimeout(4_000);

  await page.getByRole('button', { name: 'Quit', exact: true }).click();
  await expect(page.locator('.results')).toBeVisible();

  const share = page.getByRole('button', { name: 'Share card', exact: true });
  const [download] = await Promise.all([page.waitForEvent('download'), share.click()]);

  expect(download.suggestedFilename()).toBe('codebeat-result.png');
  const path = await download.path();
  expect(path).not.toBeNull();
  // The card is a 1200x630 PNG with rendered text/panels — comfortably > 10KB.
  expect(statSync(path as string).size).toBeGreaterThan(10_240);
});
