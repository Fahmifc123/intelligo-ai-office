import { ContentBrief, type ModelPrice } from '@intelligo/shared';
import type { WorkerEnv } from '@intelligo/shared/env';
import { z } from 'zod';
import type { Db } from '../../lib/db';
import type { Logger } from '../../lib/log';
import type { LlmClient } from '../../llm/types';
import { recordUsage } from '../../llm/usage';
import { classFacts, DesignSpec } from '../design/template';
import { loadRolePrompt } from '../prompts';
import { MAX_CAPTION } from '../qa';
import type { StageHandler } from '../runner';
import { loadClass } from '../store';

export interface LlmStageDeps {
  db: Db;
  env: WorkerEnv;
  llm: LlmClient;
  log: Logger;
  prices: Readonly<Record<string, ModelPrice>>;
  promptsDir?: string;
}

const CaptionOutput = z.object({
  caption: z.string().min(20).max(MAX_CAPTION),
  hashtags: z
    .array(z.string().regex(/^#[\p{L}\p{N}_]+$/u, 'hashtag harus diawali # tanpa spasi'))
    .min(5)
    .max(10),
});

const CAPTION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    caption: { type: 'string' },
    hashtags: { type: 'array', items: { type: 'string' } },
  },
  required: ['caption', 'hashtags'],
  additionalProperties: false,
};

/** Copywriter (spec section 7): caption and hashtags from the brief, the slides, and class data. */
export function copywriterHandler(deps: LlmStageDeps): StageHandler {
  return {
    role: 'copywriter',
    from: 'designed',
    async process(item, ctx) {
      await ctx.progress('Menulis caption');
      const brief = ContentBrief.parse(item.brief);
      const design = DesignSpec.safeParse(item.design);
      const cls = item.class_id ? await loadClass(deps.db, item.class_id) : undefined;
      const facts = classFacts(cls);
      const prompt = [
        `Judul konten: ${item.title}`,
        '<data>',
        `Brief: ${JSON.stringify(brief)}`,
        `Teks slide: ${design.success ? JSON.stringify(design.data.slides.map((s) => ({ heading: s.heading, body: s.body, facts: s.facts }))) : '-'}`,
        `Data kelas: ${cls ? JSON.stringify({ nama: cls.nama_kelas, mulai: facts.date, jadwal: facts.schedule, harga: facts.price, promo: facts.promo, mentor: facts.mentor, link: cls.link_daftar }) : 'tidak terkait kelas'}`,
        item.review_notes ? `Catatan revisi yang wajib diperbaiki: ${item.review_notes}` : '',
        '</data>',
      ]
        .filter(Boolean)
        .join('\n');
      const result = await deps.llm.json({
        model: deps.env.MODEL_WORK,
        system: await loadRolePrompt('copywriter', deps.promptsDir),
        prompt,
        jsonSchema: CAPTION_JSON_SCHEMA,
        schema: CaptionOutput,
        maxTokens: 2000,
      });
      for (const message of result.messages) {
        await recordUsage(
          deps.db,
          { orgId: ctx.orgId, agentId: 'writer', taskId: null, purpose: 'run' },
          message,
          deps.prices,
          deps.log,
        );
      }
      if (!result.value) throw new Error(`Caption tidak valid: ${result.error ?? 'tanpa jawaban'}`);
      return {
        to: 'captioned',
        patch: { caption: result.value.caption, hashtags: result.value.hashtags },
        summary: 'Caption selesai',
      };
    },
  };
}
