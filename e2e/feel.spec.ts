import { expect, test, type Page } from '@playwright/test';

const SETTINGS_STORAGE_KEY = 'codebeat.settings.v1';
const CALIBRATION_TAPS = 16;

/**
 * Waits until the beat-pulse circle's `--calibration-beat-scale` custom
 * property (set every animation frame in Calibrate.tsx `drawPulse`, driven by
 * `ctx.currentTime - metronome.beatTime(0)`) crosses `threshold` in the given
 * direction. Riding this real audio-clock-derived signal — instead of a fixed
 * wall-clock `waitForTimeout` guess at the beat period — keeps every tap
 * within a consistent few-ms window of an actual beat onset regardless of
 * test-runner scheduling jitter, which is what `computeCalibration`'s 75ms
 * outlier tolerance needs to reliably accept taps.
 */
async function waitForBeatScale(
  page: Page,
  comparator: 'above' | 'below',
  threshold: number,
): Promise<void> {
  await page.waitForFunction(
    ({ comparator, threshold }) => {
      const el = document.querySelector('.calibrate-beat-circle');
      if (!el) return false;
      const scale = parseFloat(
        getComputedStyle(el).getPropertyValue('--calibration-beat-scale'),
      );
      if (!Number.isFinite(scale)) return false;
      return comparator === 'above' ? scale > threshold : scale < threshold;
    },
    { comparator, threshold },
    { timeout: 3_000 },
  );
}

test('settings round-trip: volume change persists across reload', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();

  const volumeSlider = page.locator('#settings-volume');
  const volumeReadout = page.locator('output[for="settings-volume"]');

  // Baseline: default volume is 90% (src/persistence/settings.ts DEFAULT_SETTINGS).
  await expect(volumeReadout).toHaveText('90%');

  await volumeSlider.focus();
  await page.keyboard.press('Home'); // range input: jumps to min (0%).
  await expect(volumeReadout).toHaveText('0%');

  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();

  await expect(page.locator('output[for="settings-volume"]')).toHaveText('0%');
});

// Load-sensitive like the holds suite: 16 real metronome-paced taps need the
// audio clock and the event loop to stay honest for ~8s straight. Under the
// full parallel suite the host can starve that window; solo runs always pass.
// One retry keeps the test honest — two consecutive failures = real regression.
test.describe.configure({ retries: 1 });

test('calibration flow: 16 metronome-paced taps reach the result stage and Save writes settings', async ({
  page,
}) => {
  test.setTimeout(30_000);
  await page.goto('/');

  // Baseline: no settings have been written yet in this fresh browser context.
  const settingsBefore = await page.evaluate(
    (key) => localStorage.getItem(key),
    SETTINGS_STORAGE_KEY,
  );
  expect(settingsBefore).toBeNull();

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Recalibrate', exact: true }).click();

  await expect(page.locator('.calibrate-title')).toHaveText('Calibration');
  await expect(page.locator('.calibrate-status')).toHaveText('Keep a steady rhythm.', {
    timeout: 5_000,
  });

  for (let i = 0; i < CALIBRATION_TAPS; i++) {
    // Beat pulse decays from ~1.16 back toward 1 over each beat period; wait
    // for a trough first (skip past any beat this iteration might already be
    // riding), then for the next beat's onset, and tap right on it.
    await waitForBeatScale(page, 'below', 1.03);
    await waitForBeatScale(page, 'above', 1.12);
    await page.keyboard.press('f');
    if (i === 3) {
      // Mid-flow progress check: proves taps are actually being counted,
      // not just that the loop ran.
      await expect(page.locator('.calibrate-counter')).toHaveText('4 / 16');
    }
  }

  await expect(page.locator('.calibrate-title')).toHaveText('Calibration complete', {
    timeout: 5_000,
  });
  await expect(page.locator('.calibrate-result-value')).toBeVisible();

  await page.getByRole('button', { name: 'Save', exact: true }).click();

  // Save navigates back to the menu.
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();

  // Settings got written. The offset value itself doesn't matter — only that
  // the calibration flow ran to completion and persisted something.
  const settingsAfter = await page.evaluate(
    (key) => localStorage.getItem(key),
    SETTINGS_STORAGE_KEY,
  );
  expect(settingsAfter).not.toBeNull();
  const parsed = JSON.parse(settingsAfter as string) as { userOffsetMs?: unknown };
  expect(Number.isFinite(parsed.userOffsetMs)).toBe(true);

  // Let the metronome's AudioContext.close() (fire-and-forget in
  // Calibrate.tsx's teardown()) actually settle before the next test spins up
  // its own real-time audio session in this same browser process.
  await page.waitForTimeout(1_000);
});

// NOTE: both runs here quit early, so this proves only the PB *line* resolves
// on the quit path ('—'). Numeric PB and the NEW BEST badge are covered by
// src/ui/screens/Results.test.tsx; the hold/press integration lives in
// e2e/holds.spec.ts.
test('personal best line renders across two quit runs', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/');

  await page.getByRole('button', { name: 'Play', exact: true }).click(); // Home -> Play menu
  const easyButton = page.getByRole('button', { name: 'easy', exact: true });
  await easyButton.click();
  await expect(easyButton).toHaveAttribute('aria-pressed', 'true');

  const results = page.locator('.results');
  const pbLine = page.locator('.results-personal-best');

  // --- First run: play ~10s, quit, results show a resolved PB line. ---
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.locator('canvas.cb-overlay')).toBeVisible({ timeout: 15_000 });

  await page.waitForTimeout(10_000);

  await page.getByRole('button', { name: 'Quit', exact: true }).click();
  await expect(results).toBeVisible();
  // bestScore() (src/persistence/db.ts) only considers completed (non-quit)
  // runs, so a quit run's own personal-best lookup always resolves to "—" —
  // the assertion here is that the async lookup *resolves* (leaves
  // "Loading...") rather than that it becomes numeric.
  await expect(pbLine).not.toContainText('Loading...', { timeout: 10_000 });
  await expect(pbLine).toHaveText('Personal best: —');

  // Let the first session's AudioContext.close() (fire-and-forget in
  // session.ts's closeCtx(), triggered by Game.tsx's unmount when this Quit
  // navigated to Results) settle before the second run opens a fresh one.
  await page.waitForTimeout(1_000);

  // --- Second run: Exit (results → home) then replay exercises the
  // previous-best compare path. ---
  await page.getByRole('button', { name: 'Exit', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Play', exact: true }).click(); // Home -> Play menu
  await page.getByRole('button', { name: 'Play', exact: true }).click(); // Play menu -> game
  await expect(page.locator('canvas.cb-overlay')).toBeVisible({ timeout: 15_000 });

  await page.waitForTimeout(5_000);

  await page.getByRole('button', { name: 'Quit', exact: true }).click();
  await expect(results).toBeVisible();
  await expect(pbLine).not.toContainText('Loading...', { timeout: 10_000 });
  // Still resolves cleanly on the second run (previousBest lookup + save +
  // re-lookup all ran again without hanging or crashing the results screen) —
  // both runs are quit, so it's still "—", not a new numeric best.
  await expect(pbLine).toHaveText('Personal best: —');

  // Let the second session's AudioContext.close() actually settle before the
  // next test spins up its own real-time audio session in this same browser
  // process.
  await page.waitForTimeout(2_000);
});
