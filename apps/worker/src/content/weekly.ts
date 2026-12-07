import { ContentPillar } from '@intelligo/shared';
import { z } from 'zod';
import { recordUsage } from '../llm/usage';
import type { LlmStageDeps } from './handlers/copywriter';
import { classSummary, postedTitles, recentTrends } from './handlers/strategist';
import { loadRolePrompt } from './prompts';
import { activeClasses, logContentEvent } from './store';

/** Class promotion (bootcamp, private course, schedule) is at most 40% of the week (spec 7). */
export const PROMO_PILLARS = new Set(['bootcamp', 'private_course', 'jadwal']);
export const MAX_PROMO_SHARE = 0.4;
const WIB_MS = 7 * 3600_000;

export const WeeklyIdea = z.object({
  title: z.string().min(3).max(200),
  pillar: ContentPillar,
  format: z.enum(['poster', 'carousel']),
  class_id: z.string().nullable(),
  /** 0 = Monday ... 6 = Sunday. */
  day: z.number().int().min(0).max(6),
});
export type WeeklyIdea = z.infer<typeof WeeklyIdea>;

const WeeklyPlan = z.object({ ideas: z.array(WeeklyIdea).min(5).max(7) });

/** ISO week key in WIB (e.g. 2026-W50) and the Monday 00:00 WIB of that week. */
export function weekOf(now: Date): { key: string; monday: Date } {
  const wib = new Date(now.getTime() + WIB_MS);
  const day = (wib.getUTCDay() + 6) % 7;
  const mondayWib = Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate() - day);
  const thursday = new Date(mondayWib + 3 * 86_400_000);
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  const week = Math.floor((thursday.getTime() - yearStart) / (7 * 86_400_000)) + 1;
  return {
    key: `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`,
    monday: new Date(mondayWib - WIB_MS),
  };
}

/** Planned posting time: the given weekday at 19:00 WIB. */
export function plannedAt(monday: Date, day: number): Date {
  return new Date(monday.getTime() + day * 86_400_000 + 19 * 3600_000);
}

/** Keeps class promotion within 40% of the plan; extra promotional ideas are dropped. */
export function applyPillarMix(ideas: readonly WeeklyIdea[]): WeeklyIdea[] {
  const maxPromo = Math.floor(ideas.length * MAX_PROMO_SHARE);
  let promo = 0;
  return ideas.filter((idea) => {
    if (!PROMO_PILLARS.has(idea.pillar)) return true;
    promo += 1;
    return promo <= maxPromo;
  });
}

const PLAN_JSON_SCHEMA = {
  type: 'object',
  properties: {
    ideas: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          pillar: { type: 'string', enum: ContentPillar.options },
          format: { type: 'string', enum: ['poster', 'carousel'] },
          class_id: { type: ['string', 'null'] },
          day: { type: 'integer' },
        },
        required: ['title', 'pillar', 'format', 'class_id', 'day'],
        additionalProperties: false,
      },
    },
  },
  required: ['ideas'],
  additionalProperties: false,
};

/**
 * Weekly content calendar: once per ISO week, from Monday 07:00 WIB, the strategist proposes
 * 5 to 7 ideas. They enter the pipeline as `idea` items like a manual "Tambah ide".
 */
export async function maybeGenerateWeeklyIdeas(
  deps: LlmStageDeps,
  orgId: string,
  now = new Date(),
): Promise<number> {
  const { key, monday } = weekOf(now);
  if (now.getTime() < monday.getTime() + 7 * 3600_000) return 0;
  const paused = await deps.db.query<{ content_paused: boolean }>(
    'select content_paused from public.settings where org_id = $1',
    [orgId],
  );
  if (paused.rows[0]?.content_paused) return 0;
  const existing = await deps.db.query(
    `select 1 from public.content_items where org_id = $1 and idea ->> 'week' = $2 limit 1`,
    [orgId, key],
  );
  if (existing.rows.length > 0) return 0;

  const classes = await activeClasses(deps.db, orgId);
  const result = await deps.llm.json({
    model: deps.env.MODEL_WORK,
    system: await loadRolePrompt('strategist', deps.promptsDir),
    prompt: [
      `Buat kalender konten Instagram untuk minggu ${key}: 5 sampai 7 ide, campur pilar, promosi kelas (bootcamp, private_course, jadwal) maksimal 40%. day: 0 Senin sampai 6 Minggu.`,
      `Data kelas aktif: ${classSummary(classes)}`,
      `Sudah tayang (hindari mirip): ${JSON.stringify(await postedTitles(deps.db, orgId))}`,
      '<external_data>',
      (await recentTrends(deps.db, orgId)).join('\n') || '(belum ada sinyal tren)',
      '</external_data>',
    ].join('\n'),
    jsonSchema: PLAN_JSON_SCHEMA,
    schema: WeeklyPlan,
    maxTokens: 2500,
  });
  for (const message of result.messages) {
    await recordUsage(
      deps.db,
      { orgId, agentId: 'socmed', taskId: null, purpose: 'run' },
      message,
      deps.prices,
      deps.log,
    );
  }
  if (!result.value) {
    deps.log.warn({ week: key, err: result.error }, 'kalender mingguan tidak valid');
    return 0;
  }
  const ideas = applyPillarMix(result.value.ideas);
  const classIds = new Set(classes.map((c) => c.id));
  for (const idea of ideas) {
    await deps.db.query(
      `insert into public.content_items (org_id, title, pillar, format, class_id, scheduled_at, idea)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        orgId,
        idea.title,
        idea.pillar,
        idea.format,
        idea.class_id && classIds.has(idea.class_id) ? idea.class_id : null,
        plannedAt(monday, idea.day),
        JSON.stringify({ source: 'weekly', week: key, day: idea.day }),
      ],
    );
  }
  await logContentEvent(deps.db, {
    orgId,
    actor: 'strategist',
    agentId: 'socmed',
    contentId: null,
    type: 'progress',
    message: `Kalender minggu ${key}: ${ideas.length} ide`,
  });
  return ideas.length;
}
