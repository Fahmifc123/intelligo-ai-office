import type { ContentItemRow } from '@intelligo/shared';
import { z } from 'zod';
import { PublishError, type InstagramPostState, type PublishProvider } from './types';

const IdResponse = z.object({ id: z.string() });
const StatusResponse = z.object({
  status_code: z.string().optional(),
  status: z.string().optional(),
});
const PermalinkResponse = z.object({ permalink: z.string().optional() });

/** Instagram allows at most 10 slides per carousel. */
const MAX_SLIDES = 10;

export interface MetaOptions {
  igUserId: string;
  accessToken: string;
  graphBase: string;
  /** Container polling, injectable for tests. */
  pollIntervalMs?: number;
  pollAttempts?: number;
}

/**
 * Instagram Graph API Content Publishing: one container per slide, a CAROUSEL container (or a
 * single image container), wait for FINISHED, then media_publish. Images must be public JPEGs.
 */
export class MetaPublisher implements PublishProvider {
  readonly name = 'meta' as const;

  constructor(private readonly options: MetaOptions) {}

  private async request(
    method: 'GET' | 'POST',
    path: string,
    params: Record<string, string>,
  ): Promise<unknown> {
    const url = new URL(`${this.options.graphBase.replace(/\/+$/, '')}/${path}`);
    // The token travels in a header, never in a URL (URLs end up in proxy and access logs).
    const headers = { authorization: `Bearer ${this.options.accessToken}` };
    const body = new URLSearchParams(params);
    const response =
      method === 'GET'
        ? await fetch(`${url.toString()}?${body.toString()}`, {
            headers,
            signal: AbortSignal.timeout(30_000),
          })
        : await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(30_000) });
    const json: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message = z.object({ error: z.object({ message: z.string() }) }).safeParse(json);
      throw new PublishError(
        `Instagram API ${path.split('/').at(-1) ?? ''} gagal (HTTP ${response.status})${message.success ? `: ${message.data.error.message.slice(0, 200)}` : ''}`,
      );
    }
    return json;
  }

  private async waitFinished(containerId: string): Promise<void> {
    const attempts = this.options.pollAttempts ?? 30;
    const interval = this.options.pollIntervalMs ?? 2_000;
    for (let i = 0; i < attempts; i++) {
      const status = StatusResponse.parse(
        await this.request('GET', containerId, { fields: 'status_code' }),
      );
      const code = status.status_code ?? '';
      if (code === 'FINISHED' || code === 'PUBLISHED') return;
      if (code === 'ERROR' || code === 'EXPIRED')
        throw new PublishError(`Container Instagram berstatus ${code}`);
      await new Promise((resolve) => setTimeout(resolve, interval));
    }
    throw new PublishError('Container Instagram tidak selesai diproses tepat waktu');
  }

  async publish(
    item: ContentItemRow,
    previous: InstagramPostState,
    saveProgress: (state: InstagramPostState) => Promise<void>,
  ): Promise<InstagramPostState> {
    const ig = this.options.igUserId;
    const slides = item.asset_urls.slice(0, MAX_SLIDES);
    if (slides.length === 0) throw new PublishError('Konten tidak punya gambar');
    const caption = [item.caption ?? '', item.hashtags?.join(' ') ?? '']
      .filter(Boolean)
      .join('\n\n');

    let creationId = previous.creation_id;
    if (creationId) {
      // A previous attempt prepared (and maybe published) this container: never publish twice.
      const status = StatusResponse.parse(
        await this.request('GET', creationId, { fields: 'status_code' }),
      );
      if (status.status_code === 'PUBLISHED') {
        return { ...previous, provider: 'meta' };
      }
    } else if (slides.length === 1) {
      creationId = IdResponse.parse(
        await this.request('POST', `${ig}/media`, { image_url: slides[0] ?? '', caption }),
      ).id;
    } else {
      const children: string[] = [];
      for (const url of slides) {
        children.push(
          IdResponse.parse(
            await this.request('POST', `${ig}/media`, { image_url: url, is_carousel_item: 'true' }),
          ).id,
        );
      }
      for (const child of children) await this.waitFinished(child);
      creationId = IdResponse.parse(
        await this.request('POST', `${ig}/media`, {
          media_type: 'CAROUSEL',
          children: children.join(','),
          caption,
        }),
      ).id;
    }
    await saveProgress({ creation_id: creationId, provider: 'meta' });
    await this.waitFinished(creationId);
    const mediaId = IdResponse.parse(
      await this.request('POST', `${ig}/media_publish`, { creation_id: creationId }),
    ).id;
    const permalink = PermalinkResponse.parse(
      await this.request('GET', mediaId, { fields: 'permalink' }).catch(() => ({})),
    ).permalink;
    return { creation_id: creationId, media_id: mediaId, permalink, provider: 'meta' };
  }
}
