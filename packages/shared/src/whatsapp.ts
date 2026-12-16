import { z } from 'zod';
import type { ApprovalDecision } from './content';

/* WhatsApp (Fonnte) approval channel helpers, shared by the worker and the web webhook.
   Import from '@intelligo/shared/whatsapp'. */

/** Alphabet for reply codes: no 0/O or 1/I/L, so a code typed on a phone is unambiguous. */
export const WA_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const WA_CODE_LENGTH = 4;

/**
 * Normalizes an Indonesian WhatsApp number to the 62... form Fonnte uses
 * ("0812-3456 9950", "+62 812..." and "62812..." all become "6281234569950").
 * Returns null for anything that is not a plausible mobile number.
 */
export function normalizeWaNumber(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  let normalized: string;
  if (digits.startsWith('62')) normalized = digits;
  else if (digits.startsWith('0')) normalized = `62${digits.slice(1)}`;
  else if (digits.startsWith('8')) normalized = `62${digits}`;
  else return null;
  return /^628\d{7,12}$/.test(normalized) ? normalized : null;
}

export interface WaCommand {
  decision: ApprovalDecision;
  code: string;
  note: string | null;
}

const VERBS: Record<string, ApprovalDecision> = {
  SETUJU: 'approve',
  SETUJUI: 'approve',
  APPROVE: 'approve',
  OK: 'approve',
  REVISI: 'revise',
  REVISE: 'revise',
  TOLAK: 'reject',
  REJECT: 'reject',
};

/**
 * Parses a reply such as "SETUJU K7QX", "revisi k7qx judul kurang jelas" or "TOLAK K7QX".
 * A revision needs a note; anything else returns null and is ignored.
 */
export function parseWaCommand(text: string): WaCommand | null {
  const match = /^\s*([A-Za-z]+)\s+([A-Za-z0-9]{4})\b\s*([\s\S]*)$/.exec(text);
  if (!match?.[1] || !match[2]) return null;
  const decision = VERBS[match[1].toUpperCase()];
  if (!decision) return null;
  const code = match[2].toUpperCase();
  if (![...code].every((char) => WA_CODE_ALPHABET.includes(char))) return null;
  const note = (match[3] ?? '').trim().slice(0, 1000) || null;
  if (decision === 'revise' && !note) return null;
  return { decision, code, note };
}

/** Incoming-message webhook body from Fonnte (JSON). Extra fields are ignored. */
export const FonnteIncoming = z.object({
  sender: z.union([z.string(), z.number()]).transform(String),
  message: z.string().max(4000).default(''),
});
export type FonnteIncoming = z.infer<typeof FonnteIncoming>;

/** Response of POST /send. Fonnte answers HTTP 200 with status false on errors. */
export const FonnteSendResponse = z
  .object({ status: z.boolean(), reason: z.string().optional(), detail: z.string().optional() })
  .passthrough();

/** Help text appended to every approval message. */
export function waReplyHelp(code: string, stage: 'brief' | 'final'): string {
  return [
    `Balas pesan ini dengan:`,
    `SETUJU ${code}`,
    `REVISI ${code} <catatan revisi>`,
    `TOLAK ${code}`,
    stage === 'brief'
      ? 'Produksi baru dimulai setelah Anda setuju.'
      : 'Tidak ada yang tayang sebelum Anda setuju.',
  ].join('\n');
}
