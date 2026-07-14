import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/**
 * Library gameplay integration: add music → analyze → matcher-driven play,
 * the coverage contract's TOO-SHORT refusal and natural-COMPLETION paths,
 * the cached re-add path, and deletion. (Library UI details — rename,
 * custom-problem validation, empty state — live in library.spec.ts.)
 */

const GAME_BOOT_TIMEOUT_MS = 15_000;
const ANALYSIS_TIMEOUT_MS = 40_000;
const SAMPLE_RATE = 22_050;
const DURATION_SEC = 20;
const BPM = 120;
const FILE_NAME = 'codebeat-120bpm-click.wav';

function writeAscii(view: DataView, offset: number, value: string): void {
  for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
}

/** 20s of 120 BPM eighth-note clicks — a clean, detectable chart source. */
function makeClickTrackWav(): Buffer {
  const sampleCount = SAMPLE_RATE * DURATION_SEC;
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
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  const pcm = new Float64Array(sampleCount);
  const eighthSec = 60 / BPM / 2;
  const clickSamples = Math.round(SAMPLE_RATE * 0.018);
  for (let click = 1; click * eighthSec < DURATION_SEC; click++) {
    const start = Math.round(click * eighthSec * SAMPLE_RATE);
    const amplitude = click % 8 === 0 ? 0.95 : click % 2 === 0 ? 0.82 : 0.7;
    for (let i = 0; i < clickSamples && start + i < sampleCount; i++) {
      const t = i / SAMPLE_RATE;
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

interface UploadTrace {
  messages: string[];
  sawProgress: boolean;
  maxProgress: number;
}

/** Observe `.lib-status` mutations so analysis phases can be asserted post-hoc. */
async function startUploadTrace(page: Page): Promise<void> {
  await page.evaluate(() => {
    const trace: UploadTrace = { messages: [], sawProgress: false, maxProgress: 0 };
    const record = (): void => {
      const message = document.querySelector('.lib-status')?.textContent?.trim();
      if (message && trace.messages[trace.messages.length - 1] !== message) {
        trace.messages.push(message);
      }
      const progress = document.querySelector<HTMLProgressElement>('.lib-progress');
      if (progress) {
        trace.sawProgress = true;
        if (Number.isFinite(progress.value)) {
          trace.maxProgress = Math.max(trace.maxProgress, progress.value);
        }
      }
    };
    const status = document.querySelector('.lib-status');
    if (!status) throw new Error('Library status element was not rendered');
    const observer = new MutationObserver(record);
    observer.observe(status, { attributes: true, childList: true, subtree: true });
    record();
    const state = window as unknown as {
      __codebeatUploadTrace: UploadTrace;
      __codebeatUploadObserver: MutationObserver;
    };
    state.__codebeatUploadTrace = trace;
    state.__codebeatUploadObserver = observer;
  });
}

async function finishUploadTrace(page: Page): Promise<UploadTrace> {
  return page.evaluate(() => {
    const state = window as unknown as {
      __codebeatUploadTrace: UploadTrace;
      __codebeatUploadObserver: MutationObserver;
    };
    state.__codebeatUploadObserver.disconnect();
    return state.__codebeatUploadTrace;
  });
}

async function openLibrary(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(page.locator('.lib-file-input')).toBeEnabled();
}

test.describe.serial('library gameplay integration', () => {
  let context: BrowserContext;
  let page: Page;
  const wav = makeClickTrackWav();

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext();
    page = await context.newPage();
  });

  test.afterAll(async () => {
    await context.close();
  });

  test('analyzes an added WAV; matcher REFUSES a chart too short for every problem', async () => {
    test.setTimeout(90_000);
    await openLibrary(page);
    await startUploadTrace(page);

    await page.locator('.lib-file-input').setInputFiles({
      name: FILE_NAME,
      mimeType: 'audio/wav',
      buffer: wav,
    });
    await expect(page.locator('.lib-track-card')).toHaveCount(1, {
      timeout: ANALYSIS_TIMEOUT_MS,
    });
    const trace = await finishUploadTrace(page);
    expect(trace.sawProgress).toBe(true);
    expect(trace.messages).toContain('Finding beats...');

    // Play from the card: with no custom problems yet, even the smallest
    // corpus problem needs more keys than this ~40-note chart has. The
    // coverage contract forbids looping, so the problem picker must explain
    // the refusal in place and NO game starts.
    await page.getByRole('button', { name: `Play ${FILE_NAME}` }).click();
    const picker = page.getByRole('dialog', { name: 'Pick a problem' });
    await expect(picker).toBeVisible({ timeout: GAME_BOOT_TIMEOUT_MS });
    await expect(picker.getByRole('alert')).toContainText(
      /too short for every\s+problem/,
    );
    await expect(page.locator('canvas.cb-overlay')).toHaveCount(0);
    // Cancel returns to the library, ready to act on the advice.
    await picker.getByRole('button', { name: 'Cancel' }).click();
    await expect(picker).toHaveCount(0);
    await expect(page.locator('.lib-track-card')).toHaveCount(1);
  });

  test('chart editor: opens from the library card, drops markers, lists timecodes', async () => {
    test.setTimeout(60_000);
    await openLibrary(page);
    await page.getByRole('button', { name: `Edit chart ${FILE_NAME}` }).click();
    await expect(page.locator('.inspect-timeline')).toBeVisible();
    // Decode finishes: Play enables.
    const playButton = page.getByRole('button', { name: 'Play (Space)' });
    await expect(playButton).toBeEnabled({ timeout: 15_000 });

    // Seek forward, drop two markers via the keyboard.
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('m');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('m');
    const markerJumps = page.locator('.inspect-marker-jump');
    await expect(markerJumps).toHaveCount(2);
    await expect(markerJumps.nth(0)).toHaveText('0:02.000');
    await expect(markerJumps.nth(1)).toHaveText('0:04.000');
    await expect(page.getByRole('button', { name: 'Copy markers' })).toBeEnabled();

    // Playback runs: the timecode advances.
    await playButton.click();
    await page.waitForTimeout(700);
    const tc = await page.locator('.inspect-timecode').innerText();
    expect(parseFloat(tc.split(':')[1])).toBeGreaterThan(4);

    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.locator('.lib-track-card')).toHaveCount(1);
  });

  test('re-adding identical bytes takes the cached path without analysis', async () => {
    await openLibrary(page);
    await startUploadTrace(page);
    await page.locator('.lib-file-input').setInputFiles({
      name: FILE_NAME,
      mimeType: 'audio/wav',
      buffer: wav,
    });
    await expect(page.locator('.lib-status')).toContainText(/cached/i, { timeout: 15_000 });
    const trace = await finishUploadTrace(page);
    expect(trace.messages).not.toContain('Finding beats...');
    expect(trace.messages).not.toContain('Detecting tempo...');
    await expect(page.locator('.lib-track-card')).toHaveCount(1);
  });

  test('a small custom problem completes NATURALLY at its last character', async () => {
    test.setTimeout(60_000);
    // Create a small problem: with the ~40-note chart it is a perfect fit,
    // so the matcher pairs them (where the corpus alone was refused) and the
    // phase ends when the last cell resolves — before the music. No quit
    // marker, and no natural-end fallback breadcrumb.
    await openLibrary(page);
    await page.getByRole('tab', { name: 'Problems', exact: true }).click();
    await page.getByRole('button', { name: '+ New problem' }).click();
    await page.getByLabel('Problem title').fill('tiny loop');
    await page.getByLabel('Problem code').fill('for i in range(3):\n    go(i)');
    await page.getByRole('button', { name: 'Save problem', exact: true }).click();
    await expect(page.getByText('tiny loop', { exact: true })).toBeVisible();

    await page.getByRole('tab', { name: 'Music', exact: true }).click();
    await page.getByRole('button', { name: `Play ${FILE_NAME}` }).click();
    // Music-first now offers the fitting problems; the tiny custom is the
    // only one this ~40-note chart can cover.
    const picker = page.locator('.picker');
    await expect(picker).toBeVisible({ timeout: GAME_BOOT_TIMEOUT_MS });
    await expect(picker.getByText('● perfect fit')).toBeVisible();
    await picker.getByRole('button', { name: 'Play tiny loop', exact: true }).click();
    await expect(page.locator('canvas.cb-overlay')).toBeVisible({
      timeout: GAME_BOOT_TIMEOUT_MS,
    });

    await expect(page.locator('.results')).toBeVisible({ timeout: 45_000 });
    await expect(page.getByText('(quit early)', { exact: true })).toHaveCount(0);
    // Persisted as the baseline best; zero-score runs do not celebrate.
    await expect(page.getByText('Personal best: 0', { exact: true })).toBeVisible();
    await expect(page.locator('.results-new-best')).toHaveCount(0);
    const beatSync = page
      .locator('.results-stats dt', { hasText: /^Beat sync$/ })
      .locator('xpath=following-sibling::dd[1]');
    await expect(beatSync).toHaveText(/^\d+(\.\d+)?%$/);
  });

  test('deletes the cached track from the library', async () => {
    await openLibrary(page);
    await expect(page.locator('.lib-track-card')).toHaveCount(1);
    await page.getByRole('button', { name: `Delete ${FILE_NAME}` }).click();
    await expect(page.locator('.lib-track-card')).toHaveCount(0);
  });
});
