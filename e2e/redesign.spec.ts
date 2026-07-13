import { expect, test, type Page } from '@playwright/test';

/**
 * Play-UI redesign invariants:
 * 1. Overlay canvas backing store tracks container size × devicePixelRatio at
 *    every display scale (the coordinate bug class behind mispositioned FX).
 * 2. No-scroll play: the whole snippet fits and scrollTop never moves while
 *    notes are live; the auto-fitted font is comfortably larger than Monaco's
 *    14px default.
 * 3. Themes: the picker persists, recolors the chrome instantly, and restyles
 *    Monaco + chrome on the next session.
 */

const GAME_BOOT_TIMEOUT_MS = 15_000;

async function startGame(page: Page): Promise<void> {
  await page.goto('/');
  // Identity-shuffle stub: Quick Play picks a RANDOM bundled track; these
  // layout tests assert font/no-scroll properties of the flagship pairing.
  await page.evaluate(() => {
    Math.random = () => 0.999999;
  });
  await page.getByRole('button', { name: 'Play', exact: true }).click(); // Home -> Play menu
  const playButton = page.getByRole('button', { name: 'Play', exact: true });
  await expect(playButton).toBeEnabled();
  await playButton.click();
  await expect(page.locator('.monaco-editor')).toBeVisible({ timeout: GAME_BOOT_TIMEOUT_MS });
  await expect(page.locator('canvas.cb-overlay')).toBeVisible();
}

interface OverlayMetrics {
  canvasWidth: number;
  canvasHeight: number;
  containerWidth: number;
  containerHeight: number;
  /** RENDERED canvas size (CSS px). A replaced element ignores inset-stretch,
   *  so without explicit width/height:100% this is container × dpr — the bug
   *  that scaled every drawn position by devicePixelRatio. */
  renderedWidth: number;
  renderedHeight: number;
  dpr: number;
}

async function overlayMetrics(page: Page): Promise<OverlayMetrics> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas.cb-overlay');
    const container = canvas?.parentElement;
    if (!canvas || !container) throw new Error('overlay canvas not mounted');
    const rect = canvas.getBoundingClientRect();
    return {
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      containerWidth: container.clientWidth,
      containerHeight: container.clientHeight,
      renderedWidth: rect.width,
      renderedHeight: rect.height,
      dpr: window.devicePixelRatio,
    };
  });
}

for (const scale of [1, 1.25, 2]) {
  test.describe(`deviceScaleFactor ${scale}`, () => {
    test.use({
      deviceScaleFactor: scale,
      viewport: { width: 1280, height: 720 },
    });

    test(`overlay canvas matches container × DPR at scale ${scale}`, async ({ page }) => {
      await startGame(page);
      // Let the first frames + any relayout settle, then require agreement.
      await expect
        .poll(async () => {
          const m = await overlayMetrics(page);
          return (
            Math.abs(m.canvasWidth - Math.round(m.containerWidth * m.dpr)) <= 1 &&
            Math.abs(m.canvasHeight - Math.round(m.containerHeight * m.dpr)) <= 1 &&
            // The rendered size must equal the CONTAINER (CSS px), not the
            // backing store: this is the assertion that catches dpr-scaled
            // drawing (canvas is replaced; inset alone doesn't stretch it).
            Math.abs(m.renderedWidth - m.containerWidth) <= 1 &&
            Math.abs(m.renderedHeight - m.containerHeight) <= 1 &&
            m.dpr === scale
          );
        })
        .toBe(true);

      await page.getByRole('button', { name: 'Quit', exact: true }).click();
      await expect(page.locator('.results')).toBeVisible();
    });
  });
}

