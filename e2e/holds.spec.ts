import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { buildQueue } from '../src/game/queue';
import { parseSnippet } from '../src/data/snippets/loader';

// Quick Play is matcher-driven (coverage contract): with no custom problems,
// the hard chart's 204 notes deterministically pair with js-flatten-array
// (the perfect-band problem that wins the id tiebreak). Keep in sync with
// bestFittingProblem in src/ui/screens/App.tsx.
const MATCHED_SNIPPET = parseSnippet(
  JSON.parse(readFileSync('src/data/snippets/js-flatten-array.json', 'utf8')),
);

/**
 * Hold-note integration coverage: drives the REAL session/editor/overlay stack
 * on the hard chart (the only bundled chart with holds — 5 in the first 11s).
 *
 * Grades are timing-sensitive and CI jitter makes them unassertable; these
 * tests pin the mechanics instead: holds expire without stalling the session,
 * and a held press+release resolves through the press->held->release path.
 */

interface HoldTarget {
  t: number;
  d: number;
  key: string;
}

const DURATION = 105.04;

function holdTargets(): HoldTarget[] {
  const chart = JSON.parse(
    readFileSync('src/data/tracks/edm-detection-mode.hard.json', 'utf8'),
  ) as { notes: Array<{ t: number; d?: number }> };
  const cells = buildQueue(MATCHED_SNIPPET.code).cells;
  // Merge rule: note k pairs with cell k.
  // The retiered hard chart carries one early gap hold (~6.1s): rising
  // transitions take fills, and falls into full rests resolve via the gap
  // rule, so holds are sparse by design. One reachable target still drives
  // the full press/expire/release machinery.
  return chart.notes
    .map((n, i) => ({ t: n.t, d: n.d ?? 0, key: cells[i]?.key ?? '' }))
    .filter((n) => n.d > 0 && n.t < 16 && n.key.length === 1);
}

/** Song time estimated from the HUD progress bar (updates ~10Hz). */
async function songTime(page: Page): Promise<number> {
  const width = await page
    .locator('.progress-bar-fill')
    .evaluate((el) => (el as HTMLElement).style.width);
  const pct = parseFloat(width) || 0;
  return (pct / 100) * DURATION;
}

async function startHardRun(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  await page.goto('/');
  // Identity-shuffle stub: Quick Play must pick the first bundled track —
  // this spec's hold targets come from its hard chart.
  await page.evaluate(() => {
    Math.random = () => 0.999999;
  });
  await page.getByRole('button', { name: 'Play', exact: true }).click(); // Home -> Play menu
  await page.getByRole('button', { name: 'hard', exact: true }).click();
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.locator('canvas.cb-overlay')).toBeVisible({ timeout: 15_000 });
  return errors;
}

// Load-sensitive: a main-thread stall spanning a ±120ms window at every one
// of the five holds defeats even the in-page driver (observed only on a
// saturated host running consecutive suites; solo runs always pass). One
// retry keeps the tests honest — two consecutive failures = real regression.
test.describe.configure({ retries: 1 });

test.describe('hold notes drive the real session', () => {
  test('unpressed holds expire as misses without stalling the session', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const errors = await startHardRun(page);

    const accuracy = page.locator('.hud-accuracy');
    await expect(accuracy).toHaveText('100.0%'); // baseline before any judgment

    // All 5 early holds end by t=11.8s (last hold: 10.797 + 0.938 + 0.12).
    // With zero input every one of them (plus the taps) must expire as a miss
    // while the loop keeps advancing.
    await expect
      .poll(async () => songTime(page), { timeout: 30_000 })
      .toBeGreaterThan(12);
    const accText = await accuracy.textContent();
    expect(parseFloat(accText ?? '100')).toBeLessThan(100);

    await page.getByRole('button', { name: 'Quit', exact: true }).click();
    await expect(page.locator('.results')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('a held press and release resolves and scores', async ({ page }) => {
    test.setTimeout(90_000);
    const targets = holdTargets();
    expect(targets.length).toBeGreaterThanOrEqual(1); // chart sanity

    const errors = await startHardRun(page);
    const score = page.locator('.hud-score');
    await expect(score).toHaveText('0'); // baseline: nothing scored yet

    // Press ONLY the holds' own chars, timed to each start window. The driver
    // runs INSIDE the page (external key presses jitter by 100ms+ under load,
    // blowing the ±120ms window); dispatched KeyboardEvents still travel the
    // real input-bus → clock → scheduler path. Tap chars are never pressed,
    // so any score > 0 can only come from a hold resolving through
    // press -> held -> release.
    await page.evaluate(
      async ({ holds }) => {
        const fill = document.querySelector<HTMLElement>('.progress-bar-fill');
        const scoreEl = document.querySelector<HTMLElement>('.hud-score');
        const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
        const dispatch = (type: 'keydown' | 'keyup', key: string) =>
          window.dispatchEvent(
            new KeyboardEvent(type, { key, cancelable: true, bubbles: true }),
          );
        // The HUD only updates ~10Hz and lags further when rAF is throttled
        // under load, so displayed progress alone can be stale by 100-300ms.
        // Anchor each HUD change to performance.now() and extrapolate with
        // wall time between updates — drift vs the audio clock over a few
        // seconds is negligible next to the ±120ms windows.
        let lastWidth = '';
        let anchorSong = 0;
        let anchorPerf = performance.now();
        const songTime = () => {
          const width = fill?.style.width ?? '0';
          if (width !== lastWidth) {
            lastWidth = width;
            anchorSong = ((parseFloat(width) || 0) / 100) * 105.04;
            anchorPerf = performance.now();
          }
          return anchorSong + (performance.now() - anchorPerf) / 1000;
        };
        for (const target of holds) {
          const deadline = performance.now() + 45_000;
          while (songTime() < target.t - 0.03) {
            if (performance.now() > deadline || songTime() > target.t + 0.08) break;
            await sleep(5);
          }
          if (songTime() > target.t + 0.08) continue; // missed — next hold
          dispatch('keydown', target.key);
          await sleep(Math.ceil(target.d * 1000) + 60);
          dispatch('keyup', target.key);
          await sleep(150); // let the judgment/HUD settle
          if (parseInt(scoreEl?.textContent ?? '0', 10) > 0) return; // proven
        }
      },
      { holds: targets },
    );

    await expect
      .poll(async () => parseInt((await score.textContent()) ?? '0', 10), {
        timeout: 5_000,
      })
      .toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Quit', exact: true }).click();
    await expect(page.locator('.results')).toBeVisible();
    expect(errors).toEqual([]);
  });
});
