import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

export type ExportKind = 'set' | 'preview';

/** Admin board page button that starts each export (admin-export-button.tsx, admin-preview-boards-button.tsx). */
const BUTTON_NAME: Record<ExportKind, string> = {
  set: 'Export',
  preview: 'Generate Preview Boards',
};

/**
 * The PDFs are rendered in the browser (canvas + jsPDF in lib/generate-boards.ts),
 * so this drives the real admin board page in headless Chromium and saves the
 * download, exactly as clicking the button would. The admin token is added
 * only to requests for the app's own origin; analytics (/ingest) is blocked so
 * automated exports don't show up as page views.
 */
export async function exportBoardPdf(opts: {
  apiUrl: string;
  token: string;
  boardId: string;
  kind: ExportKind;
  boardCount?: number;
  outDir: string;
  timeoutMs?: number;
}): Promise<{ path: string; seconds: number }> {
  const started = Date.now();
  const origin = new URL(opts.apiUrl).origin;
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      acceptDownloads: true,
      viewport: { width: 1440, height: 1000 },
    });
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.continue();
      if (url.pathname.startsWith('/ingest')) return route.abort();
      return route.continue({
        headers: { ...route.request().headers(), authorization: `Bearer ${opts.token}` },
      });
    });

    const page = await context.newPage();
    const res = await page.goto(`${origin}/admin/boards/${opts.boardId}`, {
      waitUntil: 'domcontentloaded',
    });
    if (!res || res.status() >= 400) {
      throw new Error(`admin board page returned ${res?.status()} (bad token or board id?)`);
    }

    if (opts.kind === 'set' && opts.boardCount !== undefined) {
      const input = page.getByRole('spinbutton', { name: 'Number of boards' });
      await input.fill(String(opts.boardCount));
      await input.press('Enter');
    }

    const button = page.getByRole('button', { name: BUTTON_NAME[opts.kind], exact: true });
    await button.waitFor({ state: 'visible', timeout: 60_000 });
    if (await button.isDisabled()) {
      throw new Error(`"${BUTTON_NAME[opts.kind]}" is disabled: no completed cards to export yet`);
    }

    const timeout = opts.timeoutMs ?? 15 * 60_000;
    const failure = page
      .getByText(/Export failed|Preview failed|Could not generate the PDF/)
      .first()
      .waitFor({ timeout })
      .then(async () => {
        throw new Error(
          `export failed in the page: ${await page.locator('[data-sonner-toast]').first().innerText()}`
        );
      });
    const download = page.waitForEvent('download', { timeout });
    await button.click();
    const file = await Promise.race([download, failure]);

    mkdirSync(opts.outDir, { recursive: true });
    const path = join(opts.outDir, file.suggestedFilename());
    await file.saveAs(path);
    failure.catch(() => {});
    return { path, seconds: Math.round((Date.now() - started) / 1000) };
  } finally {
    await browser.close();
  }
}
