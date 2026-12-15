import { createHash } from 'node:crypto';
import type { ContentItemRow } from '@intelligo/shared';
import { z } from 'zod';
import { PublishError } from './types';

/** What the publisher keeps in content_items.post_ids.tebar. */
export const TebarState = z
  .object({
    idempotency_key: z.string().optional(),
    post_id: z.string().optional(),
    status: z.string().optional(),
    permalink: z.string().nullable().optional(),
    retried: z.number().int().optional(),
  })
  .passthrough();
export type TebarState = z.infer<typeof TebarState>;

const PostResponse = z
  .object({
    id: z.string().min(1),
    status: z.string(),
    targets: z
      .array(z.object({ permalink: z.string().nullable().optional() }).passthrough())
      .default([]),
  })
  .passthrough();

export interface TebarConfig {
  apiKey: string;
  apiBase: string;
}

/**
 * Same item, revision, and approved payload always gives the same key, so a crash or retry
 * between the request and saving the answer replays the first post instead of making a second.
 */
export function tebarIdempotencyKey(item: ContentItemRow, round = 0): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([item.id, item.revision_count, item.asset_urls, item.caption, round]))
    .digest('hex')
    .slice(0, 40);
  return `intelligo-${digest}`;
}

export function tebarCaption(item: ContentItemRow): string {
  const hashtags = item.hashtags ?? [];
  const tags = hashtags.length > 0 ? `\n\n${hashtags.join(' ')}` : '';
  return `${item.caption ?? ''}${tags}`.slice(0, 5000);
}

export class TebarClient {
  constructor(private readonly config: TebarConfig) {}

  private async request(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<unknown> {
    const response = await fetch(`${this.config.apiBase.replace(/\/$/, '')}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.config.apiKey}`,
        'content-type': 'application/json',
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    const json = parseJson(text);
    if (!response.ok) {
      const error = z
        .object({
          error: z.union([
            z.string(),
            z.object({ code: z.string().optional(), message: z.string().optional() }),
          ]),
        })
        .safeParse(json);
      const detail = error.success
        ? typeof error.data.error === 'string'
          ? error.data.error
          : (error.data.error.message ?? error.data.error.code ?? '')
        : '';
      throw new PublishError(
        `Tebar membalas HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`,
      );
    }
    return json;
  }

  async createPost(input: {
    item: ContentItemRow;
    accountIds: string[];
    scheduledAt: Date | null;
    idempotencyKey: string;
  }): Promise<z.infer<typeof PostResponse>> {
    const body = {
      content: tebarCaption(input.item),
      media_urls: input.item.asset_urls,
      targets: input.accountIds.map((account_id) => ({ account_id })),
      ...(input.scheduledAt ? { scheduled_at: input.scheduledAt.toISOString() } : {}),
    };
    const parsed = PostResponse.safeParse(
      await this.request('POST', '/posts', body, { 'Idempotency-Key': input.idempotencyKey }),
    );
    if (!parsed.success) throw new PublishError('Balasan Tebar tidak berisi id post.');
    return parsed.data;
  }

  async getPost(id: string): Promise<z.infer<typeof PostResponse>> {
    const parsed = PostResponse.safeParse(
      await this.request('GET', `/posts/${encodeURIComponent(id)}`),
    );
    if (!parsed.success) throw new PublishError('Balasan Tebar tidak valid.');
    return parsed.data;
  }

  async retryPost(id: string): Promise<void> {
    await this.request('POST', `/posts/${encodeURIComponent(id)}/retry`, {});
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
