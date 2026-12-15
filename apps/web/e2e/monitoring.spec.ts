import { expect, test } from '@playwright/test';
import { loginAs } from './helpers/auth';
import { closeDb, db, resetOffice } from './helpers/db';
import { clearN8nCalls, n8nCalls } from './helpers/n8n';

const CRON = { authorization: 'Bearer e2e-cron-secret' };

test.beforeEach(async () => {
  await resetOffice();
  await db().query('update public.settings set watchdog_alerted_at = null');
  await clearN8nCalls();
});
test.afterAll(async () => {
  await closeDb();
});

const telegramTexts = async (): Promise<string[]> =>
  (await n8nCalls())
    .filter((c) => c.workflow === 'telegram:sendMessage')
    .map((c) => String((c.body as { text?: string }).text ?? ''));

test('Watchdog: worker mati memberi satu alert, hidup lagi memberi kabar pulih', async ({
  request,
  baseURL,
}) => {
  const url = `${baseURL}/api/cron/watchdog`;
  expect((await request.get(url)).status()).toBe(401);
  expect((await request.get(url, { headers: { authorization: 'Bearer salah' } })).status()).toBe(
    401,
  );

  // The running worker beats every sweep.
  await expect
    .poll(async () => (await db().query('select 1 from public.worker_heartbeats')).rowCount, {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);

  // Simulate an outage: the heartbeat goes old.
  await db().query("update public.worker_heartbeats set last_seen = now() - interval '1 hour'");
  const down = await (await request.get(url, { headers: CRON })).json();
  expect(down.results[0]).toMatchObject({ alive: false, notified: 'down' });
  const again = await (await request.get(url, { headers: CRON })).json();
  expect(again.results[0].notified).toBeNull();
  expect((await telegramTexts()).filter((t) => t.includes('tidak aktif'))).toHaveLength(1);

  // The worker keeps running, so its next sweep revives the heartbeat.
  await expect
    .poll(async () => (await (await request.get(url, { headers: CRON })).json()).results[0].alive, {
      timeout: 40_000,
    })
    .toBe(true);
  expect((await telegramTexts()).some((t) => t.includes('aktif lagi'))).toBe(true);
});

test('Halaman Karyawan menampilkan worker aktif dan tim konten', async ({ page }) => {
  await loginAs(page, 'owner@intelligo.test');
  await page.goto('/karyawan');
  await expect(page.getByTestId('workers')).toContainText('Aktif', { timeout: 30_000 });
  await expect(page.getByTestId('staff')).toContainText('Copywriter');
  await expect(page.getByTestId('staff')).toContainText('Publisher');
});
