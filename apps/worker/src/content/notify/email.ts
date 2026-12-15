import type { ApprovalStage, ContentItemRow } from '@intelligo/shared';
import { briefText } from '../brief-text';

const TIMEOUT_MS = 20_000;

export class EmailError extends Error {}

const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

export interface EmailConfig {
  apiKey: string;
  apiBase: string;
  from: string;
  to: string;
}

async function send(config: EmailConfig, subject: string, html: string): Promise<void> {
  const response = await fetch(`${config.apiBase.replace(/\/+$/, '')}/emails`, {
    method: 'POST',
    headers: { authorization: `Bearer ${config.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: config.from, to: [config.to], subject, html }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new EmailError(`Resend membalas HTTP ${response.status}`);
}

/**
 * Preview email with one-time links. The links open a confirmation page (POST), never act on
 * GET, and expire after 24 hours.
 */
export async function sendApprovalEmail(
  config: EmailConfig,
  item: ContentItemRow,
  link: string,
  stage: ApprovalStage = 'final',
): Promise<void> {
  if (stage === 'brief') {
    await send(
      config,
      `Persetujuan ide: ${item.title}`,
      `<div style="font-family:sans-serif;color:#14213d"><p><strong>Ide menunggu persetujuan:</strong> ${escapeHtml(item.title)}</p>
<p style="white-space:pre-wrap">${escapeHtml(briefText(item))}</p>
<p><a href="${escapeHtml(link)}?d=approve" style="background:#FF5400;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none">Setujui ide</a> &nbsp; <a href="${escapeHtml(link)}?d=reject">Tolak</a></p>
<p style="color:#64748b;font-size:12px">Tautan sekali pakai, berlaku 24 jam. Untuk minta revisi dengan catatan, buka Meja Approval di kantor.</p></div>`,
    );
    return;
  }
  const images = item.asset_urls
    .slice(0, 10)
    .map(
      (url, i) =>
        `<img src="${escapeHtml(url)}" alt="Slide ${i + 1}" width="216" style="border-radius:8px;margin:0 6px 6px 0">`,
    )
    .join('');
  const html = `<div style="font-family:sans-serif;color:#14213d">
<p><strong>Konten menunggu approval:</strong> ${escapeHtml(item.title)}</p>
<div>${images}</div>
<p style="white-space:pre-wrap">${escapeHtml(item.caption ?? '(tanpa caption)')}</p>
<p>${escapeHtml(item.hashtags?.join(' ') ?? '')}</p>
<p><a href="${escapeHtml(link)}?d=approve" style="background:#FF5400;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none">Approve</a>
&nbsp; <a href="${escapeHtml(link)}?d=reject">Tolak</a></p>
<p style="color:#64748b;font-size:12px">Tautan sekali pakai, berlaku 24 jam. Anda akan diminta konfirmasi sebelum keputusan disimpan. Tidak ada yang tayang sebelum disetujui.</p>
</div>`;
  await send(config, `Approval konten: ${item.title}`, html);
}

export async function sendReminderEmail(
  config: EmailConfig,
  title: string,
  link: string,
): Promise<void> {
  await send(
    config,
    `Pengingat approval: ${title}`,
    `<p style="font-family:sans-serif">Konten <strong>${escapeHtml(title)}</strong> sudah menunggu approval lebih dari 24 jam.</p><p style="font-family:sans-serif"><a href="${escapeHtml(link)}">Buka Meja Approval</a></p>`,
  );
}
