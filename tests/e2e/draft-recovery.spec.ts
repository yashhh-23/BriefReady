/* eslint-disable @typescript-eslint/no-explicit-any -- stored records are untyped JSON that these tests mutate on purpose */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const DB = 'briefready-drafts';
const MARKER = 'UNIQUE_DRAFT_MARKER_55120';
const REQUEST = `Build a website with dark mode and a map. Budget is INR 150000. Launch by 15 February 2027. Ref ${MARKER}.`;

/** Reads the stored record without ever creating the database. */
async function readStored(page: Page): Promise<{ exists: boolean; record: any }> {
  return page.evaluate(
    (name) =>
      new Promise((resolve, reject) => {
        indexedDB.databases().then((dbs) => {
          if (!dbs.some((d) => d.name === name)) {
            resolve({ exists: false, record: null });
            return;
          }
          const open = indexedDB.open(name);
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const get = db.transaction('drafts').objectStore('drafts').get('active');
            get.onsuccess = () => {
              db.close();
              resolve({ exists: true, record: get.result ?? null });
            };
          };
        });
      }),
    DB,
  );
}

async function writeStored(page: Page, record: unknown): Promise<void> {
  await page.evaluate(
    ([name, value]) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(name as string, 1);
        open.onupgradeneeded = () => {
          if (!open.result.objectStoreNames.contains('drafts')) open.result.createObjectStore('drafts');
        };
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('drafts', 'readwrite');
          tx.objectStore('drafts').put(value, 'active');
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
    [DB, record],
  );
}

async function optInAndAnalyze(page: Page, source = REQUEST) {
  await page.goto('/');
  await page.getByTestId('draft-save-toggle').check();
  await page.getByTestId('source-input').fill(source);
  await page.getByTestId('analyze-button').click();
  await expect(page.getByTestId('draft-save-status')).toHaveText('Saved on this device');
}

async function openOutputEditor(page: Page) {
  await page.getByTestId('view-output-btn').click();
  await page.getByTestId('output-mode-questions').click();
  await page.getByTestId('edit-reorder-toggle').click();
}

