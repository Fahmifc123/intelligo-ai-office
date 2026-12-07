import { ApprovalChannel, ApprovalDecision } from '@intelligo/shared';
import { z } from 'zod';
import type { Db, Queryable } from '../lib/db';
import type { Logger } from '../lib/log';
import { logContentEvent, transition } from './store';

const DecidedApproval = z.object({
  id: z.string(),
  org_id: z.string(),
  content_id: z.string(),
  channel: ApprovalChannel,
  decision: ApprovalDecision,
  note: z.string().nullable(),
  decided_by: z.string().nullable(),
  closed_at: z.date().nullable(),
});

/** Closes earlier rounds and opens a UI approval for the item. Returns the open channels. */
export async function openUiApproval(
  q: Queryable,
  orgId: string,
  contentId: string,
): Promise<void> {
  await q.query(
    `update public.approvals set closed_at = now() where content_id = $1 and closed_at is null`,
    [contentId],
  );
  await q.query(
    `insert into public.approvals (org_id, content_id, channel) values ($1, $2, 'ui')`,
    [orgId, contentId],
  );
}

export type ApprovalOutcome = 'approved' | 'revision_requested' | 'rejected' | 'ignored';

/**
 * Applies a decision recorded on one approval channel. The first decision wins: the content
 * row is locked, and once it has left awaiting_approval every other channel is closed and
 * later decisions are ignored. Nothing is ever approved without a recorded human decision.
 */
export async function applyApprovalDecision(
  db: Db,
  log: Logger,
  approvalId: string,
): Promise<ApprovalOutcome> {
  return db.tx(async (q) => {
    const found = await q.query(
      `select id::text, org_id::text, content_id::text, channel, decision, note, decided_by, closed_at
         from public.approvals where id = $1 and decided_at is not null for update`,
      [approvalId],
    );
    const parsed = DecidedApproval.safeParse(found.rows[0]);
    if (!parsed.success) return 'ignored';
    const approval = parsed.data;
    if (approval.closed_at) return 'ignored';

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
    if (item.rows[0]?.status !== 'awaiting_approval') {
      await close();
      log.info(
        { approvalId, channel: approval.channel },
        'keputusan approval terlambat, diabaikan',
      );
      return 'ignored';
    }

    const actor = approval.decided_by ?? 'fahmi';
    let outcome: ApprovalOutcome;
    if (approval.decision === 'approve') {
      await transition(
        q,
        approval.content_id,
        'awaiting_approval',
        'approved',
        actor,
        approval.note ?? undefined,
      );
      await q.query(`update public.content_items set approved_via = $2 where id = $1`, [
        approval.content_id,
        approval.channel,
      ]);
      outcome = 'approved';
    } else if (approval.decision === 'revise') {
      const back = await transition(
        q,
        approval.content_id,
        'awaiting_approval',
        'revision_requested',
        actor,
        approval.note ?? 'Revisi diminta Fahmi',
      );
      // A human revision redoes the design and the caption from the brief.
      if (back?.status === 'revision_requested') {
        await transition(q, approval.content_id, 'revision_requested', 'briefed', actor);
      }
      outcome = 'revision_requested';
    } else {
      await transition(
        q,
        approval.content_id,
        'awaiting_approval',
        'rejected',
        actor,
        approval.note ?? undefined,
      );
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
      payload: { channel: approval.channel, approval_id: approval.id },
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
