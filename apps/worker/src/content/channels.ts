import type { ApprovalStage, ContentItemRow } from '@intelligo/shared';
import type { WorkerEnv } from '@intelligo/shared/env';
import {
  APPROVAL_TTL_MS,
  hashApprovalToken,
  newApprovalToken,
  newNonce,
  newWaCode,
} from '@intelligo/shared/approval';
import { isWaGroupId, parseApprovers } from '@intelligo/shared/whatsapp';
import { z } from 'zod';
import type { Db } from '../lib/db';
import type { Logger } from '../lib/log';
import type { ApprovalOutcome } from './approval';
import { openUiApproval } from './approval';
import { sendApprovalEmail, sendReminderEmail, type EmailConfig } from './notify/email';
import { sendTelegramApproval, TelegramClient } from './notify/telegram';
import { FonnteClient, sendWhatsappApproval } from './notify/whatsapp';
import { renderBriefPreview, uploadSheet } from './design/preview';
import type { MediaStore } from '../media/store';
import { loadContent, logContentEvent } from './store';

export interface ChannelDeps {
  db: Db;
  log: Logger;
  env: WorkerEnv;
  /** Content assets bucket; when set, WhatsApp gets slide images as attachments. */
  contentMedia?: MediaStore;
}

/** Link to one preview image for the WhatsApp approval: draft pages from the brief, or the final slides. */
async function approvalPreview(
  deps: ChannelDeps,
  item: ContentItemRow,
  stage: ApprovalStage,
): Promise<string | undefined> {
  if (!deps.contentMedia) return undefined;
  const media = deps.contentMedia;
  try {
    if (stage === 'brief') {
      return await renderBriefPreview(deps.db, media, item);
    }
    if (item.asset_urls.length === 0) return undefined;
    const pages = await Promise.all(item.asset_urls.map((u) => media.read(u)));
    return await uploadSheet(media, item, 'final', pages);
  } catch (error) {
    deps.log.warn(
      { contentId: item.id, err: error instanceof Error ? error.message : String(error) },
      'gambar pratinjau gagal dibuat',
    );
    return undefined;
  }
}

export function telegramClient(env: WorkerEnv): TelegramClient | undefined {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_ALLOWED_CHAT_ID) return undefined;
  return new TelegramClient(
    env.TELEGRAM_BOT_TOKEN,
    env.TELEGRAM_ALLOWED_CHAT_ID,
    env.TELEGRAM_API_BASE,
  );
}

/**
 * WhatsApp via Fonnte. Sends to WA_GROUP_ID when it is set (any member who mentions the bot
 * may decide there), otherwise privately to the first APPROVER_WA number.
 */
export function whatsappClient(env: WorkerEnv): FonnteClient | undefined {
  if (!env.FONNTE_TOKEN) return undefined;
  const group = env.WA_GROUP_ID?.trim();
  if (group) {
    return isWaGroupId(group)
      ? new FonnteClient(env.FONNTE_TOKEN, group, env.FONNTE_API_BASE)
      : undefined;
  }
  const approver = parseApprovers(env.APPROVER_WA)[0];
  return approver ? new FonnteClient(env.FONNTE_TOKEN, approver, env.FONNTE_API_BASE) : undefined;
}

/** Signed links need the link secret and the public site URL. */
function linkConfig(env: WorkerEnv): { secret: string; site: string } | undefined {
  if (!env.APPROVAL_LINK_SECRET || !env.PUBLIC_SITE_URL) return undefined;
  return { secret: env.APPROVAL_LINK_SECRET, site: env.PUBLIC_SITE_URL.replace(/\/+$/, '') };
}

export type OwnerNotifier = (text: string) => Promise<void>;

/**
 * Sends a plain notice (posted, failed, quota, reminders) to every configured owner channel:
 * WhatsApp and/or Telegram. Failures are logged and never thrown.
 */
export function ownerNotifier(env: WorkerEnv, log?: Logger): OwnerNotifier {
  const telegram = telegramClient(env);
  const whatsapp = whatsappClient(env);
  return async (text: string) => {
    const sends: Array<[string, Promise<unknown>]> = [];
    if (whatsapp) sends.push(['whatsapp', whatsapp.sendText(text)]);
    if (telegram) sends.push(['telegram', telegram.sendText(text)]);
    const results = await Promise.allSettled(sends.map(([, promise]) => promise));
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        log?.warn(
          {
            channel: sends[index]?.[0],
            err: result.reason instanceof Error ? result.reason.message : String(result.reason),
          },
          'notifikasi gagal',
        );
      }
    });
  };
}

