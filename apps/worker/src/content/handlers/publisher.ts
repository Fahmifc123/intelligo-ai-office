import type { WorkerEnv } from '@intelligo/shared/env';
import type { ContentItemRow } from '@intelligo/shared';
import { z } from 'zod';
import type { Db } from '../../lib/db';
import type { TelegramClient } from '../notify/telegram';
import { MetaPublisher } from '../publish/meta';
import { PostizPublisher } from '../publish/postiz';
import { TebarClient, TebarState, tebarIdempotencyKey } from '../publish/tebar';
import { PublishError, type InstagramPostState, type PublishProvider } from '../publish/types';
import type { StageContext, StageHandler, StageResult } from '../runner';
import { loadContent, logContentEvent, patchContent } from '../store';

const PostState = z
  .object({
    creation_id: z.string().optional(),
    media_id: z.string().optional(),
    permalink: z.string().optional(),
    provider: z.string().optional(),
    dry_run: z.boolean().optional(),
  })
  .passthrough();

export function createTebarClient(env: WorkerEnv): TebarClient | undefined {
  if (env.PUBLISH_PROVIDER !== 'tebar' || !env.TEBAR_API_KEY) return undefined;
  return new TebarClient({ apiKey: env.TEBAR_API_KEY, apiBase: env.TEBAR_API_BASE });
}

export function createPublishProvider(env: WorkerEnv): PublishProvider | undefined {
  if (env.PUBLISH_PROVIDER === 'tebar') return undefined;
  if (env.PUBLISH_PROVIDER === 'postiz') {
    if (!env.POSTIZ_API_URL || !env.POSTIZ_API_KEY || !env.POSTIZ_INTEGRATION_ID) return undefined;
    return new PostizPublisher({
      apiUrl: env.POSTIZ_API_URL,
      apiKey: env.POSTIZ_API_KEY,
      integrationId: env.POSTIZ_INTEGRATION_ID,
    });
  }
  if (!env.META_IG_USER_ID || !env.META_ACCESS_TOKEN) return undefined;
  return new MetaPublisher({
    igUserId: env.META_IG_USER_ID,
    accessToken: env.META_ACCESS_TOKEN,
    graphBase: env.META_GRAPH_BASE,
  });
}

export interface PublisherDeps {
  db: Db;
  env: WorkerEnv;
  provider: PublishProvider | undefined;
  tebar?: TebarClient | undefined;
  telegram: TelegramClient | undefined;
}

/** Effective dry-run, as for external actions: env DRY_RUN forces it; settings can switch it on. */
async function isDryRun(db: Db, env: WorkerEnv, orgId: string): Promise<boolean> {
  if (env.DRY_RUN) return true;
  const result = await db.query<{ dry_run: boolean }>(
    'select dry_run from public.settings where org_id = $1',
    [orgId],
  );
  return result.rows[0]?.dry_run ?? true;
}

/**
 * Publishes only items that are `approved` (or `scheduled` and due) with approved_at set,
 * re-checked right before the API call. Idempotent through post_ids.instagram.
 */
async function publishItem(
  deps: PublisherDeps,
  item: ContentItemRow,
  ctx: StageContext,
  from: 'approved' | 'scheduled',
): Promise<StageResult> {
  // Re-read: the decision must still stand at the moment we post.
  const fresh = await loadContent(deps.db, item.id);
  // Hard rule: no post without a recorded human approval (who and when).
  if (!fresh || fresh.status !== from || !fresh.approved_at || !fresh.approved_by) {
    throw new PublishError('Konten belum disetujui Fahmi; tidak diposting.');
  }
  // Tebar keeps its own schedule: the post is handed over right after approval.
  if (
    deps.env.PUBLISH_PROVIDER !== 'tebar' &&
    from === 'approved' &&
    fresh.scheduled_at &&
    fresh.scheduled_at.getTime() > Date.now()
  ) {
    return { to: 'scheduled', summary: `Dijadwalkan tayang ${fresh.scheduled_at.toISOString()}` };
  }
  const postIds = fresh.post_ids ?? {};
  const previous: InstagramPostState = PostState.safeParse(postIds.instagram).data ?? {};
  if (previous.media_id) {
    return { to: 'posted', summary: 'Sudah tayang sebelumnya (tidak diposting ulang)' };
  }

  if (await isDryRun(deps.db, deps.env, ctx.orgId)) {
    await logContentEvent(deps.db, {
      orgId: ctx.orgId,
      actor: 'publisher',
      agentId: ctx.agentId,
      contentId: item.id,
      type: 'would_post',
      message: `DRY_RUN: akan memposting ${fresh.asset_urls.length} gambar ke Instagram`,
      payload: { slides: fresh.asset_urls.length, provider: deps.env.PUBLISH_PROVIDER },
    });
    return {
      to: 'posted',
      patch: {
        post_ids: { ...postIds, instagram: { dry_run: true, provider: deps.env.PUBLISH_PROVIDER } },
      },
      summary: 'Mode dry-run: tidak diposting',
    };
  }
  if (deps.env.PUBLISH_PROVIDER === 'tebar') return scheduleOnTebar(deps, fresh, ctx);
  if (!deps.provider) {
    throw new PublishError(
      deps.env.PUBLISH_PROVIDER === 'postiz'
        ? 'POSTIZ_API_URL, POSTIZ_API_KEY, dan POSTIZ_INTEGRATION_ID belum diisi.'
        : 'META_IG_USER_ID dan META_ACCESS_TOKEN belum diisi.',
    );
  }
  await ctx.progress(`Memposting ke Instagram (${deps.provider.name})`);
  const state = await deps.provider.publish(fresh, previous, async (progress) => {
    await patchContent(deps.db, item.id, { post_ids: { ...postIds, instagram: progress } });
  });
  await logContentEvent(deps.db, {
    orgId: ctx.orgId,
    actor: 'publisher',
    agentId: ctx.agentId,
    contentId: item.id,
    type: 'posted',
    message: state.permalink ?? 'Tayang di Instagram',
    payload: { ...state },
  });
  if (deps.telegram) {
    await deps.telegram
      .sendText(`Tayang: ${fresh.title}${state.permalink ? `\n${state.permalink}` : ''}`)
      .catch(() => undefined);
  }
  return {
    to: 'posted',
    patch: { post_ids: { ...postIds, instagram: state } },
    summary: 'Tayang di Instagram',
  };
}

