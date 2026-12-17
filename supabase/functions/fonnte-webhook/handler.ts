/*
 * Fonnte incoming-message webhook, runtime independent (Supabase Edge Function and tests).
 * Vercel's bot checkpoint blocks server-to-server calls on the Hobby plan, so Fonnte posts
 * here instead of /api/fonnte/webhook. Rules match the web route:
 * - in WA_GROUP_ID any member who mentions the bot may decide (owner decision, SPEC Fase 10);
 * - in a private chat only APPROVER_WA numbers may decide;
 * - everything else is ignored without a reply (the device is shared with other apps).
 * No imports: the Edge Function bundle must stand alone. Parsing mirrors
 * packages/shared/src/whatsapp.ts and is covered by the same cases in tests.
 */

export type Decision = 'approve' | 'revise' | 'reject';

export interface FonnteConfig {
  webhookSecret: string;
  token: string;
  groupId: string;
  approvers: string[];
  /** Extra ids (WhatsApp LIDs) that count as a mention of the bot. */
  botIds?: string[];
}

export interface OpenApproval {
  id: string;
  code: string;
}

export interface FonnteDeps {
  config: FonnteConfig;
  /** Open, undecided, unexpired WhatsApp approvals, newest first. */
  findOpen(): Promise<OpenApproval[]>;
  /** Records a decision on one open row; false when it was already decided or closed. */
  record(id: string, decision: Decision, decidedBy: string, note: string | null): Promise<boolean>;
  /** Asks the worker's strategist for fresh ideas (settings.ideas_requested_at). */
  requestIdeas(topic: string | null, requestedBy: string): Promise<boolean>;
  send(target: string, message: string): Promise<void>;
  log(fields: Record<string, unknown>): void;
}

export interface FonnteResult {
  status: number;
  body: Record<string, unknown>;
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const VERBS: Record<string, Decision> = {
  SETUJU: 'approve',
  SETUJUI: 'approve',
  APPROVE: 'approve',
  OK: 'approve',
  REVISI: 'revise',
  REVISE: 'revise',
  TOLAK: 'reject',
  REJECT: 'reject',
};
const REPLY: Record<Decision, string> = {
  approve: 'Disetujui',
  revise: 'Dikembalikan untuk revisi',
  reject: 'Ditolak',
};

export function normalizeWaNumber(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  let normalized: string;
  if (digits.startsWith('62')) normalized = digits;
  else if (digits.startsWith('0')) normalized = `62${digits.slice(1)}`;
  else if (digits.startsWith('8')) normalized = `62${digits}`;
  else return null;
  return /^628\d{7,12}$/.test(normalized) ? normalized : null;
}

export function isWaGroupId(value: string): boolean {
  return /^\d{10,30}@g\.us$/.test(value.trim());
}

export function parseApprovers(list: string | undefined): string[] {
  if (!list) return [];
  const numbers = list.split(',').map((entry) => normalizeWaNumber(entry));
  return [...new Set(numbers.filter((n): n is string => n !== null))];
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/[^\d+]/g, '');
  if (digits.length <= 8) return '****';
  return `${digits.slice(0, 4)}****${digits.slice(-4)}`;
}

/** Ids after "@" in a message; WhatsApp may use the bot's LID instead of its phone number. */
export function mentionIds(message: string): string[] {
  return [...message.matchAll(/@\+?(\d{8,20})/g)].map((m) => m[1] ?? '');
}

