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

/** WhatsApp group id as Fonnte uses it, e.g. 120363415200149378@g.us. */
export function isWaGroupId(value: string): boolean {
  return /^\d{10,30}@g\.us$/.test(value.trim());
}

/** APPROVER_WA may hold several numbers separated by commas; invalid entries are dropped. */
export function parseApprovers(list: string | undefined): string[] {
  if (!list) return [];
  const numbers = list.split(',').map((entry) => normalizeWaNumber(entry));
  return [...new Set(numbers.filter((n): n is string => n !== null))];
}

/**
 * Removes the mention of the bot number ("@6281234569950") from a group message.
 * Returns null when the bot is not mentioned, so ordinary group chatter is ignored.
 */
export function stripBotMention(message: string, botNumber: string): string | null {
  const bot = normalizeWaNumber(botNumber);
  if (!bot) return null;
  const mentions = [...message.matchAll(/@\+?(\d{8,15})/g)];
  if (!mentions.some((m) => normalizeWaNumber(m[1] ?? '') === bot)) return null;
  // Other mentions are dropped too, so "@bot @teman setuju" still reads as "setuju".
  return message
    .replace(/@\+?\d{8,15}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface WaCommand {
  decision: ApprovalDecision;
  /** Null when the reply has no code; allowed only while exactly one approval is open. */
  code: string | null;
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
 * Parses a reply such as "SETUJU K7QX", "revisi k7qx judul kurang jelas", "TOLAK K7QX" or,
 * without a code, "setuju". A revision needs a note; anything else returns null and is ignored.
 */
export function parseWaCommand(text: string): WaCommand | null {
  const words = /^\s*([A-Za-z]+)\b\s*([\s\S]*)$/.exec(text);
  if (!words?.[1]) return null;
  const decision = VERBS[words[1].toUpperCase()];
  if (!decision) return null;
  let rest = (words[2] ?? '').trim();
  let code: string | null = null;
  const first = /^([A-Za-z0-9]{4})(?=\s|$)/.exec(rest)?.[1];
  if (first && [...first.toUpperCase()].every((char) => WA_CODE_ALPHABET.includes(char))) {
    code = first.toUpperCase();
    rest = rest.slice(first.length).trim();
  } else if (decision !== 'revise' && rest) {
    // "SETUJU K0OX" or "setuju dong": not a clean command.
    return null;
  }
  const note = rest.slice(0, 1000) || null;
  if (decision === 'revise' && !note) return null;
  return { decision, code, note };
}

/** Incoming-message webhook body from Fonnte (JSON). Extra fields are ignored. */
export const FonnteIncoming = z.object({
  /** Number of the writer, or the group id for group messages. */
  sender: z.union([z.string(), z.number()]).transform(String),
  message: z.string().max(4000).default(''),
  /** Group messages: number of the member who wrote. */
  member: z.union([z.string(), z.number()]).transform(String).optional(),
  /** Number of the Fonnte device (the bot). */
  device: z.union([z.string(), z.number()]).transform(String).optional(),
});
export type FonnteIncoming = z.infer<typeof FonnteIncoming>;

/** Response of POST /send. Fonnte answers HTTP 200 with status false on errors. */
export const FonnteSendResponse = z
  .object({ status: z.boolean(), reason: z.string().optional(), detail: z.string().optional() })
  .passthrough();

/** Help text appended to every approval message. */
export function waReplyHelp(code: string, stage: 'brief' | 'final', group = false): string {
  const prefix = group ? '@<nomor bot> ' : '';
  return [
    group ? 'Mention nomor bot lalu balas:' : 'Balas pesan ini dengan:',
    `${prefix}SETUJU ${code}`,
    ...(stage === 'brief'
      ? [
          `Pilih desain dan mesin gambar (opsional), contoh: ${prefix}SETUJU ${code} text-first codex`,
          'Desain: normal atau text-first. Gambar: codex atau api.',
        ]
      : [`Jadwal tayang (opsional, WIB), contoh: ${prefix}SETUJU ${code} 20/12 19:00`]),
    `${prefix}REVISI ${code} <catatan revisi>`,
    ...(stage === 'final'
      ? [
          `Revisi slide tertentu, contoh: ${prefix}REVISI ${code} slide 1,3 rapikan kalimat dan tambah gambar`,
        ]
      : []),
    `${prefix}TOLAK ${code}`,
    stage === 'brief'
      ? 'Produksi baru dimulai setelah disetujui.'
      : 'Tidak ada yang tayang sebelum disetujui.',
  ].join('\n');
}