test('play never scrolls and the auto-fitted font beats the old 14px default', async ({
  page,
}) => {
  test.setTimeout(45_000);
  await startGame(page);

  const readState = () =>
    page.evaluate(() => {
      // Monaco scrolls by transform, not native scrollTop — the on-screen
      // position of the topmost rendered line is the true "did the view move"
      // signal.
      const lines = [...document.querySelectorAll<HTMLElement>('.view-line')];
      const topMost = Math.min(...lines.map((l) => l.getBoundingClientRect().top));
      return {
        topMost,
        fontSize: lines[0] ? parseFloat(getComputedStyle(lines[0]).fontSize) : 0,
        lines: window.__cbEditorLines?.() ?? 0,
        rendered: lines.length,
      };
    });

  const initial = await readState();
  expect(initial.fontSize).toBeGreaterThanOrEqual(16);
  // Whole snippet visible: Monaco renders every model line (no virtualization
  // cut-off), which is only possible when the fitted block fits the viewport.
  expect(initial.rendered).toBe(initial.lines);

  // Let real judgments accumulate (auto-misses advance the cursor) and verify
  // the view held still the entire time.
  await expect(page.locator('.hud-grade-miss')).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(2_500);
  const later = await readState();
  expect(later.topMost).toBe(initial.topMost);
  expect(later.fontSize).toBe(initial.fontSize);

  await page.getByRole('button', { name: 'Quit', exact: true }).click();
  await expect(page.locator('.results')).toBeVisible();
});

test('theme picker recolors chrome live, persists, and restyles the next session', async ({
  page,
}) => {
  await page.goto('/');
  const bodyBg = () =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor);

  const darkBg = await bodyBg();

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('radio', { name: 'Light', exact: true }).click();
  await expect
    .poll(bodyBg, { message: 'chrome should recolor instantly' })
    .not.toBe(darkBg);
  await expect(page.locator('html')).toHaveAttribute('data-cb-theme', 'light');
  // color-scheme opts the light theme out of Chrome's Auto Dark repaint
  // ('only light' is the documented opt-out; Chromium normalizes the order)
  // and styles native controls to match the theme.
  const colorScheme = () =>
    page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  expect(await colorScheme()).toBe('light only');

  // Persistence: a fresh load re-applies the stored theme before render.
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-cb-theme', 'light');
  expect(await bodyBg()).not.toBe(darkBg);
  expect(await colorScheme()).toBe('light only');

  // Dark themes declare dark (native controls follow; Auto Dark skips).
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('radio', { name: 'Dark+', exact: true }).click();
  expect(await colorScheme()).toBe('dark');
  await page.getByRole('radio', { name: 'Light', exact: true }).click();
  await page.getByRole('button', { name: 'Back to menu', exact: true }).click();

  // Monaco follows: the editor background inside a session is the vs (light)
  // near-white (#fffffe — Monaco quirk), nothing like the vs-dark default.
  await page.getByRole('button', { name: 'Play', exact: true }).click(); // Home -> Play menu
  const playButton = page.getByRole('button', { name: 'Play', exact: true });
  await playButton.click();
  await expect(page.locator('.monaco-editor')).toBeVisible({ timeout: GAME_BOOT_TIMEOUT_MS });
  const editorChannels = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.monaco-editor .monaco-editor-background');
    const bg = el ? getComputedStyle(el).backgroundColor : '';
    return bg.match(/\d+/g)?.slice(0, 3).map(Number) ?? [];
  });
  expect(editorChannels).toHaveLength(3);
  for (const channel of editorChannels) expect(channel).toBeGreaterThan(240);

  await page.getByRole('button', { name: 'Quit', exact: true }).click();
  await expect(page.locator('.results')).toBeVisible();

  // Leave storage clean for other specs (they assume the default theme).
  await page.evaluate(() => localStorage.removeItem('codebeat.settings.v1'));
});

