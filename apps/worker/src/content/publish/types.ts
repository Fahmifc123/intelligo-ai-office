import type { ContentItemRow } from '@intelligo/shared';

/** What a provider stores in content_items.post_ids.instagram to make publishing idempotent. */
export interface InstagramPostState {
  /** Container being prepared; publishing it twice is refused by Instagram. */
  creation_id?: string;
  media_id?: string;
  permalink?: string;
  provider?: string;
  dry_run?: boolean;
}

export interface PublishProvider {
  readonly name: 'meta' | 'postiz';
  /**
   * Publishes the item. `saveProgress` must be called with the container id before the final
   * publish call, so a crash in between never leads to a second post.
   */
  publish(
    item: ContentItemRow,
    previous: InstagramPostState,
    saveProgress: (state: InstagramPostState) => Promise<void>,
  ): Promise<InstagramPostState>;
}

export class PublishError extends Error {}
