import 'server-only';
import type { ApprovalChannel, ApprovalDecision } from '@intelligo/shared';
import { getAdminSupabase } from '@/lib/supabase/admin';

/**
 * Records a decision on one open approval channel. The update only matches an undecided, open,
 * unexpired row, so a decision is recorded at most once. The worker then applies it (the
 * first decision on any channel wins).
 */
export async function recordDecision(
  match: { id?: string; tokenHash?: string; channel: ApprovalChannel },
  decision: ApprovalDecision,
  decidedBy: string,
  note: string | null,
): Promise<boolean> {
  let query = getAdminSupabase()
    .from('approvals')
    .update({ decision, note, decided_by: decidedBy, decided_at: new Date().toISOString() })
    .eq('channel', match.channel)
    .is('decided_at', null)
    .is('closed_at', null)
    .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
  if (match.id) query = query.eq('id', match.id);
  if (match.tokenHash) query = query.eq('token_hash', match.tokenHash);
  if (!match.id && !match.tokenHash) return false;
  const { data, error } = await query.select('id');
  return !error && (data?.length ?? 0) > 0;
}
