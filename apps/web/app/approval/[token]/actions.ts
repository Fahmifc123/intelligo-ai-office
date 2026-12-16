'use server';

import { ApprovalDecision } from '@intelligo/shared';
import { hashApprovalToken } from '@intelligo/shared/approval';
import { z } from 'zod';
import { recordDecision } from '@/lib/approvals/record';
import { readServerEnv } from '@/lib/server-env';

const Input = z.object({
  token: z.string().min(20).max(100),
  decision: ApprovalDecision.exclude(['revise']),
});

export interface ConfirmState {
  status: 'idle' | 'done' | 'invalid';
  decision?: 'approve' | 'reject';
}

/** Confirms an email or WhatsApp approval link (POST). The token works once and expires after 24 hours. */
export async function confirmEmailDecision(
  _previous: ConfirmState,
  form: FormData,
): Promise<ConfirmState> {
  const parsed = Input.safeParse({ token: form.get('token'), decision: form.get('decision') });
  const secret = readServerEnv().APPROVAL_LINK_SECRET;
  if (!parsed.success || !secret) return { status: 'invalid' };
  const tokenHash = hashApprovalToken(parsed.data.token, secret);
  // The same signed-link page serves email and WhatsApp links; the hash matches one row only.
  let recorded = false;
  for (const channel of ['email', 'whatsapp'] as const) {
    recorded = await recordDecision({ tokenHash, channel }, parsed.data.decision, channel, null);
    if (recorded) break;
  }
  return recorded ? { status: 'done', decision: parsed.data.decision } : { status: 'invalid' };
}