export function stripBotMention(
  message: string,
  botNumber: string,
  botIds: readonly string[] = [],
): string | null {
  const bot = normalizeWaNumber(botNumber);
  const hit = mentionIds(message).some(
    (id) => (bot !== null && normalizeWaNumber(id) === bot) || botIds.includes(id),
  );
  if (!hit) return null;
  return message
    .replace(/@\+?\d{8,20}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "IDE", "CARI IDE", or "IDE <topik>": asks for new content ideas. */
export function parseIdeaCommand(text: string): { topic: string | null } | null {
  const match = /^\s*(?:cari\s+)?ide(?:\s+baru)?\b\s*([\s\S]*)$/i.exec(text);
  if (!match) return null;
  const topic = (match[1] ?? '').trim().slice(0, 300);
  return { topic: topic || null };
}

export function parseWaCommand(
  text: string,
): { decision: Decision; code: string | null; note: string | null } | null {
  const words = /^\s*([A-Za-z]+)\b\s*([\s\S]*)$/.exec(text);
  if (!words?.[1]) return null;
  const decision = VERBS[words[1].toUpperCase()];
  if (!decision) return null;
  let rest = (words[2] ?? '').trim();
  let code: string | null = null;
  const first = /^([A-Za-z0-9]{4})(?=\s|$)/.exec(rest)?.[1];
  if (first && [...first.toUpperCase()].every((char) => CODE_ALPHABET.includes(char))) {
    code = first.toUpperCase();
    rest = rest.slice(first.length).trim();
  } else if (decision !== 'revise' && rest) {
    return null;
  }
  const note = rest.slice(0, 1000) || null;
  if (decision === 'revise' && !note) return null;
  return { decision, code, note };
}

function field(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
}

/** Constant-time comparison without node:crypto (works in Deno and Node). */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const OK: FonnteResult = { status: 200, body: { ok: true } };

export async function handleFonnte(
  method: string,
  secret: string,
  body: unknown,
  deps: FonnteDeps,
): Promise<FonnteResult> {
  const { config } = deps;
  if (method === 'GET') return OK;
  if (method !== 'POST') return { status: 405, body: { error: 'Metode tidak didukung.' } };
  if (
    !config.webhookSecret ||
    !config.token ||
    (!config.groupId && config.approvers.length === 0)
  ) {
    return { status: 503, body: { error: 'WhatsApp belum dikonfigurasi.' } };
  }
  if (!safeEqual(secret, config.webhookSecret)) {
    return { status: 401, body: { error: 'Secret tidak valid.' } };
  }
  if (!body || typeof body !== 'object') {
    deps.log({ step: 'unparsed' });
    return OK;
  }
  const record = body as Record<string, unknown>;
  const sender = field(record, 'sender');
  const member = field(record, 'member');
  const device = field(record, 'device');
  let text = (field(record, 'message') ?? '').slice(0, 4000);
  if (!sender) {
    deps.log({ step: 'unparsed', keys: Object.keys(record).slice(0, 20) });
    return OK;
  }

  const groupId = config.groupId.trim();
  const replyTo = groupId || config.approvers[0] || '';
  let author: string | null;
  let allowed: boolean;
  if (isWaGroupId(sender)) {
    const botIds = config.botIds ?? [];
    const mentioned = device ? stripBotMention(text, device, botIds) !== null : false;
    deps.log({
      step: 'group',
      ourGroup: sender === groupId,
      member: member ? maskPhone(member) : null,
      device: device ? maskPhone(device) : null,
      mentioned,
      // LIDs are not phone numbers; logged so WA_BOT_IDS can be set.
      lids: mentionIds(text).filter((id) => normalizeWaNumber(id) === null),
    });
    if (!groupId || sender !== groupId || !member || !device) return OK;
    const stripped = stripBotMention(text, device, botIds);
    if (stripped === null) return OK;
    text = stripped;
    // Group members may arrive as a LID rather than a phone number; any member may decide.
    const memberId = member.replace(/@.*$/, '').replace(/\D/g, '');
    author = normalizeWaNumber(memberId) ?? (memberId.length >= 8 ? memberId : null);
    allowed = author !== null;
  } else {
    deps.log({ step: 'private', sender: maskPhone(sender) });
    author = normalizeWaNumber(sender);
    allowed = author !== null && config.approvers.includes(author);
  }
  const idea = parseIdeaCommand(text);
  if (idea && author) {
    if (!allowed) {
      await deps.send(replyTo, 'Maaf, nomor ini tidak berhak meminta ide konten.');
      return OK;
    }
    const ok = await deps.requestIdeas(idea.topic, `whatsapp:${maskPhone(author)}`);
    deps.log({ step: 'ideas-requested', ok });
    await deps.send(
      replyTo,
      ok
        ? `Siap. Strategist mencari 3 sampai 5 ide baru${idea.topic ? ` tentang "${idea.topic}"` : ''}. Tiap ide dikirim ke sini untuk disetujui.`
        : 'Gagal mencatat permintaan ide. Coba lagi sebentar lagi.',
    );
    return OK;
  }
  const command = parseWaCommand(text);
  if (!command || !author) return OK;
  if (!allowed) {
    await deps.send(replyTo, 'Maaf, nomor ini tidak berhak menyetujui konten.');
    return OK;
  }

  const rows = await deps.findOpen();
  const target = command.code
    ? rows.find((row) => row.code === command.code)
    : rows.length === 1
      ? rows[0]
      : undefined;
  if (!target) {
    await deps.send(
      replyTo,
      command.code
        ? `Kode ${command.code} tidak berlaku: sudah diputuskan, kedaluwarsa, atau salah ketik.`
        : rows.length === 0
          ? 'Tidak ada konten yang menunggu persetujuan.'
          : `Ada ${rows.length} konten menunggu. Sertakan kodenya, misalnya SETUJU ${rows[0]?.code ?? 'K7QX'}.`,
    );
    return OK;
  }
  const recorded = await deps.record(
    target.id,
    command.decision,
    `whatsapp:${maskPhone(author)}`,
    command.note,
  );
  deps.log({ step: 'decided', recorded, decision: command.decision });
  await deps.send(
    replyTo,
    recorded
      ? `${REPLY[command.decision]} (kode ${target.code}). Keputusan tercatat.`
      : `Kode ${target.code} sudah diputuskan.`,
  );
  return OK;
}
