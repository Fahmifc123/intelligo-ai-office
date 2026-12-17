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
  /** Exact text replacements for slide text; applied to the brief so the redesign fixes them. */
  fixes: z
    .array(z.object({ find: z.string().min(2).max(240), replace: z.string().max(240) }))
    .max(10)
    .default([]),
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
    fixes: {
      type: 'array',
      description:
        'Untuk setiap masalah teks slide: potongan teks persis seperti tertulis (find) dan penggantinya (replace).',
      items: {
        type: 'object',
        properties: { find: { type: 'string' }, replace: { type: 'string' } },
        required: ['find', 'replace'],
        additionalProperties: false,
      },
    },
  },
  required: ['passed', 'issues', 'fixes'],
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
      const fixes: Array<{ find: string; replace: string }> = [];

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
        if (!result.value.passed) {
          issues.push(...result.value.issues);
          fixes.push(...result.value.fixes);
        }
      }

      if (issues.length > 0) {
        // Slide text comes from the brief: correct it there, or the redesign repeats the error.
        const brief = applyTextFixes(item.brief, fixes);
        return {
          ...(brief.changed ? { patch: { brief: brief.value } } : {}),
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

/** Applies exact find/replace pairs to every string in the brief JSON. */
export function applyTextFixes(
  brief: unknown,
  fixes: ReadonlyArray<{ find: string; replace: string }>,
): { value: unknown; changed: boolean } {
  let changed = false;
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') {
      let text = node;
      for (const fix of fixes) {
        if (fix.find && text.includes(fix.find)) {
          text = text.split(fix.find).join(fix.replace);
          changed = true;
        }
      }
      return text;
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object')
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v)]));
    return node;
  };
  const value = walk(brief);
  return { value, changed };
}
