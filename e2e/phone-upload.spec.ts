import { test, expect, devices } from '@playwright/test';
import path from 'node:path';
import { deleteBoardsForUser } from './helpers/cleanup';
import { getUserIdByEmail } from './helpers/get-user-id';
import { seedBoard } from './helpers/seed-board';

const SEEDED_EMAIL = 'e2etest@example.com';
const TEST_IMAGE = path.resolve(__dirname, 'fixtures/test-card.png');

test.describe('phone upload', () => {
  let userId: string;
  let boardId: string;

  test.beforeEach(async () => {
    userId = await getUserIdByEmail(SEEDED_EMAIL);
    await deleteBoardsForUser(userId);
    boardId = (await seedBoard({ userId, name: 'Phone Test', isUnlocked: false })).id;
  });

  test.afterEach(async () => {
    await deleteBoardsForUser(userId);
  });

  test('a signed-out phone adds a photo and the desktop shows it', async ({ page, browser }) => {
    await page.goto(`/boards/${boardId}`);
    const linkResponse = page.waitForResponse((res) => res.url().endsWith('/phone-link'));
    await page.getByRole('button', { name: 'From your phone' }).click();
    const { path: linkPath } = await (await linkResponse).json();
    await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();

    const phone = await browser.newContext({
      ...devices['Pixel 7'],
      storageState: { cookies: [], origins: [] },
    });
    const phonePage = await phone.newPage();
    await phonePage.goto(new URL(linkPath, page.url()).toString());
    await expect(phonePage).toHaveURL(/\/add-photos$/);
    await expect(phonePage.getByRole('heading', { name: 'Phone Test' })).toBeVisible();

    await phonePage.locator('input[type="file"]').setInputFiles(TEST_IMAGE);
    await expect(phonePage.getByText('1 photo added. See it on your computer.')).toBeVisible({
      timeout: 15_000,
    });

    await expect(page.getByText('1 photo added')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByText('1/4').first()).toBeVisible();

    // The phone can carry on into the real board, by way of sign-in.
    await phonePage.getByRole('link', { name: 'Open my board' }).click();
    await expect(phonePage).toHaveURL(
      new RegExp(`/sign-in\\?callbackUrl=${encodeURIComponent(`/boards/${boardId}`)}$`)
    );
    await phone.close();
  });
});
