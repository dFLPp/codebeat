import { expect, test, type Locator, type Page } from '@playwright/test';

const GAME_BOOT_TIMEOUT_MS = 15_000;
const GRID_OFFSET_MS = 16;
const FIRST_JUDGMENT_TIMEOUT_MS = GRID_OFFSET_MS + 15_000;

async function readNumber(locator: Locator): Promise<number> {
  const text = await locator.innerText();
  const match = text.match(/\d+(?:\.\d+)?/);
  if (!match) throw new Error(`Expected a number in ${JSON.stringify(text)}`);
  return Number(match[0]);
}

async function startGame(page: Page): Promise<void> {
  // Quick Play picks a RANDOM bundled track; these tests hardcode the first
  // track's chart timings. random→~1 makes Fisher–Yates the identity, so
  // the shuffle deterministically keeps edm-detection-mode first.
  await page.evaluate(() => {
    Math.random = () => 0.999999;
  });
  await page.getByRole('button', { name: 'Play', exact: true }).click(); // Home -> Play menu
  const playButton = page.getByRole('button', { name: 'Play', exact: true });
  await expect(playButton).toBeEnabled();
  await playButton.click();

  await expect(page.locator('.monaco-editor')).toBeVisible({
    timeout: GAME_BOOT_TIMEOUT_MS,
  });
  await expect(page.locator('canvas.cb-overlay')).toBeVisible();
}

test('menu renders the bundled track and privacy details', async ({ page }) => {
  await page.goto('/');

  await expect(
    page.getByText('Your audio never leaves your device.', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Play', exact: true }).click(); // Home -> Play menu
  await expect(page.getByText('Kevin MacLeod', { exact: false })).toBeVisible();

  const license = page.getByRole('link', { name: 'CC BY 4.0', exact: true });
  await expect(license).toBeVisible();
  await expect(license).toHaveAttribute(
    'href',
    'https://creativecommons.org/licenses/by/4.0/',
  );

  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeEnabled();
});

test('no-input run accumulates misses and quit shows results', async ({ page }) => {
  test.setTimeout(45_000);
  await page.goto('/');

  const results = page.locator('.results');
  await expect(results).toHaveCount(0);
  await startGame(page);

  const score = page.locator('.hud-score');
  const combo = page.locator('.hud-combo');
  const accuracy = page.locator('.hud-accuracy');
  await expect(score).toHaveText('0');
  await expect(combo).toHaveText('×0');
  await expect(accuracy).toHaveText('100.0%');

  await expect
    .poll(() => readNumber(accuracy), {
      timeout: FIRST_JUDGMENT_TIMEOUT_MS,
      intervals: [100, 250, 500],
      message: 'accuracy should fall once the first note is missed',
    })
    .toBeLessThan(100);
  await expect(combo).toHaveText('×0');
  await expect(score).toHaveText('0');
  await expect(results).toHaveCount(0);

  await page.getByRole('button', { name: 'Quit', exact: true }).click();

  await expect(results).toBeVisible();
  await expect(page.locator('.results-letter')).toHaveText('D');
  await expect(page.getByText('(quit early)', { exact: true })).toBeVisible();

  const missCount = page
    .locator('.results-stats dt', { hasText: /^Miss$/ })
    .locator('xpath=following-sibling::dd[1]');
  await expect.poll(() => readNumber(missCount)).toBeGreaterThan(0);
});

test('repeating the first correct key lands a scored judgment', async ({ page }) => {
  test.setTimeout(45_000);
  await page.goto('/');

  const results = page.locator('.results');
  await expect(results).toHaveCount(0);
  await startGame(page);

  await expect(page.locator('.view-lines')).toContainText('function flatten');
  const score = page.locator('.hud-score');
  await expect(score).toHaveText('0');

  // Depends on note 0 (cell 'f' of "function") being the only 'f'-keyed note
  // this can reach: presses before its window opens are ignored (no judgment),
  // so a press landing inside the window is the correct key and must score —
  // a wrong-key consume would instead pin the score at 0.
  //
  // Timing is synced to the HUD progress bar rather than blind-paced: the
  // previous fixed 150ms cadence lost the whole ±120ms window whenever the
  // machine stalled >240ms under load (documented flake). Bursting presses
  // only across the window span survives those stalls.
  // The driver runs INSIDE the page: external (Playwright round-trip) key
  // presses jitter by 100ms+ under machine load, blowing the ±120ms window
  // (documented flake). In-page dispatch of real KeyboardEvents still travels
  // the real input-bus → clock → scheduler path, with no transport jitter.
  // Presses before the window opens are ignored by design, so a generous
  // burst across the window span is safe and deterministic.
  const NOTE0_SEC = 1.891; // first note of the normal chart
  const TRACK_SEC = 105.04;
  await page.evaluate(
    async ({ noteSec, trackSec }) => {
      const fill = document.querySelector<HTMLElement>('.progress-bar-fill');
      const songTime = () =>
        ((parseFloat(fill?.style.width ?? '0') || 0) / 100) * trackSec;
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const deadline = performance.now() + 20_000;
      while (songTime() < noteSec - 0.45 && performance.now() < deadline) {
        await sleep(25);
      }
      // Burst across the whole window span (+ HUD staleness margin).
      while (songTime() < noteSec + 0.3 && performance.now() < deadline) {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'f', cancelable: true, bubbles: true }),
        );
        await sleep(30);
      }
    },
    { noteSec: NOTE0_SEC, trackSec: TRACK_SEC },
  );
  await expect
    .poll(() => readNumber(score), {
      timeout: 3_000,
      message: 'a correct first key inside the window must land a scored judgment',
    })
    .toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Quit', exact: true }).click();
  await expect(page.getByText('(quit early)', { exact: true })).toBeVisible();
});