test.describe('Opt-in device draft recovery', () => {
  test('opting out saves nothing and creates no database', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('source-input').fill(REQUEST);
    await page.getByTestId('analyze-button').click();
    await page.getByTestId('accept-all-confirmed').click();
    await page.waitForTimeout(1500);
    expect((await readStored(page)).exists).toBe(false);
    await expect(page.getByTestId('draft-save-help')).toContainText('24 hours');
    await expect(page.getByTestId('draft-save-help')).toContainText('shared');
    await page.reload();
    await expect(page.getByTestId('recovery-offer')).toHaveCount(0);
  });

  test('opting in saves only after the debounce and shows Saved only after the write completes', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('draft-save-toggle').check();
    await page.getByTestId('source-input').fill(REQUEST);
    await expect(page.getByTestId('draft-save-status')).toHaveText('Saving...');
    expect((await readStored(page)).record).toBeNull();
    await expect(page.getByTestId('draft-save-status')).toHaveText('Saved on this device');
    const { record } = await readStored(page);
    expect(record.draft.draftSource).toContain(MARKER);
    expect(record.generation).toBe(1);
    expect(record.expiresAt - record.savedAt).toBe(24 * 60 * 60 * 1000);
  });

  test('refresh offers restore without showing message text, then returns a local review', async ({ page }) => {
    let apiCalls = 0;
    await page.route('**/api/analyze', async (route) => {
      apiCalls++;
      await route.abort();
    });
    await optInAndAnalyze(page);
    await page.getByTestId('accept-all-confirmed').click();
    await expect.poll(async () => JSON.stringify((await readStored(page)).record)).toContain('"review":"accepted"');
    await expect(page.getByTestId('draft-save-status')).toHaveText('Saved on this device');

    await page.reload();
    const offer = page.getByTestId('recovery-offer');
    await expect(offer).toBeVisible();
    await expect(page.getByTestId('recovery-region')).not.toContainText(MARKER);
    await expect(page.getByTestId('recovery-region')).not.toContainText('dark mode');
    await expect(page.getByTestId('source-input')).toHaveValue('');

    await page.getByTestId('recovery-restore').click();
    await expect(page.getByTestId('verbatim-source')).toContainText(MARKER);
    await expect(page.getByText('Local review')).toBeVisible();
    await expect(page.getByTestId('consent-modal')).toHaveCount(0);
    await expect(page.getByTestId('draft-save-status')).toHaveText('Saved on this device');
    expect(apiCalls).toBe(0);

    await page.getByTestId('view-output-btn').click();
    await page.getByTestId('output-mode-checklist').click();
    await expect(page.getByTestId('output-preview')).toContainText('- [ ] map');
  });

  test('a closed tab can be recovered from a new tab', async ({ page, context }) => {
    await optInAndAnalyze(page);
    await page.close();
    const next = await context.newPage();
    await next.goto('/');
    await expect(next.getByTestId('recovery-offer')).toBeVisible();
    await next.getByTestId('recovery-restore').click();
    await expect(next.getByTestId('verbatim-source')).toContainText(MARKER);
  });

  test('hidden and edited questions survive a refresh', async ({ page }) => {
    await optInAndAnalyze(page, 'Build a website. No map. Include a map.');
    await openOutputEditor(page);
    await page.getByTestId('question-list').locator('input').first().fill('Is the map in or out?');
    await page.getByTestId('question-list').locator('input').first().blur();
    await page.getByTestId('question-hide-1').click();
    await expect(page.getByTestId('draft-save-status')).toHaveText('Saved on this device');
    await expect.poll(async () => JSON.stringify((await readStored(page)).record)).toContain('questionHidden');

    await page.reload();
    await page.getByTestId('recovery-restore').click();
    await openOutputEditor(page);
    await expect(page.getByTestId('question-list').locator('input').first()).toHaveValue('Is the map in or out?');
    await expect(page.getByTestId('hidden-questions-box')).toBeVisible();
  });

  test('private notes are never stored', async ({ page }) => {
    await optInAndAnalyze(page);
    await page.getByTestId('accept-all-confirmed').click();
    const card = page.locator('[data-testid^="decision-card-"]').first();
    await card.click();
    await page.locator('[data-testid^="more-menu-"]').first().click();
    await page.getByRole('menuitem', { name: 'Add private note' }).click();
    const note = 'PRIVATE_NOTE_MARKER_77';
    await page.locator('textarea, input[type="text"]').last().fill(note);
    await page.waitForTimeout(1200);
    await expect(page.getByTestId('draft-save-status')).toHaveText('Saved on this device');
    const { record } = await readStored(page);
    expect(JSON.stringify(record)).not.toContain(note);
    expect(JSON.stringify(record)).not.toContain('"note"');
  });

  test('turning saving off during the debounce cancels the write and leaves nothing', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('draft-save-toggle').check();
    await page.getByTestId('source-input').fill(REQUEST);
    await page.getByTestId('draft-save-toggle').uncheck();
    await page.waitForTimeout(1500);
    expect((await readStored(page)).record).toBeNull();
    await page.reload();
    await expect(page.getByTestId('recovery-offer')).toHaveCount(0);
  });

  test('New request during the debounce deletes the saved draft and cancels the pending write', async ({ page }) => {
    await optInAndAnalyze(page);
    await page.getByTestId('nav-request').click();
    await page.getByTestId('source-input').fill(REQUEST + ' One more thing.');
    await page.getByTestId('nav-review').click();
    await page.getByTestId('clear-button').click();
    await page.getByTestId('confirm-clear-yes').click();
    await page.waitForTimeout(1500);
    expect((await readStored(page)).record).toBeNull();
    await page.reload();
    await expect(page.getByTestId('recovery-offer')).toHaveCount(0);
  });

  test('delete then refresh shows nothing', async ({ page }) => {
    await optInAndAnalyze(page);
    await page.reload();
    await page.getByTestId('recovery-delete').click();
    await expect(page.getByTestId('recovery-offer')).toHaveCount(0);
    expect((await readStored(page)).record).toBeNull();
    await page.reload();
    await expect(page.getByTestId('recovery-offer')).toHaveCount(0);
    await expect(page.getByTestId('draft-save-toggle')).not.toBeChecked();
  });

  test('turning saving off deletes the saved draft', async ({ page }) => {
    await optInAndAnalyze(page);
    await page.getByTestId('draft-save-toggle').uncheck();
    await expect.poll(async () => (await readStored(page)).record).toBeNull();
    await page.reload();
    await expect(page.getByTestId('recovery-offer')).toHaveCount(0);
  });

  test('unavailable storage keeps the review in memory and offers retry', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __idbBroken: boolean };
      w.__idbBroken = true;
      const original = indexedDB.open.bind(indexedDB);
      indexedDB.open = ((...args: Parameters<typeof original>) => {
        if (w.__idbBroken) throw new DOMException('blocked', 'SecurityError');
        return original(...args);
      }) as typeof indexedDB.open;
    });
    await page.goto('/');
    await page.getByTestId('draft-save-toggle').check();
    await page.getByTestId('source-input').fill(REQUEST);
    await page.getByTestId('analyze-button').click();
    await expect(page.getByTestId('recovery-error')).toBeVisible();
    await expect(page.getByTestId('verbatim-source')).toContainText(MARKER);
    await expect(page.getByTestId('draft-save-status')).not.toHaveText('Saved on this device');

    await page.evaluate(() => ((window as unknown as { __idbBroken: boolean }).__idbBroken = false));
    await page.getByTestId('recovery-retry').click();
    await expect(page.getByTestId('draft-save-status')).toHaveText('Saved on this device');
    expect((await readStored(page)).record.draft.draftSource).toContain(MARKER);
  });

  test('two tabs: a tab that never saw the newer draft is asked before replacing it', async ({ context, page }) => {
    await optInAndAnalyze(page, 'Build a website with a blog.');
    const other = await context.newPage();
    await other.goto('/');
    await expect(other.getByTestId('recovery-offer')).toBeVisible();
    await other.getByTestId('draft-save-toggle').check();
    await other.getByTestId('source-input').fill('A different request from the second tab.');
    await expect(other.getByTestId('recovery-conflict')).toBeVisible();
    expect((await readStored(other)).record.draft.draftSource).toBe('Build a website with a blog.');

    await other.getByTestId('recovery-replace').click();
    await expect(other.getByTestId('draft-save-status')).toHaveText('Saved on this device');
    expect((await readStored(other)).record.draft.draftSource).toBe('A different request from the second tab.');
    expect((await readStored(other)).record.generation).toBe(2);

    // The first tab is now behind.
    await page.getByTestId('nav-request').click();
    await page.getByTestId('source-input').fill('First tab edit.');
    await expect(page.getByTestId('recovery-conflict')).toBeVisible();
    await page.getByTestId('recovery-pause').click();
    await expect(page.getByTestId('draft-save-status')).toContainText('paused');
    expect((await readStored(page)).record.draft.draftSource).toBe('A different request from the second tab.');
  });

  test('a record deleted in another tab is not silently recreated', async ({ context, page }) => {
    await optInAndAnalyze(page);
    const other = await context.newPage();
    await other.goto('/');
    await other.getByTestId('recovery-delete').click();
    await expect.poll(async () => (await readStored(other)).record).toBeNull();
    await page.getByTestId('nav-request').click();
    await page.getByTestId('source-input').fill('Edited after the other tab deleted the draft.');
    await expect(page.getByTestId('recovery-conflict')).toBeVisible();
    expect((await readStored(page)).record).toBeNull();
  });

  async function savedRecord(page: Page, context: BrowserContext) {
    await optInAndAnalyze(page);
    const { record } = await readStored(page);
    expect(context).toBeTruthy();
    return record;
  }

  test('malformed records are rejected, purged and never restored', async ({ page, context }) => {
    const record = await savedRecord(page, context);
    const bad = structuredClone(record);
    bad.draft.analysis.orderedIds[0] = 'does-not-exist';
    for (const value of [{ junk: true }, 'not an object', bad, { ...record, schemaVersion: 99 }]) {
      await writeStored(page, value);
      await page.reload();
      await expect(page.getByTestId('recovery-purged')).toContainText('could not be read');
      await expect(page.getByTestId('recovery-offer')).toHaveCount(0);
      expect((await readStored(page)).record).toBeNull();
    }
  });

  test('expired records are purged on open', async ({ page, context }) => {
    const record = await savedRecord(page, context);
    const day = 24 * 60 * 60 * 1000;
    await writeStored(page, { ...record, savedAt: record.savedAt - day - 60_000, expiresAt: record.expiresAt - day - 60_000 });
    await page.reload();
    await expect(page.getByTestId('recovery-purged')).toContainText('expired');
    await expect(page.getByTestId('recovery-offer')).toHaveCount(0);
    expect((await readStored(page)).record).toBeNull();
  });

  test('a changed profile version offers the message as an unreviewed draft', async ({ page, context }) => {
    const record = await savedRecord(page, context);
    const changed = structuredClone(record);
    changed.draft.analysis.analyzedProfileVersion = '0.0.0-old';
    await writeStored(page, changed);
    await page.reload();
    await expect(page.getByTestId('recovery-offer')).toContainText('only the message can come back');
    await page.getByTestId('recovery-restore').click();
    await expect(page.getByTestId('source-input')).toHaveValue(REQUEST);
    await expect(page.getByTestId('analyze-button')).toBeVisible();
    await expect(page.getByTestId('verbatim-source')).toHaveCount(0);
  });

  test('restoring during a pending AI run aborts it and makes zero AI calls', async ({ page }) => {
    let apiCalls = 0;
    const held: Array<() => Promise<void>> = [];
    await page.route('**/api/analyze', async (route) => {
      apiCalls++;
      const body = route.request().postDataJSON() as { requestId: string };
      held.push(() =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            requestId: body.requestId,
            schemaVersion: '1.0',
            status: 'unavailable',
            provider: null,
            candidates: [],
            gaps: [],
            diagnostics: [],
            partialCoverage: false,
          }),
        }),
      );
    });
    await optInAndAnalyze(page);
    await page.reload();
    await expect(page.getByTestId('recovery-offer')).toBeVisible();
    expect(apiCalls).toBe(0);

    // Start an AI run for a different, unsaved message and leave it pending.
    await page.getByTestId('source-input').fill('Build a landing page for a bakery.');
    await page.getByTestId('mode-assisted').click();
    await page.getByTestId('analyze-button').click();
    await page.getByTestId('consent-send-button').click();
    await expect.poll(() => apiCalls).toBe(1);

    await page.getByTestId('recovery-restore').click();
    await expect(page.getByTestId('verbatim-source')).toContainText(MARKER);
    await expect(page.getByText('Local review')).toBeVisible();
    await expect(page.getByTestId('consent-modal')).toHaveCount(0);

    // The late reply for the aborted run must not attach to the restored review.
    for (const release of held) await release().catch(() => undefined);
    await page.waitForTimeout(300);
    expect(apiCalls).toBe(1);
    await expect(page.getByTestId('ai-fallback-banner')).toHaveCount(0);
    await expect(page.getByTestId('verbatim-source')).toContainText(MARKER);
  });
});
