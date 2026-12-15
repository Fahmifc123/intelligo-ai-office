import type { WorkerEnv } from '@intelligo/shared/env';
import type { ContentItemRow } from '@intelligo/shared';
import { z } from 'zod';
import type { Db } from '../../lib/db';
import type { TelegramClient } from '../notify/telegram';
import { MetaPublisher } from '../publish/meta';
import { PostizPublisher } from '../publish/postiz';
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

export function createPublishProvider(env: WorkerEnv): PublishProvider | undefined {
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
  if (from === 'approved' && fresh.scheduled_at && fresh.scheduled_at.getTime() > Date.now()) {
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
    {
      role: 'publisher',
      from: 'scheduled',
      process: (item, ctx) => publishItem(deps, item, ctx, 'scheduled'),
      onGiveUp,
    },
  ];
}