function emailConfig(env: WorkerEnv): (EmailConfig & { secret: string; site: string }) | undefined {
  if (
    !env.RESEND_API_KEY ||
    !env.APPROVER_EMAIL ||
    !env.APPROVAL_LINK_SECRET ||
    !env.PUBLIC_SITE_URL
  )
    return undefined;
  return {
    apiKey: env.RESEND_API_KEY,
    apiBase: env.RESEND_API_BASE,
    from: env.RESEND_FROM,
    to: env.APPROVER_EMAIL,
    secret: env.APPROVAL_LINK_SECRET,
    site: env.PUBLIC_SITE_URL.replace(/\/+$/, ''),
  };
}

/**
 * Opens a new approval round: the UI desk always, plus WhatsApp, Telegram and email when
 * configured.
 * A channel that fails to send is closed and logged; the UI desk still works.
 */
export async function openApprovalChannels(
  deps: ChannelDeps,
  orgId: string,
  contentId: string,
  stage: ApprovalStage = 'final',
): Promise<string[]> {
  const { db, log, env } = deps;
  await openUiApproval(db, orgId, contentId, stage);
  const opened = ['ui'];
  const item = await loadContent(db, contentId);
  if (!item) return opened;

  const telegram = telegramClient(env);
  if (telegram) {
    const nonce = newNonce();
    const row = await db.query<{ id: string }>(
      `insert into public.approvals (org_id, content_id, channel, channel_ref, stage) values ($1, $2, 'telegram', $3::jsonb, $4) returning id::text`,
      [orgId, contentId, JSON.stringify({ nonce }), stage],
    );
    const approvalId = row.rows[0]?.id ?? '';
    try {
      const sent = await sendTelegramApproval(telegram, item, approvalId, nonce, stage);
      await db.query(`update public.approvals set channel_ref = $2::jsonb where id = $1`, [
        approvalId,
        JSON.stringify({ nonce, ...sent }),
      ]);
      opened.push('telegram');
    } catch (error) {
      await db.query(`update public.approvals set closed_at = now() where id = $1`, [approvalId]);
      log.warn(
        { contentId, err: error instanceof Error ? error.message : String(error) },
        'kirim Telegram gagal',
      );
    }
  }

  const whatsapp = whatsappClient(env);
  const links = linkConfig(env);
  // A group gets a link to the dashboard (login required): a one-time decision link in a
  // group would let any member decide. A private chat gets the signed decision link.
  if (whatsapp && (whatsapp.isGroup ? env.PUBLIC_SITE_URL : links)) {
    const token = whatsapp.isGroup || !links ? null : newApprovalToken();
    const code = newWaCode();
    const row = await db.query<{ id: string }>(
      `insert into public.approvals (org_id, content_id, channel, channel_ref, token_hash, expires_at, stage)
       values ($1, $2, 'whatsapp', $3::jsonb, $4, now() + ($5::int * interval '1 millisecond'), $6)
       returning id::text`,
      [
        orgId,
        contentId,
        JSON.stringify({ code }),
        token && links ? hashApprovalToken(token, links.secret) : null,
        APPROVAL_TTL_MS,
        stage,
      ],
    );
    const site = (env.PUBLIC_SITE_URL ?? '').replace(/\/+$/, '');
    const link = token ? `${site}/approval/${token}` : `${site}/`;
    try {
      await sendWhatsappApproval(
        whatsapp,
        item,
        link,
        code,
        stage,
        await approvalPreview(deps, item, stage),
      );
      opened.push('whatsapp');
    } catch (error) {
      await db.query(`update public.approvals set closed_at = now() where id = $1`, [
        row.rows[0]?.id,
      ]);
      log.warn(
        { contentId, err: error instanceof Error ? error.message : String(error) },
        'kirim WhatsApp gagal',
      );
    }
  }

  const email = emailConfig(env);
  if (email) {
    const token = newApprovalToken();
    const row = await db.query<{ id: string }>(
      `insert into public.approvals (org_id, content_id, channel, token_hash, expires_at, stage)
       values ($1, $2, 'email', $3, now() + ($4::int * interval '1 millisecond'), $5) returning id::text`,
      [orgId, contentId, hashApprovalToken(token, email.secret), APPROVAL_TTL_MS, stage],
    );
    try {
      await sendApprovalEmail(email, item, `${email.site}/approval/${token}`, stage);
      opened.push('email');
    } catch (error) {
      await db.query(`update public.approvals set closed_at = now() where id = $1`, [
        row.rows[0]?.id,
      ]);
      log.warn(
        { contentId, err: error instanceof Error ? error.message : String(error) },
        'kirim email approval gagal',
      );
    }
  }

  await logContentEvent(db, {
    orgId,
    actor: 'gatekeeper',
    agentId: null,
    contentId,
    type: 'notified',
    message: `Notifikasi persetujuan ${stage === 'brief' ? 'ide' : 'final'} dikirim: ${opened.join(', ')}`,
    payload: { channels: opened, stage },
  });
  return opened;
}

