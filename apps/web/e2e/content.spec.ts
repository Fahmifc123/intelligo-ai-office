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

test('Dua gerbang: ide disetujui Fahmi, produksi berjalan, lalu persetujuan final dengan jadwal', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const title = 'Promo Bootcamp Batch 22 untuk fresh graduate';
  await loginAs(page, 'owner@intelligo.test');
  await waitForOffice(page);
  await addIdea(page, title);

  // Gate 1: the strategist's brief waits; nothing is produced before Fahmi approves the idea.
  const card = page.getByTestId('content-card').filter({ hasText: title });
  await expect(card).toHaveAttribute('data-status', 'awaiting_brief_approval', { timeout: 60_000 });
  await expect(card.getByTestId('brief')).toContainText('Hook:');
  await page.waitForTimeout(3_000);
  expect(await status(title)).toBe('awaiting_brief_approval');
  await card.getByRole('button', { name: 'Setujui ide', exact: true }).click();

  // Gate 2: production finished, the final content waits for Fahmi.
  await expect(card).toHaveAttribute('data-status', 'awaiting_approval', { timeout: 120_000 });
  await expect.poll(() => card.getByRole('img').count()).toBeGreaterThanOrEqual(4);
  await expect(card).toContainText('Rp 7.500.000');
  expect(await status(title)).toBe('awaiting_approval');

  const actors = await db().query<{ actor: string }>(
    `select distinct actor from public.content_events e join public.content_items c on c.id = e.content_id where c.title = $1`,
    [title],
  );
  expect(actors.rows.map((r) => r.actor)).toEqual(
    expect.arrayContaining(['strategist', 'designer', 'copywriter', 'reviewer', 'gatekeeper']),
  );

  // Live publishing (mock Tebar): the approved post is handed to Tebar with its schedule.
  await db().query('update public.settings set dry_run = false');
  await card.getByLabel('Jadwal tayang (WIB, opsional)').fill('2030-01-06T19:00');
  await card.getByRole('button', { name: 'Setujui', exact: true }).click();
  await expect.poll(() => status(title), { timeout: 30_000 }).toBe('scheduled');
  const row = await db().query<{
    approved_via: string;
    approved_by: string;
    scheduled_at: Date;
    human_notes: { stage: string; decision: string }[];
    post_ids: { tebar?: { post_id?: string } };
  }>(
    'select approved_via, approved_by, scheduled_at, human_notes, post_ids from public.content_items where title = $1',
    [title],
  );
  expect(row.rows[0]?.post_ids.tebar?.post_id).toMatch(/^tp\d+$/);
  expect(row.rows[0]?.approved_via).toBe('ui');
  expect(row.rows[0]?.approved_by).toBe('owner');
  expect(row.rows[0]?.scheduled_at.toISOString()).toBe('2030-01-06T12:00:00.000Z');
  expect(row.rows[0]?.human_notes.map((n) => `${n.stage}:${n.decision}`)).toEqual([
    'brief:approve',
    'final:approve',
  ]);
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