/**
 * Hands an approved item to Tebar (with its schedule). The item becomes `scheduled`; the Tebar
 * webhook (/api/tebar/webhook) moves it to `posted` or `failed`. The idempotency key is saved
 * before the request, so a crash or retry can never create a second post.
 */
async function scheduleOnTebar(
  deps: PublisherDeps,
  item: ContentItemRow,
  ctx: StageContext,
): Promise<StageResult> {
  if (!deps.tebar) throw new PublishError('TEBAR_API_KEY belum diisi di worker.');
  const accountIds =
    item.tebar_accounts.length > 0 ? item.tebar_accounts : deps.env.TEBAR_ACCOUNT_IDS;
  if (accountIds.length === 0) {
    throw new PublishError('Akun Tebar tujuan belum diisi (TEBAR_ACCOUNT_IDS atau akun di item).');
  }
  if (item.asset_urls.length === 0) throw new PublishError('Konten belum punya gambar.');
  const postIds = item.post_ids ?? {};
  const previous: TebarState = TebarState.safeParse(postIds.tebar).data ?? {};
  const save = (state: TebarState) =>
    patchContent(deps.db, item.id, { post_ids: { ...postIds, tebar: state } });

  // Retry from the dashboard after a failure: ask Tebar to retry the same post.
  if (previous.post_id && previous.status === 'failed') {
    await ctx.progress('Meminta Tebar mencoba ulang');
    await deps.tebar.retryPost(previous.post_id);
    const state = { ...previous, status: 'scheduled', retried: (previous.retried ?? 0) + 1 };
    return {
      to: 'scheduled',
      patch: { post_ids: { ...postIds, tebar: state } },
      summary: 'Dicoba ulang di Tebar',
    };
  }
  if (previous.post_id) {
    return { to: 'scheduled', summary: 'Sudah ada di Tebar (tidak dikirim ulang)' };
  }
  const key = previous.idempotency_key ?? tebarIdempotencyKey(item);
  await save({ ...previous, idempotency_key: key });
  await ctx.progress(`Mengirim ke Tebar (${accountIds.length} akun)`);
  const post = await deps.tebar.createPost({
    item,
    accountIds,
    scheduledAt:
      item.scheduled_at && item.scheduled_at.getTime() > Date.now() ? item.scheduled_at : null,
    idempotencyKey: key,
  });
  const state: TebarState = { idempotency_key: key, post_id: post.id, status: post.status };
  await logContentEvent(deps.db, {
    orgId: ctx.orgId,
    actor: 'publisher',
    agentId: ctx.agentId,
    contentId: item.id,
    type: 'handoff',
    message: item.scheduled_at
      ? `Dijadwalkan di Tebar untuk ${item.scheduled_at.toISOString()}`
      : 'Dikirim ke Tebar untuk tayang sekarang',
    payload: { post_id: post.id, status: post.status, accounts: accountIds.length },
  });
  return {
    to: 'scheduled',
    patch: { post_ids: { ...postIds, tebar: state } },
    summary: 'Dijadwalkan di Tebar',
  };
}

export function publisherHandlers(deps: PublisherDeps): StageHandler[] {
  const onGiveUp = async (item: ContentItemRow, message: string): Promise<void> => {
    await deps.telegram
      ?.sendText(`Gagal posting: ${item.title}\n${message}`)
      .catch(() => undefined);
  };
  return [
    {
      role: 'publisher',
      from: 'approved',
      process: (item, ctx) => publishItem(deps, item, ctx, 'approved'),
      onGiveUp,
    },
    // With Tebar the schedule lives at Tebar and its webhook finishes the item.
    ...(deps.env.PUBLISH_PROVIDER === 'tebar'
      ? []
      : [
          {
            role: 'publisher' as const,
            from: 'scheduled' as const,
            process: (item: ContentItemRow, ctx: StageContext) =>
              publishItem(deps, item, ctx, 'scheduled'),
            onGiveUp,
          },
        ]),
  ];
}
