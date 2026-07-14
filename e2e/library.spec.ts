import { expect, test, type BrowserContext, type Page } from '@playwright/test';

// NOTE: This spec drives the Library screen via a `Library` button on Home.
// That button/route is added by the App-routing workstream (P2/P3 wiring); the
// spec is written against the final selectors and should be run once the route
// exists. It does not create the route itself.

const SAMPLE_RATE = 22_050;
const DURATION_SEC = 20;
const BPM = 120;
const FILE_NAME = 'codebeat-lib-120bpm.wav';
const ANALYSIS_TIMEOUT_MS = 30_000;

function writeAscii(view: DataView, offset: number, value: string): void {
  for (let i = 0; i < value.length; i++) {
    view.setUint8(offset + i, value.charCodeAt(i));
  }
}

/** Encodes a 16-bit PCM, mono WAV of steady clicks (copied from upload.spec). */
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

async function openLibrary(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(page.locator('.lib-title')).toHaveText('Library');
}

test.describe.serial('library', () => {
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

  test('shows the empty-state CTA and adds a track', async () => {
    test.setTimeout(60_000);
    await openLibrary(page);

    // Onboarding empty state.
    await expect(page.getByText('Add a new track', { exact: true })).toBeVisible();
    await expect(page.locator('.lib-track-card')).toHaveCount(0);

    await page.locator('.lib-file-input').setInputFiles({
      name: FILE_NAME,
      mimeType: 'audio/wav',
      buffer: wav,
    });

    const card = page.locator('.lib-track-card');
    await expect(card).toHaveCount(1, { timeout: ANALYSIS_TIMEOUT_MS });
    await expect(card.locator('.lib-track-title')).toHaveText(FILE_NAME);
    // Duration / BPM / confidence badges are present.
    await expect(card.locator('.lib-badge')).toHaveCount(3);
    await expect(page.locator('.lib-footprint')).toBeVisible();
  });

  test('renames a track and the name persists across reload', async () => {
    test.setTimeout(30_000);
    await page.getByRole('button', { name: `Rename ${FILE_NAME}` }).click();
    const input = page.getByRole('textbox', { name: `New name for ${FILE_NAME}` });
    await input.fill('My Anthem');
    await input.press('Enter');

    await expect(page.locator('.lib-track-title')).toHaveText('My Anthem');

    // Reload: the display name is IndexedDB metadata, so it survives.
    await openLibrary(page);
    await expect(page.locator('.lib-track-title')).toHaveText('My Anthem');
  });

  /** The authoring form is collapsed by default; opening it is idempotent. */
  async function openProblemForm(): Promise<void> {
    const toggle = page.getByRole('button', { name: '+ New problem' });
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await expect(page.getByLabel('Problem title')).toBeVisible();
  }

  test('rejects an over-long custom problem paste', async () => {
    test.setTimeout(30_000);
    await page.getByRole('tab', { name: 'Problems' }).click();
    // The tab lands on the CORPUS, not on a form — that is the point of the
    // collapse. The corpus heading is what greets you.
    await expect(page.getByRole('heading', { name: /Corpus/ })).toBeVisible();
    await openProblemForm();

    const code = Array.from({ length: 121 }, (_, i) => `x = ${i}`).join('\n');
    await page.getByLabel('Problem code').fill(code);

    await expect(page.locator('.lib-validation')).toContainText('lines');
    await expect(page.getByRole('button', { name: 'Save problem' })).toBeDisabled();
  });

  test('creates a custom problem, it appears, then deletes it', async () => {
    test.setTimeout(30_000);
    await openProblemForm();
    await page.getByLabel('Problem title').fill('My Custom');
    await page.getByLabel('Problem code').fill('def f(x):\n    return x + 1\n');

    const save = page.getByRole('button', { name: 'Save problem' });
    await expect(save).toBeEnabled();
    await save.click();

    await expect(
      page.getByRole('button', { name: 'Play My Custom', exact: true }),
    ).toBeVisible();
    // Saving closes the form and reveals the section it just filled.
    await expect(page.getByRole('heading', { name: /Your problems/ })).toBeVisible();

    await page.getByRole('button', { name: 'Delete problem My Custom' }).click();
    await expect(
      page.getByRole('button', { name: 'Play My Custom', exact: true }),
    ).toHaveCount(0);
    // With none left, the section itself goes away (no empty shelf).
    await expect(page.getByRole('heading', { name: /Your problems/ })).toHaveCount(0);
  });
});
