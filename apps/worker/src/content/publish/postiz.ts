import type { ContentItemRow } from '@intelligo/shared';
import { z } from 'zod';
import { PublishError, type InstagramPostState, type PublishProvider } from './types';

const Upload = z.object({ id: z.string(), path: z.string() });
const Created = z.array(z.object({ postId: z.string() }).passthrough()).min(1);

export interface PostizOptions {
  /** Public API base, e.g. https://api.postiz.com/public/v1 (or a self-hosted equivalent). */
  apiUrl: string;
  apiKey: string;
  integrationId: string;
}

/**
 * Postiz public API (multi-platform scheduler). Prepared per the spec but not yet tested
 * against a real Postiz account: verify the request shape with your Postiz version first.
 */
export class PostizPublisher implements PublishProvider {
  readonly name = 'postiz' as const;

  constructor(private readonly options: PostizOptions) {}

  private async post(path: string, body: unknown): Promise<unknown> {
    const response = await fetch(`${this.options.apiUrl.replace(/\/+$/, '')}/${path}`, {
      method: 'POST',
      headers: { authorization: this.options.apiKey, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const json: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new PublishError(`Postiz ${path} gagal (HTTP ${response.status})`);
    return json;
  }

  async publish(
    item: ContentItemRow,
    previous: InstagramPostState,
    saveProgress: (state: InstagramPostState) => Promise<void>,
  ): Promise<InstagramPostState> {
    if (previous.creation_id)
      return { ...previous, media_id: previous.creation_id, provider: 'postiz' };
    const images = [];
    for (const url of item.asset_urls.slice(0, 10)) {
      images.push(Upload.parse(await this.post('upload-from-url', { url })));
    }
    const caption = [item.caption ?? '', item.hashtags?.join(' ') ?? '']
      .filter(Boolean)
      .join('\n\n');
    const created = Created.parse(
      await this.post('posts', {
        type: 'now',
        date: new Date().toISOString(),
        shortLink: false,
        tags: [],
        posts: [
          {
            integration: { id: this.options.integrationId },
            value: [{ content: caption, image: images }],
            settings: { __type: 'instagram', post_type: 'post' },
          },
        ],
      }),
    );
    const postId = created[0]?.postId ?? '';
    await saveProgress({ creation_id: postId, provider: 'postiz' });
    return { creation_id: postId, media_id: postId, provider: 'postiz' };
  }
}
