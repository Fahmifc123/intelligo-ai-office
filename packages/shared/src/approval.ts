import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { ApprovalDecision } from './content';

/* Server-only helpers for the content approval channels (Fase 10). Import from
   '@intelligo/shared/approval' (uses node:crypto). */

/** Email approval links and the reminder both use a 24 hour window (spec section 7). */
export const APPROVAL_TTL_MS = 24 * 3600_000;

/** One-time email token: 32 random bytes, sent only in the link. */
export function newApprovalToken(): string {
  return randomBytes(32).toString('base64url');
}

/** What is stored in approvals.token_hash: HMAC-SHA256 with APPROVAL_LINK_SECRET. */
export function hashApprovalToken(token: string, secret: string): string {
  return createHmac('sha256', secret).update(token, 'utf8').digest('hex');
}

/** Short random value that ties a Telegram button to one approval round. */
export function newNonce(): string {
  return randomBytes(6).toString('base64url');
}

/** Reply code for a WhatsApp approval round, e.g. "K7QX" (alphabet without look-alikes). */
export function newWaCode(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  return [...randomBytes(4)].map((byte) => alphabet[byte % alphabet.length]).join('');
}

/** Constant-time string comparison for secrets and nonces. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

const DECISION_CODES: Record<ApprovalDecision, string> = { approve: 'a', revise: 'r', reject: 'x' };
const CODE_DECISIONS: Record<string, ApprovalDecision> = { a: 'approve', r: 'revise', x: 'reject' };

/** Telegram callback_data (max 64 bytes): `<code>:<approval_id>:<nonce>`. */
export function buildCallbackData(
  decision: ApprovalDecision,
  approvalId: string,
  nonce: string,
): string {
  return `${DECISION_CODES[decision]}:${approvalId}:${nonce}`;
}

export function parseCallbackData(
  data: string,
): { decision: ApprovalDecision; approvalId: string; nonce: string } | null {
  const match = /^([arx]):([0-9a-f-]{36}):([\w-]{4,16})$/.exec(data);
  if (!match) return null;
  const decision = CODE_DECISIONS[match[1] ?? ''];
  if (!decision || !match[2] || !match[3]) return null;
  return { decision, approvalId: match[2], nonce: match[3] };
}
