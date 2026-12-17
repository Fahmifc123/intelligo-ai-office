import { createHash } from 'node:crypto';
import { ContentBrief, type ContentItemRow } from '@intelligo/shared';
import type { Queryable } from '../../lib/db';
import type { MediaStore } from '../../media/store';
import { activeClasses, loadClass } from '../store';
import { finishSlide } from './finisher';
import { renderSlide } from './render';
import { buildDesign } from './template';

/**
 * Draft pages rendered from the brief at the idea gate, before any image model runs: same
 * text and layout as the final design, without illustrations. Costs no model calls.
 */
export async function renderBriefPreview(
  db: Queryable,
  media: MediaStore,
  item: ContentItemRow,
): Promise<string[]> {
  const brief = ContentBrief.safeParse(item.brief);
  if (!brief.success) return [];
  const cls = item.class_id
    ? await loadClass(db, item.class_id)
    : item.pillar === 'bootcamp'
      ? (await activeClasses(db, item.org_id))[0]
      : undefined;
  const design = buildDesign(item.title, brief.data, cls, item.format, 'text_first');
  const urls: string[] = [];
  for (const [index, slide] of design.slides.entries()) {
    const rendered = await renderSlide(slide, index, design.slides.length);
    const finished = await finishSlide({ slide: rendered, background: slide.background });
    const key = createHash('sha256')
      .update(`${item.id}:${item.revision_count}:preview:${index}`)
      .digest('hex')
      .slice(0, 20);
    urls.push(
      await media.upload(
        `${item.org_id}/${item.id}/preview-${key}.jpg`,
        finished.feed,
        'image/jpeg',
      ),
    );
  }
  return urls;
}
