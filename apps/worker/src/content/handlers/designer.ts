import { z } from 'zod';
import { createHash } from 'node:crypto';
import { ContentBrief, parseSlideTargets, type ContentItemRow } from '@intelligo/shared';
import type { WorkerEnv } from '@intelligo/shared/env';
import type { Db } from '../../lib/db';
import { createImageClient, type ImageClient } from '../../llm/image';
import type { MediaStore } from '../../media/store';
import { buildDesign } from '../design/template';
import { readFileSync } from 'node:fs';
import { finishSlide, speakerFile } from '../design/finisher';
import { renderSlide } from '../design/render';
import { contactSheet } from '../design/preview';
import { loadRolePrompt } from '../prompts';
import type { StageContext, StageHandler, StageResult } from '../runner';
import { activeClasses, loadClass } from '../store';
import { directRevision, type ArtDirectionDeps } from './art-direction';

/** Content slides with a picture per carousel; the others use the text layout. */
const MAX_CONTENT_ILLUSTRATIONS = 3;

export interface DesignerDeps {
  db: Db;
  env: WorkerEnv;
  images: ImageClient;
  media: MediaStore;
  promptsDir?: string;
  /** Official brand files; defaults to the repo's brand/ folder. */
  brandDir?: string;
  /** Reads a revision note and turns it into text changes and picture choices. */
  artDirection?: ArtDirectionDeps;
}

/** Stable but unguessable file name: re-running a stage overwrites instead of duplicating. */
function assetName(item: ContentItemRow, index: number, size = 'feed'): string {
  const key = createHash('sha256')
    .update(`${item.id}:${item.revision_count}:${index}${size === 'feed' ? '' : `:${size}`}`)
    .digest('hex')
    .slice(0, 20);
  return `${item.org_id}/${item.id}/${key}.jpg`;
}

const PreviousIllustrations = z.record(z.string(), z.string().url());

/**
 * Poster Designer (spec section 7): text, dates, prices, and links are rendered by code from the
 * template and class_schedule; the image model only draws illustrations (cover plus every other content slide, at most three), never text.
 */
