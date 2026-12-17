import {
  ApprovalChannel,
  ApprovalDecision,
  ApprovalStage,
  type ContentStatus,
  type HumanNote,
  parseDesignOptions,
  parseWibSchedule,
} from '@intelligo/shared';
import { z } from 'zod';
import type { Db, Queryable } from '../lib/db';
import type { Logger } from '../lib/log';
import { logContentEvent, transition } from './store';

const DecidedApproval = z.object({
  id: z.string(),
  org_id: z.string(),
  content_id: z.string(),
  stage: ApprovalStage,
  channel: ApprovalChannel,
  decision: ApprovalDecision,
  note: z.string().nullable(),
  decided_by: z.string().nullable(),
  decided_at: z.date(),
  scheduled_at: z.date().nullable(),
  closed_at: z.date().nullable(),
});

/** Status an item waits in at each human gate. */
export const GATE_STATUS: Record<ApprovalStage, ContentStatus> = {
  brief: 'awaiting_brief_approval',
  final: 'awaiting_approval',
};

/** Closes earlier rounds and opens a UI approval for the item at the given gate. */
export async function openUiApproval(
  q: Queryable,
  orgId: string,
  contentId: string,
  stage: ApprovalStage = 'final',
): Promise<void> {
  await q.query(
    `update public.approvals set closed_at = now() where content_id = $1 and closed_at is null`,
    [contentId],
  );
  await q.query(
    `insert into public.approvals (org_id, content_id, channel, stage) values ($1, $2, 'ui', $3)`,
    [orgId, contentId, stage],
  );
}

export type ApprovalOutcome = 'approved' | 'revision_requested' | 'rejected' | 'ignored';

/**
 * Applies a decision recorded on one approval channel. The first decision wins: the content
 * row is locked, and once it has left the gate status every other channel is closed and later
 * decisions are ignored. Nothing passes a gate without a recorded human decision, and every
 * decision is appended to content_items.human_notes with who decided and when.
 *
 * Gate 1 (brief): approve starts production; revise sends the idea back to the strategist.
 * Gate 2 (final): approve records approved_by / approved_at (and an optional posting time);
 * revise sends the item back to the designer.
 */
export async function applyApprovalDecision(
  db: Db,
  log: Logger,
  approvalId: string,
): Promise<ApprovalOutcome> {
  return db.tx(async (q) => {
    const found = await q.query(
      `select id::text, org_id::text, content_id::text, stage, channel, decision, note, decided_by,
              decided_at, scheduled_at, closed_at
         from public.approvals where id = $1 and decided_at is not null for update`,
      [approvalId],
    );
    const parsed = DecidedApproval.safeParse(found.rows[0]);
    if (!parsed.success) return 'ignored';
    const approval = parsed.data;
    if (approval.closed_at) return 'ignored';

    const gate = GATE_STATUS[approval.stage];
    // Lock the item so two channels deciding at once are serialized.
    const item = await q.query<{ status: string }>(
      'select status from public.content_items where id = $1 for update',
      [approval.content_id],
    );
    const close = async (): Promise<void> => {
      await q.query(
        `update public.approvals set closed_at = now() where content_id = $1 and closed_at is null`,
        [approval.content_id],
      );
    };
    if (item.rows[0]?.status !== gate) {
      await close();
      log.info(
        { approvalId, channel: approval.channel },
        'keputusan approval terlambat, diabaikan',
      );
      return 'ignored';
    }

    const actor = approval.decided_by ?? 'fahmi';
    const note: HumanNote = {
      by: actor,
      at: approval.decided_at.toISOString(),
      stage: approval.stage,
      decision: approval.decision,
      note: approval.note,
    };
    await q.query(
      `update public.content_items set human_notes = human_notes || $2::jsonb where id = $1`,
      [approval.content_id, JSON.stringify([note])],
    );

    let outcome: ApprovalOutcome;
    if (approval.decision === 'approve') {
      const to: ContentStatus = approval.stage === 'brief' ? 'briefed' : 'approved';
      await transition(q, approval.content_id, gate, to, actor, approval.note ?? undefined);
      if (approval.stage === 'brief') {
        // Design mode and image engine chosen with the idea approval (any channel).
        const options = parseDesignOptions(approval.note);
        await q.query(
          `update public.content_items
              set design_style = coalesce($2, design_style),
                  image_backend = coalesce($3, image_backend)
            where id = $1`,
          [approval.content_id, options.designStyle ?? null, options.imageBackend ?? null],
        );
      }
      if (approval.stage === 'final') {
        await q.query(
          `update public.content_items
              set approved_via = $2, approved_by = $3,
                  scheduled_at = coalesce($4, scheduled_at)
            where id = $1`,
          [
            approval.content_id,
            approval.channel,
            actor,
            // A time typed next to the approval (WhatsApp, Telegram) counts like the UI field.
            approval.scheduled_at ?? parseWibSchedule(approval.note, approval.decided_at),
          ],
        );
      }
      outcome = 'approved';
    } else if (approval.decision === 'revise') {
      const back = await transition(
        q,
        approval.content_id,
        gate,
        'revision_requested',
        actor,
        approval.note ?? 'Revisi diminta Fahmi',
      );
      // Human revisions win: gate 1 goes back to the strategist, gate 2 back to the designer.
      if (back?.status === 'revision_requested') {
        await transition(
          q,
          approval.content_id,
          'revision_requested',
          approval.stage === 'brief' ? 'idea' : 'briefed',
          actor,
        );
      }
      outcome = 'revision_requested';
    } else {
      await transition(q, approval.content_id, gate, 'rejected', actor, approval.note ?? undefined);
      outcome = 'rejected';
    }
    await close();
    await logContentEvent(q, {
      orgId: approval.org_id,
      actor,
      agentId: null,
      contentId: approval.content_id,
      type: outcome === 'approved' ? 'approved' : outcome === 'rejected' ? 'rejected' : 'revision',
      message: approval.note ?? undefined,
      payload: { channel: approval.channel, approval_id: approval.id, stage: approval.stage },
    });
    return outcome;
  });
}

/** Catch-up for decisions whose NOTIFY was missed (worker offline). */
export async function sweepApprovals(db: Db, log: Logger): Promise<void> {
  const pending = await db.query<{ id: string }>(
    `select id::text from public.approvals where decided_at is not null and closed_at is null limit 50`,
  );
  for (const row of pending.rows) await applyApprovalDecision(db, log, row.id);
}

/**
 * A designed item that QA kept rejecting goes to the final gate anyway: Fahmi sees the slides
 * and the last QA notes on WhatsApp and decides (approve, revise, or reject). Nothing is posted
 * without that decision.
 */
export async function escalateNeedsHuman(db: Db, log: Logger, orgId: string): Promise<number> {
  const stuck = await db.query<{ id: string }>(
    `select id::text from public.content_items
      where org_id = $1 and status = 'needs_human' and locked_by is null
        and cardinality(asset_urls) > 0
      order by updated_at limit 5`,
    [orgId],
  );
  let moved = 0;
  for (const row of stuck.rows) {
    // No note: the last QA notes stay in review_notes and appear in the approval message.
    const item = await transition(db, row.id, 'needs_human', 'qa_passed', 'gatekeeper');
    if (!item) continue;
    moved++;
    await logContentEvent(db, {
      orgId,
      actor: 'gatekeeper',
      agentId: null,
      contentId: row.id,
      type: 'handoff',
      message: 'QA belum lolos setelah beberapa putaran; diserahkan ke Fahmi di persetujuan final',
    });
    log.info({ contentId: row.id }, 'konten perlu Fahmi dikirim ke gerbang final');
  }
  return moved;
}
