import { createHash } from 'node:crypto';
import sharp from 'sharp';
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
): Promise<string | undefined> {
  const brief = ContentBrief.safeParse(item.brief);
  if (!brief.success) return undefined;
  const cls = item.class_id
    ? await loadClass(db, item.class_id)
    : item.pillar === 'bootcamp'
      ? (await activeClasses(db, item.org_id))[0]
      : undefined;
  const design = buildDesign(item.title, brief.data, cls, item.format, 'text_first');
  const pages: Buffer[] = [];
  for (const [index, slide] of design.slides.entries()) {
    const rendered = await renderSlide(slide, index, design.slides.length);
    pages.push((await finishSlide({ slide: rendered, background: slide.background })).feed);
  }
  return uploadSheet(media, item, 'preview', pages);
}

const THUMB_W = 360;
const THUMB_H = 450;
const GAP = 16;

/** All pages side by side in one JPEG, so WhatsApp gets a single attachment. */
export async function contactSheet(pages: readonly Buffer[]): Promise<Buffer> {
  const columns = Math.min(4, pages.length);
  const rows = Math.ceil(pages.length / columns);
  const thumbs = await Promise.all(
    pages.map((p) => sharp(p).resize(THUMB_W, THUMB_H, { fit: 'cover' }).jpeg().toBuffer()),
  );
  return sharp({
    create: {
      width: columns * THUMB_W + (columns + 1) * GAP,
      height: rows * THUMB_H + (rows + 1) * GAP,
      channels: 3,
      background: '#0B1530',
    },
  })
    .composite(
      thumbs.map((input, i) => ({
        input,
        left: GAP + (i % columns) * (THUMB_W + GAP),
        top: GAP + Math.floor(i / columns) * (THUMB_H + GAP),
      })),
    )
    .jpeg({ quality: 82 })
    .toBuffer();
}

/** Uploads the contact sheet of `pages` and returns its public URL. */
export async function uploadSheet(
  media: MediaStore,
  item: ContentItemRow,
  kind: 'preview' | 'final',
  pages: readonly Buffer[],
): Promise<string> {
  const key = createHash('sha256')
    .update(`${item.id}:${item.revision_count}:${kind}:${pages.length}`)
    .digest('hex')
    .slice(0, 20);
  return media.upload(
    `${item.org_id}/${item.id}/${kind}-sheet-${key}.jpg`,
    await contactSheet(pages),
    'image/jpeg',
  );
}
