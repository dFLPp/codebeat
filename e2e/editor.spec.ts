import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/**
 * Chart editor flow over a BUNDLED track: the library lists the shipped
 * tracks, the editor adds a note (marker → note), Save persists an override
 * that survives a reload, and Reset restores the default chart. Audio is only
 * DECODED here (fine headless); nothing depends on the playback clock.
 */

const TRACK_TITLE = 'EDM Detection Mode';
const DECODE_TIMEOUT_MS = 30_000;

async function openLibrary(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(page.locator('.lib-title')).toHaveText('Library');
}

async function openEditorOnHard(page: Page): Promise<void> {
  await page.getByRole('button', { name: `Edit chart ${TRACK_TITLE}` }).click();
  await expect(page.locator('.inspect-timeline')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play (Space)' })).toBeEnabled({
    timeout: DECODE_TIMEOUT_MS,
  });
  await page.getByRole('button', { name: /^hard/ }).click();
  await expect(page.locator('.inspect-notecount')).toContainText(/\d+ notes/);
}

async function noteCount(page: Page): Promise<number> {
  const text = await page.locator('.inspect-notecount').innerText();
  return parseInt(text, 10);
}

test.describe.serial('chart editor', () => {
  let context: BrowserContext;
  let page: Page;
  let defaultNotes = 0;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext();
    page = await context.newPage();
  });

  test.afterAll(async () => {
    await context.close();
  });

  test('library lists every bundled track with Play and Edit chart', async () => {
    await openLibrary(page);
    await expect(
      page.getByRole('heading', { name: /Bundled library \(\d+\)/ }),
    ).toBeVisible();
    const cards = page.locator('.lib-bundled-card');
    expect(await cards.count()).toBeGreaterThanOrEqual(30);
    await expect(page.getByRole('button', { name: `Play ${TRACK_TITLE}` })).toBeVisible();
    await expect(
      page.getByRole('button', { name: `Edit chart ${TRACK_TITLE}` }),
    ).toBeVisible();
    // No uploads in this fresh profile: upload cards and bundled cards are
    // separate populations.
    await expect(page.locator('.lib-track-card')).toHaveCount(0);
  });

  test('marker becomes a note, Save stores the override, badge appears', async () => {
    test.setTimeout(90_000);
    await openEditorOnHard(page);
    defaultNotes = await noteCount(page);
    expect(defaultNotes).toBeGreaterThan(0);

    // Seek to 2.000s and drop a marker exactly there (calibration offset 0).
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('m');
    await expect(page.locator('.inspect-marker-jump')).toHaveCount(1);

    // Snap OFF so the note lands at raw 2.000s — a spot between the flagship's
    // 128 BPM gridlines, guaranteed not to collide with an existing note.
    await page.getByLabel('snap to grid').uncheck();
    await page.getByRole('button', { name: /Marks → notes \(1\)/ }).click();
    await expect(page.locator('.inspect-status')).toContainText('Added 1 note');
    expect(await noteCount(page)).toBe(defaultNotes + 1);

    // Unsaved dot on the tier tab, then Save persists and flips to edited.
    await expect(page.locator('.inspect-tier-dirty')).toBeVisible();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('.inspect-status')).toContainText('Saved');
    await expect(page.locator('.inspect-tier-edited')).toHaveText(/edited/);

    // Back to the library: the card now wears the edited badge.
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.locator('.lib-badge-edited')).toHaveText('edited: hard');
  });

  test('the override survives a full page reload', async () => {
    await openLibrary(page);
    await expect(page.locator('.lib-badge-edited')).toHaveText('edited: hard');

    // And the editor reopens ON the override, not the default.
    await openEditorOnHard(page);
    expect(await noteCount(page)).toBe(defaultNotes + 1);
    await expect(page.locator('.inspect-tier-edited')).toHaveText(/edited/);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
  });

  test('undo steps back an edit before it is saved', async () => {
    await openEditorOnHard(page);
    const withOverride = await noteCount(page);

    // Delete one note via marker→lane? Simpler: add another marker note, undo it.
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('m');
    await page.getByLabel('snap to grid').uncheck();
    await page.getByRole('button', { name: /Marks → notes \(1\)/ }).click();
    expect(await noteCount(page)).toBe(withOverride + 1);

    await page.getByRole('button', { name: 'Undo (Ctrl+Z)' }).click();
    expect(await noteCount(page)).toBe(withOverride);

    // Leaving is clean: the undo restored the saved override exactly, but the
    // editor treats any edit as dirty — discard via the confirm dialog.
    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.locator('.lib-title')).toHaveText('Library');
  });

  test('Reset to default deletes the override and the badge', async () => {
    await openEditorOnHard(page);
    expect(await noteCount(page)).toBe(defaultNotes + 1);

    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Reset to default' }).click();
    await expect(page.locator('.inspect-status')).toContainText('Reset');
    expect(await noteCount(page)).toBe(defaultNotes);
    await expect(page.locator('.inspect-tier-edited')).toHaveCount(0);

    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.locator('.lib-badge-edited')).toHaveCount(0);
  });

  test('lead-voice candidates are found in the worker and chart on one click', async () => {
    // The editor's answer to the thing the generator could not learn: the
    // machine finds every attack of the melody (analysis worker, off the UI
    // thread), the player decides which ones are notes. This exercises the whole
    // path — a second decode at 22050, the worker's `candidates` request, and a
    // bulk accept thinned to the tier's hand-travel floor.
    test.setTimeout(120_000);
    await openLibrary(page);
    await openEditorOnHard(page);
    const before = await noteCount(page);

    const accept = page.getByRole('button', { name: 'Chart candidates in view' });
    await expect(accept).toBeEnabled({ timeout: DECODE_TIMEOUT_MS });

    // Seek somewhere with music under it, then take what the analyzer heard.
    for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowRight');
    await accept.click();

    await expect(page.locator('.inspect-status')).toContainText(/Added \d+ notes? from candidates/);
    expect(await noteCount(page)).toBeGreaterThan(before);

    // Hiding them is purely a view concern — the chart it produced stays.
    const afterAccept = await noteCount(page);
    await page.getByLabel('show candidates').uncheck();
    expect(await noteCount(page)).toBe(afterAccept);

    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.locator('.lib-title')).toHaveText('Library');
  });
});
