import { expect, test } from '@playwright/test';

/**
 * FLOW mode (POLISH.md P5): finish a problem → grade stamp → the next
 * (problem, matched music) phase starts seamlessly on the same screen; quit
 * ends the run with an aggregated per-phase results list. Custom problems
 * queue first, so two tiny ones give fast, deterministic phases (the bundled
 * track's chart dwarfs their cells — the coverage contract ends each phase
 * at the last typed character).
 */

const GAME_BOOT_TIMEOUT_MS = 15_000;

test('flow: phase completes to a stamp, chains to the next, quit aggregates', async ({
  page,
}) => {
  test.setTimeout(90_000);

  // Seed two tiny custom problems (phase 1 and 2 of the flow queue).
  await page.goto('/');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('tab', { name: 'Problems', exact: true }).click();
  for (const title of ['aaa one', 'aaa two']) {
    // The authoring form is collapsed by default (the tab opens on problems,
    // not on a form) and closes again on save — so open it each round.
    await page.getByRole('button', { name: '+ New problem' }).click();
    await page.getByLabel('Problem title').fill(title);
    await page.getByLabel('Problem code').fill('go(1)\ngo(2)');
    await page.getByRole('button', { name: 'Save problem', exact: true }).click();
    await expect(page.getByText(title, { exact: true })).toBeVisible();
  }

  // Learn (flow is the default mode) → Start.
  await page.goto('/');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.getByRole('button', { name: 'Learn', exact: true }).click();
  await expect(page.locator('.learn-count')).toContainText('match');
  await page.locator('.learn-start').click();
  await expect(page.locator('canvas.cb-overlay')).toBeVisible({
    timeout: GAME_BOOT_TIMEOUT_MS,
  });

  // Phase 1 auto-misses through its ~13 cells and completes → the stamp.
  await expect(page.locator('.game-stamp')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.game-stamp-phase')).toHaveText('PHASE 1 CLEAR');

  // The stamp clears and phase 2 is live on the same screen (no navigation).
  await expect(page.locator('.game-stamp')).toBeHidden({ timeout: 10_000 });
  await expect(page.locator('canvas.cb-overlay')).toBeVisible({
    timeout: GAME_BOOT_TIMEOUT_MS,
  });

  // Quit mid-phase-2 → aggregated results with a per-phase list.
  await page.getByRole('button', { name: 'Quit', exact: true }).click();
  await expect(page.locator('.results')).toBeVisible();
  const rows = page.locator('.results-phase-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('1.');
  await expect(rows.nth(1)).toContainText('(quit)');
  // Multi-problem runs never celebrate a per-track NEW BEST.
  await expect(page.locator('.results-new-best')).toHaveCount(0);

  // Tidy the custom problems for other specs.
  await page.goto('/');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('tab', { name: 'Problems', exact: true }).click();
  for (const title of ['aaa one', 'aaa two']) {
    await page.getByRole('button', { name: `Delete problem ${title}`, exact: true }).click();
  }
});
