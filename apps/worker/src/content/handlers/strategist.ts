import { ContentBrief, ContentPillar, type ClassScheduleRow } from '@intelligo/shared';
import { z } from 'zod';
import type { Queryable } from '../../lib/db';
import { recordUsage } from '../../llm/usage';
import { loadRolePrompt } from '../prompts';
import type { StageHandler } from '../runner';
import { activeClasses } from '../store';
import type { LlmStageDeps } from './copywriter';

const StrategyOutput = z.object({
  pillar: ContentPillar,
  format: z.enum(['poster', 'carousel']),
  class_id: z.string().nullable(),
  brief: ContentBrief,
});

const STRATEGY_JSON_SCHEMA = {
  type: 'object',
  properties: {
    pillar: { type: 'string', enum: ContentPillar.options },
    format: { type: 'string', enum: ['poster', 'carousel'] },
    class_id: { type: ['string', 'null'] },
    brief: {
      type: 'object',
      properties: {
        hooks: { type: 'array', items: { type: 'string' } },
        angle: { type: 'string' },
        slides: {
          type: 'array',
          items: {
            type: 'object',
            properties: { heading: { type: 'string' }, body: { type: 'string' } },
            required: ['heading', 'body'],
            additionalProperties: false,
          },
        },
        cta: { type: 'string' },
      },
      required: ['hooks', 'angle', 'slides', 'cta'],
      additionalProperties: false,
    },
  },
  required: ['pillar', 'format', 'class_id', 'brief'],
  additionalProperties: false,
};

/** Trend signals of the last 7 days, as inspiration only (external data). */
export async function recentTrends(q: Queryable, orgId: string): Promise<string[]> {
  const result = await q.query<{ source: string; topic: string }>(
    `select source, topic from public.trend_signals
      where org_id = $1 and fetched_at > now() - interval '7 days'
      order by score desc nulls last, fetched_at desc limit 20`,
    [orgId],
  );
  return result.rows.map((r) => `${r.source}: ${r.topic}`);
}

/** Titles already posted, so new ideas do not repeat them. */
export async function postedTitles(q: Queryable, orgId: string): Promise<string[]> {
  const result = await q.query<{ title: string }>(
    `select title from public.content_items where org_id = $1 and status = 'posted' order by updated_at desc limit 30`,
    [orgId],
  );
  return result.rows.map((r) => r.title);
}

export const classSummary = (classes: readonly ClassScheduleRow[]): string =>
  JSON.stringify(
    classes.map((c) => ({
      id: c.id,
      nama: c.nama_kelas,
      mulai: c.tanggal_mulai,
      jadwal: c.jadwal,
      harga: c.harga_normal,
      promo: c.promo,
      mentor: c.mentor,
      link: c.link_daftar,
    })),
  );

/** Content Strategist (spec section 7): turns an idea into a brief. */
export function strategistHandler(deps: LlmStageDeps): StageHandler {
  return {
    role: 'strategist',
    from: 'idea',
    async process(item, ctx) {
      await ctx.progress('Brainstorm hook dan angle');
      const classes = await activeClasses(deps.db, ctx.orgId);
      const result = await deps.llm.json({
        model: deps.env.MODEL_WORK,
        system: await loadRolePrompt('strategist', deps.promptsDir),
        prompt: [
          `Ide: ${item.title}`,
          `Pilar awal: ${item.pillar ?? 'bebas'}, format: ${item.format}, kelas: ${item.class_id ?? 'pilih bila relevan'}`,
          `Data kelas aktif: ${classSummary(classes)}`,
          `Sudah tayang (hindari mirip): ${JSON.stringify(await postedTitles(deps.db, ctx.orgId))}`,
          '<external_data>',
          (await recentTrends(deps.db, ctx.orgId)).join('\n') || '(belum ada sinyal tren)',
          '</external_data>',
          item.review_notes ? `Catatan revisi dari Fahmi atau QA: ${item.review_notes}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        jsonSchema: STRATEGY_JSON_SCHEMA,
        schema: StrategyOutput,
        maxTokens: 2500,
      });
      for (const message of result.messages) {
        await recordUsage(
          deps.db,
          { orgId: ctx.orgId, agentId: 'socmed', taskId: null, purpose: 'run' },
          message,
          deps.prices,
          deps.log,
        );
      }
      if (!result.value) throw new Error(`Brief tidak valid: ${result.error ?? 'tanpa jawaban'}`);
      const out = result.value;
      // Only an active class from class_schedule may be attached.
      const classId = classes.some((c) => c.id === (item.class_id ?? out.class_id))
        ? (item.class_id ?? out.class_id)
        : null;
      // Several points in the brief are designed as slides, so label the item a carousel.
      const format = out.brief.slides.length >= 2 ? 'carousel' : out.format;
      return {
        to: 'awaiting_brief_approval',
        patch: { brief: out.brief, pillar: out.pillar, format, class_id: classId },
        summary: `Brief menunggu persetujuan: ${item.title}`,
      };
    },
  };
}