test('practice mode: metronome chart, beat circle with grade word, Esc pause/resume', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Play', exact: true }).click(); // Home -> Play menu
  await page.getByRole('button', { name: 'Practice', exact: true }).click();
  await expect(page.locator('.monaco-editor')).toBeVisible({ timeout: GAME_BOOT_TIMEOUT_MS });
  await expect(page.locator('canvas.cb-overlay')).toBeVisible();

  // Single-key drill rendered: the document is exclusively the practice char.
  await expect
    .poll(() => page.evaluate(() => window.__cbEditorLines?.() ?? 0))
    .toBe(12);

  // The beat circle is live and the first expiring note pops a grade word
  // INSIDE it (first note at 0.5s + 0.6s/beat cadence + judge window).
  await expect(page.locator('.game-beat-circle')).toBeVisible();
  await expect(page.locator('.game-beat-circle .hud-grade-miss')).toBeVisible({
    timeout: 15_000,
  });

  // Focus-steal regression: clicking the CODE focuses Monaco, whose key
  // handling used to swallow game keys before the window listener saw them
  // ("typing does nothing until I pause"). Game input now rides the capture
  // phase — a key pressed with the editor focused still reaches the game
  // (any grade pop, including the TOO EARLY stray, proves the path).
  await page.locator('.view-lines').click();
  await page.keyboard.press('j');
  await expect(page.locator('.game-beat-circle .hud-grade-pop')).toBeVisible({
    timeout: 3_000,
  });

  // Spectrum ring: the canvas paints the metronome's clicks — two samples a
  // beat apart must differ while playing.
  const spectrumShot = () =>
    page.evaluate(() =>
      document.querySelector<HTMLCanvasElement>('canvas.game-spectrum')!.toDataURL(),
    );
  const s1 = await spectrumShot();
  await page.waitForTimeout(650);
  expect(await spectrumShot()).not.toBe(s1);

  // Vibe combo never fires spuriously: an all-miss run stays tier 0.
  await expect(page.locator('.vibe-layer')).toHaveAttribute('data-tier', '0');

  const progressWidthNow = () =>
    page.evaluate(
      () =>
        parseFloat(
          document.querySelector<HTMLElement>('.progress-bar-fill')?.style.width ?? '0',
        ) || 0,
    );

  // Esc pauses: overlay shows, progress freezes, and the spectrum ring
  // freezes on its last frame (the driver stops feeding it).
  await page.keyboard.press('Escape');
  await expect(page.locator('.game-paused')).toBeVisible();
  const frozen = await progressWidthNow();
  const frozenSpectrum = await spectrumShot();
  await page.waitForTimeout(900);
  expect(await progressWidthNow()).toBe(frozen);
  expect(await spectrumShot()).toBe(frozenSpectrum);

  // Esc starts the 3-2-1 resume countdown: the paused card yields to the
  // count while the game stays frozen, then progress moves again.
  await page.keyboard.press('Escape');
  await expect(page.locator('.game-paused')).toBeHidden();
  await expect(page.locator('.game-countdown-number')).toBeVisible();
  expect(await progressWidthNow()).toBe(frozen); // still frozen mid-count
  await expect(page.locator('.game-countdown')).toBeHidden({ timeout: 5_000 });
  await expect.poll(progressWidthNow, { timeout: 10_000 }).toBeGreaterThan(frozen);

  await page.getByRole('button', { name: 'Quit', exact: true }).click();
  await expect(page.locator('.results')).toBeVisible();
});

// Load-sensitive like holds/calibration: 12 timed presses must each land in
// a ±120ms window; one stall-eaten window resets the combo. Scoped retry.
test.describe('vibe combo', () => {
  test.describe.configure({ retries: 1 });

  test('a clean streak lights vibe tier 1 (practice metronome driver)', async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto('/');
    await page.getByRole('button', { name: 'Play', exact: true }).click(); // Home -> Play menu
    await page.getByRole('button', { name: 'Practice', exact: true }).click();
    await expect(page.locator('canvas.cb-overlay')).toBeVisible({ timeout: GAME_BOOT_TIMEOUT_MS });
    await expect(page.locator('.vibe-layer')).toHaveAttribute('data-tier', '0');

    // Practice normal: one note per 0.6s beat from 0.5s; line 1 is seven j's,
    // then Enter, then f's — 12 clean hits pass the tier-1 threshold (8) with
    // margin for the energy attack to cross 1.0. In-page driver: external
    // key presses jitter >100ms under load (documented flake), dispatched
    // KeyboardEvents ride the real input bus.
    const KEYS = ['j', 'j', 'j', 'j', 'j', 'j', 'j', 'Enter', 'f', 'f', 'f', 'f'];
    await page.evaluate(
      async ({ keys, startSec, intervalSec, trackSec }) => {
        const fill = document.querySelector<HTMLElement>('.progress-bar-fill');
        const songTime = () =>
          ((parseFloat(fill?.style.width ?? '0') || 0) / 100) * trackSec;
        const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
        const press = (key: string) => {
          window.dispatchEvent(
            new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true }),
          );
          window.dispatchEvent(
            new KeyboardEvent('keyup', { key, cancelable: true, bubbles: true }),
          );
        };
        const deadline = performance.now() + 40_000;
        for (let i = 0; i < keys.length; i++) {
          const t = startSec + i * intervalSec;
          while (songTime() < t - 0.05 && performance.now() < deadline) await sleep(15);
          press(keys[i]);
        }
      },
      { keys: KEYS, startSec: 0.5, intervalSec: 0.6, trackSec: 59 },
    );

    // The streak lit tier 1: combo passed 8 and energy crossed 1.0.
    await expect(page.locator('.vibe-layer')).toHaveAttribute('data-tier', /^[123]$/, {
      timeout: 15_000,
    });

    await page.getByRole('button', { name: 'Quit', exact: true }).click();
    await expect(page.locator('.results')).toBeVisible();
  });
});

