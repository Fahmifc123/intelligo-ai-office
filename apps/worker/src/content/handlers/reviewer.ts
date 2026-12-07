import { z } from 'zod';
import type { MediaStore } from '../../media/store';
import { recordUsage } from '../../llm/usage';
import { DesignSpec } from '../design/template';
import { loadRolePrompt } from '../prompts';
import { revisionTarget, runQaChecks, type QaIssue } from '../qa';
import type { StageHandler } from '../runner';
import { loadClass } from '../store';
import type { LlmStageDeps } from './copywriter';

const LanguageReview = z.object({
  passed: z.boolean(),
  issues: z
    .array(z.object({ target: z.enum(['caption', 'design']), message: z.string().min(1).max(300) }))
    .max(10),
});

const REVIEW_JSON_SCHEMA = {
  type: 'object',
  properties: {
    passed: { type: 'boolean' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          target: { type: 'string', enum: ['caption', 'design'] },
          message: { type: 'string' },
        },
        required: ['target', 'message'],
        additionalProperties: false,
      },
    },
  },
  required: ['passed', 'issues'],
  additionalProperties: false,
};

/**
 * QA Reviewer (spec section 7): the deterministic checklist always runs; with a model it also
 * checks Indonesian spelling and unsupported claims. Any issue sends the item back to the stage
 * that must fix it.
 */
export function reviewerHandler(
  deps: LlmStageDeps & { media: MediaStore },
  useLlm: boolean,
): StageHandler {
  return {
    role: 'reviewer',
    from: 'captioned',
    async process(item, ctx) {
      await ctx.progress('Cek data terhadap jadwal kelas');
      const cls = item.class_id ? await loadClass(deps.db, item.class_id) : undefined;
      const issues: QaIssue[] = await runQaChecks(item, cls, deps.media);

      if (issues.length === 0 && useLlm) {
        await ctx.progress('Cek ejaan dan klaim');
        const design = DesignSpec.safeParse(item.design);
        const result = await deps.llm.json({
          model: deps.env.MODEL_FAST,
          system: await loadRolePrompt('reviewer', deps.promptsDir),
          prompt: [
            '<data>',
            `Caption: ${item.caption ?? ''}`,
            `Hashtag: ${(item.hashtags ?? []).join(' ')}`,
            `Teks slide: ${design.success ? JSON.stringify(design.data.slides.map((s) => [s.heading, s.body, ...s.facts])) : '-'}`,
            `Data kelas: ${cls ? JSON.stringify(cls) : 'tidak terkait kelas'}`,
            '</data>',
          ].join('\n'),
          jsonSchema: REVIEW_JSON_SCHEMA,
          schema: LanguageReview,
          maxTokens: 1000,
        });
        for (const message of result.messages) {
          await recordUsage(
            deps.db,
            { orgId: ctx.orgId, agentId: 'qa', taskId: null, purpose: 'review' },
            message,
            deps.prices,
            deps.log,
          );
        }
        // Fail closed: without a valid review the item is not passed on.
        if (!result.value)
          throw new Error(`Review bahasa tidak valid: ${result.error ?? 'tanpa jawaban'}`);
        if (!result.value.passed) issues.push(...result.value.issues);
      }

      if (issues.length > 0) {
        return {
          to: 'revision_requested',
          then: revisionTarget(issues),
          note: issues
            .map((i) => i.message)
            .join(' ')
            .slice(0, 1000),
          summary: `Minta revisi (${issues.length} masalah)`,
        };
      }
      return { to: 'qa_passed', summary: 'Lolos QA' };
    },
  };
}
