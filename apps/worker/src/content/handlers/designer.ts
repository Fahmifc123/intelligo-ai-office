import { createHash } from 'node:crypto';
import { ContentBrief, type ContentItemRow } from '@intelligo/shared';
import type { WorkerEnv } from '@intelligo/shared/env';
import type { Db } from '../../lib/db';
import type { ImageClient } from '../../llm/image';
import type { MediaStore } from '../../media/store';
import { buildDesign } from '../design/template';
import { renderSlide } from '../design/render';
import { loadRolePrompt } from '../prompts';
import type { StageContext, StageHandler, StageResult } from '../runner';
import { activeClasses, loadClass } from '../store';

export interface DesignerDeps {
  db: Db;
  env: WorkerEnv;
  images: ImageClient;
  media: MediaStore;
  promptsDir?: string;
}

/** Stable but unguessable file name: re-running a stage overwrites instead of duplicating. */
function assetName(item: ContentItemRow, index: number): string {
  const key = createHash('sha256')
    .update(`${item.id}:${item.revision_count}:${index}`)
    .digest('hex')
    .slice(0, 20);
  return `${item.org_id}/${item.id}/${key}.jpg`;
}

/**
 * Poster Designer (spec section 7): text, dates, prices, and links are rendered by code from the
 * template and class_schedule; the image model only draws the cover illustration.
 */
export function designerHandler(deps: DesignerDeps): StageHandler {
  return {
    role: 'designer',
    from: 'briefed',
    async process(item, ctx: StageContext): Promise<StageResult> {
      const brief = ContentBrief.parse(item.brief);
      const cls = item.class_id ? await loadClass(deps.db, item.class_id) : undefined;
      const design = buildDesign(
        item.title,
        brief,
        cls ??
          (item.pillar === 'bootcamp' ? (await activeClasses(deps.db, ctx.orgId))[0] : undefined),
        item.format,
      );

      await ctx.progress('Membuat ilustrasi cover');
      const guide = await loadRolePrompt('designer', deps.promptsDir);
      const illustration = await deps.images.generate({
        prompt: `${guide}\n\nTopik: ${item.title}\nAngle: ${brief.angle}${item.review_notes ? `\nCatatan revisi: ${item.review_notes}` : ''}`,
        seed: 1,
      });
      await deps.db.query(
        `insert into public.llm_usage (org_id, agent_id, purpose, model, input_tokens, output_tokens, cost_usd)
         values ($1, 'designer', 'image', $2, 0, 0, $3)`,
        [
          ctx.orgId,
          illustration.model,
          deps.images.mode === 'scripted' ? 0 : deps.env.IMAGE_COST_USD,
        ],
      );

      const urls: string[] = [];
      for (const [index, slide] of design.slides.entries()) {
        await ctx.progress(`Render slide ${index + 1} dari ${design.slides.length}`);
        const jpeg = await renderSlide(
          slide,
          index,
          design.slides.length,
          slide.kind === 'cover'
            ? { bytes: illustration.bytes, contentType: illustration.contentType }
            : undefined,
        );
        urls.push(await deps.media.upload(assetName(item, index), jpeg, 'image/jpeg'));
      }
      return {
        to: 'designed',
        patch: { asset_urls: urls, design },
        summary: `${urls.length} slide selesai`,
      };
    },
  };
}
