import { ContentBrief, type ClassScheduleRow, type ContentItemRow } from '@intelligo/shared';
import type { StageContext, StageHandler, StageResult } from '../runner';
import { activeClasses, loadClass } from '../store';

/**
 * Deterministic stand-ins for the creative roles (LLM_MODE=scripted): e2e tests and offline
 * demos run the whole pipeline without any API key. Facts always come from class_schedule.
 */

const rupiah = (value: number | null): string =>
  value === null ? '[harga]' : `Rp ${Math.round(value).toLocaleString('id-ID')}`;

const dateText = (value: ClassScheduleRow['tanggal_mulai']): string => {
  if (!value) return '[tanggal]';
  const date = value instanceof Date ? value : new Date(`${value}T00:00:00+07:00`);
  return date.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });
};

async function classFor(
  ctx: StageContext,
  item: ContentItemRow,
): Promise<ClassScheduleRow | undefined> {
  if (item.class_id) return loadClass(ctx.db, item.class_id);
  return (await activeClasses(ctx.db, ctx.orgId))[0];
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Strategist and copywriter stand-ins (designer and reviewer checks run for real in both modes). */
export function demoHandlers(stepDelayMs: number): StageHandler[] {
  const strategist: StageHandler = {
    role: 'strategist',
    from: 'idea',
    async process(item, ctx): Promise<StageResult> {
      await ctx.progress('Brainstorm hook dan angle');
      await pause(stepDelayMs);
      const cls = await classFor(ctx, item);
      const brief = ContentBrief.parse({
        hooks: [
          'Mau pindah karier ke data?',
          'Belajar data tanpa mulai sendirian',
          'Kuota terbatas',
        ],
        angle: 'Ajak calon peserta mulai belajar data bersama mentor praktisi.',
        slides: [
          { heading: cls?.nama_kelas ?? item.title, body: 'Belajar dari nol sampai portofolio' },
          { heading: `Mulai ${dateText(cls?.tanggal_mulai ?? null)}`, body: cls?.jadwal ?? '' },
          { heading: rupiah(cls?.harga_normal ?? null), body: cls?.promo ?? 'Daftar sekarang' },
        ],
        cta: cls?.link_daftar ? `Daftar di ${cls.link_daftar}` : 'Daftar sekarang',
      });
      return {
        to: 'awaiting_brief_approval',
        patch: {
          brief,
          class_id: cls?.id ?? null,
          format: 'carousel',
          pillar: item.pillar ?? 'bootcamp',
        },
        summary: `Brief menunggu persetujuan: ${item.title}`,
      };
    },
  };

  const copywriter: StageHandler = {
    role: 'copywriter',
    from: 'designed',
    async process(item, ctx): Promise<StageResult> {
      await ctx.progress('Menulis caption');
      await pause(stepDelayMs);
      const cls = await classFor(ctx, item);
      const caption = [
        `Mau pindah karier ke data? ${cls?.nama_kelas ?? item.title} mulai ${dateText(cls?.tanggal_mulai ?? null)}.`,
        `Investasi ${rupiah(cls?.harga_normal ?? null)}${cls?.promo ? `. ${cls.promo}` : ''}.`,
        cls?.link_daftar ? `Daftar di ${cls.link_daftar}` : 'Daftar sekarang.',
      ].join('\n\n');
      return {
        to: 'captioned',
        patch: {
          caption,
          hashtags: ['#datascience', '#belajardata', '#intelligoid', '#bootcamp', '#bandung'],
        },
        summary: 'Caption selesai',
      };
    },
  };

  return [strategist, copywriter];
}