const ChannelRef = z.object({ message_id: z.number().optional() }).passthrough();

const OUTCOME_TEXT: Record<Exclude<ApprovalOutcome, 'ignored'>, string> = {
  approved: 'Disetujui',
  revision_requested: 'Dikembalikan untuk revisi',
  rejected: 'Ditolak',
};

/** After a decision: remove the Telegram buttons and tell the chat which channel decided. */
export async function announceDecision(
  deps: ChannelDeps,
  approvalId: string,
  outcome: ApprovalOutcome,
): Promise<void> {
  if (outcome === 'ignored') return;
  const whatsapp = whatsappClient(deps.env);
  if (whatsapp) {
    const decided = await deps.db.query<{ channel: string; title: string }>(
      `select a.channel, c.title from public.approvals a
         join public.content_items c on c.id = a.content_id where a.id = $1`,
      [approvalId],
    );
    const row = decided.rows[0];
    if (row) {
      await whatsapp
        .sendText(`${OUTCOME_TEXT[outcome]} lewat ${row.channel}: ${row.title}`)
        .catch((error: unknown) =>
          deps.log.warn(
            { approvalId, err: error instanceof Error ? error.message : String(error) },
            'update WhatsApp gagal',
          ),
        );
    }
  }
  const telegram = telegramClient(deps.env);
  if (!telegram) return;
  const rows = await deps.db.query<{
    channel: string;
    channel_ref: unknown;
    title: string;
    decided: string | null;
  }>(
    `select a.channel, a.channel_ref, c.title,
            (select d.channel from public.approvals d where d.id = $1) as decided
       from public.approvals a join public.content_items c on c.id = a.content_id
      where a.content_id = (select content_id from public.approvals where id = $1)
        and a.channel = 'telegram'
      order by a.created_at desc limit 1`,
    [approvalId],
  );
  const row = rows.rows[0];
  if (!row) return;
  const ref = ChannelRef.safeParse(row.channel_ref);
  try {
    if (ref.success && ref.data.message_id) {
      await telegram.call('editMessageReplyMarkup', {
        chat_id: telegram.chatId,
        message_id: ref.data.message_id,
        reply_markup: { inline_keyboard: [] },
      });
    }
    await telegram.sendText(`${OUTCOME_TEXT[outcome]} lewat ${row.decided ?? 'ui'}: ${row.title}`);
  } catch (error) {
    deps.log.warn(
      { approvalId, err: error instanceof Error ? error.message : String(error) },
      'update Telegram gagal',
    );
  }
}

/** Items waiting more than 24 hours get one reminder. Nothing is ever auto-approved. */
export async function remindStaleApprovals(deps: ChannelDeps): Promise<number> {
  const { db, env, log } = deps;
  const stale = await db.query<{ content_id: string; title: string }>(
    `select distinct a.content_id::text, c.title
       from public.approvals a join public.content_items c on c.id = a.content_id
      where c.status in ('awaiting_approval', 'awaiting_brief_approval') and a.closed_at is null and a.decided_at is null
        and a.reminded_at is null and a.created_at < now() - ($1::int * interval '1 millisecond')
      limit 20`,
    [APPROVAL_TTL_MS],
  );
  const notify = ownerNotifier(env, log);
  const email = emailConfig(env);
  for (const row of stale.rows) {
    // Mark first so a failing channel does not cause a reminder storm.
    await db.query(
      `update public.approvals set reminded_at = now() where content_id = $1 and closed_at is null`,
      [row.content_id],
    );
    try {
      await notify(`Pengingat: "${row.title}" menunggu approval lebih dari 24 jam.`);
      if (email) await sendReminderEmail(email, row.title, `${email.site}/`);
    } catch (error) {
      log.warn(
        { contentId: row.content_id, err: error instanceof Error ? error.message : String(error) },
        'pengingat approval gagal',
      );
    }
  }
  return stale.rows.length;
}
