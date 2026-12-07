import { expect, test, type Page } from '@playwright/test';
import { loginAs, waitForOffice } from './helpers/auth';
import { closeDb, db, resetOffice } from './helpers/db';

test.beforeEach(async () => {
  await resetOffice();
});

test.afterAll(async () => {
  await closeDb();
});

const status = async (title: string) =>
  (
    await db().query<{ status: string }>(
      'select status::text from public.content_items where title = $1',
      [title],
    )
  ).rows[0]?.status;

async function addIdea(page: Page, title: string): Promise<void> {
  await page.getByRole('tab', { name: /Konten/ }).click();
  await page.getByRole('button', { name: 'Tambah ide' }).click();
  await page.getByLabel('Ide konten').fill(title);
  await page.getByLabel('Kelas terkait (opsional)').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Simpan ide' }).click();
}

test('Fase 10: ide berjalan lewat agen sampai Meja Approval, lalu Fahmi approve', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const title = 'Promo Bootcamp Batch 22 untuk fresh graduate';
  await loginAs(page, 'owner@intelligo.test');
  await waitForOffice(page);
  await addIdea(page, title);

  const card = page.getByTestId('content-card').filter({ hasText: title });
  await expect(card).toHaveAttribute('data-status', 'awaiting_approval', { timeout: 120_000 });
  // Cover, content slides, and the call to action, rendered as real JPEGs.
  await expect.poll(() => card.getByRole('img').count()).toBeGreaterThanOrEqual(4);
  await expect(card).toContainText('Rp 7.500.000');
  // Nothing is approved without Fahmi.
  expect(await status(title)).toBe('awaiting_approval');

  // The events of each stage reached the office in realtime.
  const actors = await db().query<{ actor: string }>(
    `select distinct actor from public.content_events e join public.content_items c on c.id = e.content_id where c.title = $1`,
    [title],
  );
  expect(actors.rows.map((r) => r.actor)).toEqual(
    expect.arrayContaining(['strategist', 'designer', 'copywriter', 'reviewer', 'gatekeeper']),
  );

  await card.getByRole('button', { name: 'Approve' }).click();
  await expect.poll(() => status(title), { timeout: 30_000 }).not.toBe('awaiting_approval');
  expect(['approved', 'scheduled', 'posted']).toContain(await status(title));
  const via = await db().query<{ approved_via: string }>(
    'select approved_via from public.content_items where title = $1',
    [title],
  );
  expect(via.rows[0]?.approved_via).toBe('ui');
});

test('Pause semua agen menahan ide baru sampai dilanjutkan', async ({ page }) => {
  test.setTimeout(120_000);
  const title = 'Tips belajar SQL untuk pemula';
  await loginAs(page, 'owner@intelligo.test');
  await waitForOffice(page);
  await page.getByRole('button', { name: 'Pause semua agen' }).click();
  await expect(page.getByRole('button', { name: 'Lanjutkan agen' })).toBeVisible();
  await addIdea(page, title);
  await expect(page.getByTestId('content-tab')).toContainText('sedang di-pause');
  await page.waitForTimeout(8_000);
  expect(await status(title)).toBe('idea');

  await page.getByRole('button', { name: 'Lanjutkan agen' }).click();
  await expect.poll(() => status(title), { timeout: 60_000 }).not.toBe('idea');
});