test('windowed long problems page-turn as the cursor advances (paged auto-scroll)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  // A 40-line problem cannot fit whole at a comfortable font: windowed mode.
  // Ultra-short lines keep the cursor advancing fast enough (auto-misses at
  // the pulse rate) to cross the 70% trigger line inside the headless audio
  // clock's safe span.
  await page.goto('/');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('tab', { name: 'Problems', exact: true }).click();
  await page.getByRole('button', { name: '+ New problem' }).click();
  await page.getByLabel('Problem title').fill('pager');
  await page.getByLabel('Problem code').fill(
    Array.from({ length: 40 }, () => 'hi').join('\n'),
  );
  await page.getByRole('button', { name: 'Save problem', exact: true }).click();
  await expect(page.getByText('pager', { exact: true })).toBeVisible();

  // Problem-first now MIRRORS music-first: it offers the music that fits, and
  // the top row is the best fit. One click through the picker.
  await page.getByRole('button', { name: 'Play pager', exact: true }).click();
  const picker = page.locator('.picker');
  await expect(picker).toBeVisible({ timeout: GAME_BOOT_TIMEOUT_MS });
  await picker.locator('.picker-best').click();
  await expect(page.locator('canvas.cb-overlay')).toBeVisible({ timeout: GAME_BOOT_TIMEOUT_MS });

  // The first rendered line starts on screen; after enough auto-missed lines
  // cross the trigger, a page turn scrolls it up (or out of the render set).
  const firstLineTop = () =>
    page.evaluate(() => {
      const lines = [...document.querySelectorAll<HTMLElement>('.view-line')];
      if (lines.length === 0) return Number.NaN;
      return Math.min(...lines.map((l) => l.getBoundingClientRect().top));
    });
  const initialTop = await firstLineTop();
  // Generous window: the matcher pairs 'pager' with whichever bundled chart
  // fits best, and the slowest qualifying track (60 BPM ≈ 1 note/s) takes
  // ~40s of auto-misses to push the cursor across the 70% trigger.
  await expect
    .poll(async () => (await firstLineTop()) - initialTop, {
      timeout: 50_000,
      message: 'the view should page-turn upward as the active line crosses the trigger',
    })
    .toBeLessThan(-20);

  // Ball/dot alignment survives the scroll (cell-keyed per frame): the
  // overlay canvas still matches the container after turning.
  const m = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas.cb-overlay')!;
    const rect = canvas.getBoundingClientRect();
    return { w: rect.width, cw: canvas.parentElement!.clientWidth };
  });
  expect(Math.abs(m.w - m.cw)).toBeLessThanOrEqual(1);

  await page.getByRole('button', { name: 'Quit', exact: true }).click();
  await expect(page.locator('.results')).toBeVisible();
  // Tidy: remove the custom problem so other specs see a clean library.
  await page.goto('/');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('tab', { name: 'Problems', exact: true }).click();
  await page.getByRole('button', { name: 'Delete problem pager', exact: true }).click();
});