export function designerHandler(deps: DesignerDeps): StageHandler {
  return {
    role: 'designer',
    from: 'briefed',
    async process(item, ctx: StageContext): Promise<StageResult> {
      const cls = item.class_id ? await loadClass(deps.db, item.class_id) : undefined;
      const classData =
        cls ??
        (item.pillar === 'bootcamp' ? (await activeClasses(deps.db, ctx.orgId))[0] : undefined);
      const textFirst = item.design_style === 'text_first';
      const previous = PreviousIllustrations.safeParse(
        (item.design as { illustrations?: unknown } | null)?.illustrations,
      );
      const previousSlides = previous.success ? Object.keys(previous.data).map(Number) : [];
      // A revision note (from Fahmi or QA) is read first: it may rewrite slide text and ask
      // for pictures, also on text-first pages.
      if (deps.artDirection && item.review_notes && item.revision_count > 0) {
        await ctx.progress('Membaca catatan revisi');
      }
      let direction: Awaited<ReturnType<typeof directRevision>>;
      if (deps.artDirection && item.review_notes && item.revision_count > 0) {
        // The note is read against the slides it was written about: the preview is mandatory.
        if (item.asset_urls.length === 0) {
          throw new Error(
            'Pratinjau slide sebelumnya tidak ada; catatan revisi tidak bisa dibaca.',
          );
        }
        const pages = await Promise.all(item.asset_urls.map((url) => deps.media.read(url)));
        direction = await directRevision(
          deps.artDirection,
          item,
          ctx.orgId,
          previousSlides,
          pages,
          contactSheet,
          pages.length,
        );
      }
      const brief = direction?.brief ?? ContentBrief.parse(item.brief);
      const design = buildDesign(item.title, brief, classData, item.format, item.design_style);
      // Slides named in the note ("slide 1,3"), 0-based; empty means the whole carousel.
      const targets = new Set(parseSlideTargets(item.review_notes ?? '').slides.map((n) => n - 1));
      const requested = new Set(
        (direction?.picture_slides ?? [])
          .map((n) => n - 1)
          .filter((i) => i >= 0 && i < design.slides.length),
      );
      // Image engine chosen at the idea gate; otherwise the worker default (IMAGE_BACKEND).
      const images =
        item.image_backend &&
        item.image_backend !== deps.env.IMAGE_BACKEND &&
        deps.images.mode === 'live'
          ? createImageClient({ ...deps.env, IMAGE_BACKEND: item.image_backend })
          : deps.images;

      // A real speaker photo replaces the AI illustration: faces are never generated.
      const speakerPath = item.speaker_photo
        ? speakerFile(item.speaker_photo, deps.brandDir)
        : undefined;
      if (item.speaker_photo && !speakerPath) {
        throw new Error(`Foto pembicara "${item.speaker_photo}" tidak ada di brand/speakers.`);
      }
      // Text-first pages have no photo box, so a speaker photo is not placed there.
      const speakerPhoto = speakerPath && !textFirst ? readFileSync(speakerPath) : undefined;
      const guide = await loadRolePrompt('designer', deps.promptsDir);
      const revision = item.review_notes ? `\nCatatan revisi: ${item.review_notes}` : '';
      const draw = async (
        prompt: string,
        seed: number,
      ): Promise<{ bytes: Buffer; contentType: string }> => {
        const generated = await images.generate({ prompt, seed });
        const subscription = generated.model.startsWith('codex:');
        await deps.db.query(
          `insert into public.llm_usage (org_id, agent_id, purpose, model, input_tokens, output_tokens, cost_usd)
           values ($1, 'designer', 'image', $2, 0, 0, $3)`,
          [
            ctx.orgId,
            generated.model,
            images.mode === 'scripted' || subscription ? 0 : deps.env.IMAGE_COST_USD,
          ],
        );
        return generated;
      };

      // index -> illustration; the cover is required, content slides are best effort.
      const illustrations = new Map<number, { bytes: Buffer; contentType: string }>();
      // Illustrations from the previous round. QA only reviews text and data, so a revision
      // reuses them instead of drawing everything again (minutes per image).
      const reused: Record<string, string> = {};
      const cached = async (index: number): Promise<boolean> => {
        const url = previous.success ? previous.data[String(index)] : undefined;
        if (!url || (direction?.redraw && (targets.size === 0 || targets.has(index)))) return false;
        try {
          illustrations.set(index, {
            bytes: await deps.media.read(url),
            contentType: url.endsWith('.png') ? 'image/png' : 'image/jpeg',
          });
          reused[String(index)] = url;
          return true;
        } catch {
          return false;
        }
      };
      if (!speakerPhoto && !textFirst && (await cached(0))) {
        await ctx.progress('Ilustrasi cover dipakai ulang dari putaran sebelumnya');
      } else if (!speakerPhoto && !textFirst) {
        await ctx.progress('Membuat ilustrasi cover');
        illustrations.set(
          0,
          await draw(
            `${guide}\n\nIlustrasi sampul (visual hero carousel). Tentukan 3 sampai 5 image elements konkret yang memvisualkan masalah atau hook topik ini, dengan satu visual hero yang jelas.\nTopik: ${item.title}\nAngle: ${brief.angle}${revision}`,
            1,
          ),
        );
      }
      // Pictures go on some content slides only (every other one, at most three); the rest
      // use the large centred text layout so the carousel alternates instead of repeating.
      // Text-first pages stay typographic unless a revision note asks for a picture; then the
      // picture goes on the requested slides only (the cover included).
      const pictured = new Set(
        textFirst
          ? [...requested].filter((index) => !(index === 0 && speakerPhoto))
          : [
              ...design.slides
                .map((slide, index) => ({ slide, index }))
                .filter(({ slide }) => slide.kind === 'content')
                .filter((_, position) => position % 2 === 0)
                .slice(0, MAX_CONTENT_ILLUSTRATIONS)
                .map(({ index }) => index),
              ...[...requested].filter((index) => index > 0),
            ],
      );
      for (const [index, slide] of design.slides.entries()) {
        if (!pictured.has(index)) continue;
        if (await cached(index)) continue;
        await ctx.progress(`Membuat ilustrasi slide ${index + 1}`);
        try {
          illustrations.set(
            index,
            await draw(
              `${guide}\n\nIlustrasi pendukung untuk satu slide carousel, tanpa teks, tanpa huruf, tanpa logo, tanpa wajah orang asli. Komposisi lebar (landscape), gaya sama dengan sampul.\nTentukan sendiri 3 sampai 5 image elements konkret yang memvisualkan isi slide ini (satu visual hero, objek pendukung, ikon atau kartu), susun rapi dengan ruang lapang, semua objek utuh di dalam bingkai.\nTopik carousel: ${item.title}\nIsi slide: ${slide.heading}. ${slide.body}${revision}`,
              index + 1,
            ),
          );
        } catch (error) {
          // A missing side illustration should not sink the whole design.
          await ctx.progress(
            `Ilustrasi slide ${index + 1} dilewati: ${error instanceof Error ? error.message.slice(0, 120) : 'gagal'}`,
          );
        }
      }

      // Keep the raw illustrations so the next revision can reuse them.
      const illustrationUrls: Record<string, string> = { ...reused };
      for (const [index, art] of illustrations) {
        if (illustrationUrls[String(index)]) continue;
        const ext = art.contentType.includes('png') ? 'png' : 'jpg';
        illustrationUrls[String(index)] = await deps.media.upload(
          `${item.org_id}/${item.id}/art-${item.revision_count}-${index}.${ext}`,
          art.bytes,
          art.contentType,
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
          illustrations.get(index),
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
          ...(direction ? { brief: direction.brief } : {}),
          design: { ...design, variants, illustrations: illustrationUrls },
          ...(item.format === 'poster' && design.slides.length > 1
            ? { format: 'carousel' as const }
            : {}),
        },
        summary: `${urls.length} slide selesai (feed, square, story)`,
      };
    },
  };
}
