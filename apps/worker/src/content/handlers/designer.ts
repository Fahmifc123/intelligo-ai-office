import { createHash } from 'node:crypto';
import { ContentBrief, type ContentItemRow } from '@intelligo/shared';
import type { WorkerEnv } from '@intelligo/shared/env';
import type { Db } from '../../lib/db';
import type { ImageClient } from '../../llm/image';
import type { MediaStore } from '../../media/store';
import { buildDesign } from '../design/template';
import { readFileSync } from 'node:fs';
import { finishSlide, speakerFile } from '../design/finisher';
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
  /** Official brand files; defaults to the repo's brand/ folder. */
  brandDir?: string;
}

/** Stable but unguessable file name: re-running a stage overwrites instead of duplicating. */
function assetName(item: ContentItemRow, index: number, size = 'feed'): string {
  const key = createHash('sha256')
    .update(`${item.id}:${item.revision_count}:${index}${size === 'feed' ? '' : `:${size}`}`)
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

      // A real speaker photo replaces the AI illustration: faces are never generated.
      const speakerPath = item.speaker_photo
        ? speakerFile(item.speaker_photo, deps.brandDir)
        : undefined;
      if (item.speaker_photo && !speakerPath) {
        throw new Error(`Foto pembicara "${item.speaker_photo}" tidak ada di brand/speakers.`);
      }
      const speakerPhoto = speakerPath ? readFileSync(speakerPath) : undefined;
      let illustration: { bytes: Buffer; contentType: string } | undefined;
      if (!speakerPhoto) {
        await ctx.progress('Membuat ilustrasi cover');
        const guide = await loadRolePrompt('designer', deps.promptsDir);
        const generated = await deps.images.generate({
          prompt: `${guide}\n\nTopik: ${item.title}\nAngle: ${brief.angle}${item.review_notes ? `\nCatatan revisi: ${item.review_notes}` : ''}`,
          seed: 1,
        });
        illustration = generated;
        const subscription = generated.model.startsWith('codex:');
        await deps.db.query(
          `insert into public.llm_usage (org_id, agent_id, purpose, model, input_tokens, output_tokens, cost_usd)
           values ($1, 'designer', 'image', $2, 0, 0, $3)`,
          [
            ctx.orgId,
            generated.model,
            deps.images.mode === 'scripted' || subscription ? 0 : deps.env.IMAGE_COST_USD,
          ],
        );
      }

      const urls: string[] = [];
      const variants: Record<'square' | 'story', string[]> = { square: [], story: [] };
      for (const [index, slide] of design.slides.entries()) {
        await ctx.progress(`Render slide ${index + 1} dari ${design.slides.length}`);
        const cover = slide.kind === 'cover';
        const rendered = await renderSlide(
          slide,
          index,
          design.slides.length,
          cover && illustration ? illustration : undefined,
          cover && speakerPhoto ? 'photo-slot' : undefined,
        );
        const finished = await finishSlide({
          slide: rendered,
          background: slide.background,
          speakerPhoto: cover ? speakerPhoto : undefined,
          brandDir: deps.brandDir,
        });
        urls.push(await deps.media.upload(assetName(item, index), finished.feed, 'image/jpeg'));
        for (const size of ['square', 'story'] as const) {
          variants[size].push(
            await deps.media.upload(assetName(item, index, size), finished[size], 'image/jpeg'),
          );
        }
      }
      return {
        to: 'designed',
        patch: {
          asset_urls: urls,
          design: { ...design, variants },
          ...(item.format === 'poster' && design.slides.length > 1
            ? { format: 'carousel' as const }
            : {}),
        },
        summary: `${urls.length} slide selesai (feed, square, story)`,
      };
    },
  };
}
