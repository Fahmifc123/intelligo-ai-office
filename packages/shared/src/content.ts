import { z } from 'zod';

/* ---------- Instagram content pipeline (Fase 10) ---------- */

/** Mirrors the Postgres enum `content_status`. */
export const CONTENT_STATUSES = [
  'idea',
  'awaiting_brief_approval',
  'briefed',
  'designed',
  'captioned',
  'qa_passed',
  'awaiting_approval',
  'approved',
  'scheduled',
  'posted',
  'revision_requested',
  'rejected',
  'needs_human',
  'failed',
] as const;
export const ContentStatus = z.enum(CONTENT_STATUSES);
export type ContentStatus = z.infer<typeof ContentStatus>;

/**
 * Allowed status changes. The database function `transition_status` enforces the same table
 * (supabase/migrations/*_content_pipeline.sql); keep both in sync.
 */
export const CONTENT_TRANSITIONS: Readonly<Record<ContentStatus, readonly ContentStatus[]>> = {
  // needs_human: a stage that keeps failing after its retries hands the item to Fahmi.
  idea: ['awaiting_brief_approval', 'rejected', 'needs_human'],
  // Gate 1: a human approves the brief before any production work starts.
  awaiting_brief_approval: ['briefed', 'revision_requested', 'rejected'],
  briefed: ['designed', 'revision_requested', 'rejected', 'needs_human'],
  designed: ['captioned', 'revision_requested', 'rejected', 'needs_human'],
  captioned: ['qa_passed', 'revision_requested', 'rejected', 'needs_human'],
  qa_passed: ['awaiting_approval'],
  awaiting_approval: ['approved', 'revision_requested', 'rejected'],
  approved: ['scheduled', 'posted', 'failed'],
  scheduled: ['posted', 'failed'],
  posted: [],
  // A revision goes back to the stage that has to redo its work.
  revision_requested: ['idea', 'briefed', 'designed', 'needs_human'],
  rejected: [],
  needs_human: ['idea', 'briefed', 'designed', 'rejected'],
  failed: ['approved', 'rejected'],
};

/** After this many revision rounds the item goes to `needs_human` instead (spec section 4). */
export const MAX_CONTENT_REVISIONS = 3;

export function canTransitionContent(from: ContentStatus, to: ContentStatus): boolean {
  return CONTENT_TRANSITIONS[from].includes(to);
}

/** Statuses the kanban shows as columns, in pipeline order. */
export const CONTENT_BOARD_COLUMNS: readonly ContentStatus[] = [
  'idea',
  'awaiting_brief_approval',
  'briefed',
  'designed',
  'captioned',
  'qa_passed',
  'awaiting_approval',
  'approved',
  'scheduled',
  'posted',
];

export const CONTENT_STATUS_LABELS: Record<ContentStatus, string> = {
  idea: 'Ide',
  awaiting_brief_approval: 'Menunggu persetujuan ide',
  briefed: 'Brief',
  designed: 'Desain',
  captioned: 'Caption',
  qa_passed: 'Lolos QA',
  awaiting_approval: 'Menunggu persetujuan final',
  approved: 'Disetujui',
  scheduled: 'Terjadwal',
  posted: 'Tayang',
  revision_requested: 'Revisi',
  rejected: 'Ditolak',
  needs_human: 'Perlu Fahmi',
  failed: 'Gagal',
};

export const CONTENT_PILLARS = [
  'bootcamp',
  'private_course',
  'tips',
  'testimoni',
  'jadwal',
] as const;
export const ContentPillar = z.enum(CONTENT_PILLARS);
export type ContentPillar = z.infer<typeof ContentPillar>;

export const CONTENT_FORMATS = ['poster', 'carousel', 'reel'] as const;
export const ContentFormat = z.enum(CONTENT_FORMATS);
export type ContentFormat = z.infer<typeof ContentFormat>;

/** Pipeline roles (spec section 3) and the office agent that plays each role. */
export const CONTENT_ROLES = [
  'scout',
  'strategist',
  'designer',
  'copywriter',
  'reviewer',
  'gatekeeper',
  'publisher',
] as const;
export const ContentRole = z.enum(CONTENT_ROLES);
export type ContentRole = z.infer<typeof ContentRole>;

export const CONTENT_ROLE_AGENTS: Record<ContentRole, string | null> = {
  scout: 'scout',
  strategist: 'socmed',
  designer: 'designer',
  copywriter: 'writer',
  reviewer: 'qa',
  // The Approval Desk is a piece of furniture in the office, not a character.
  gatekeeper: null,
  publisher: 'publisher',
};

/** Status each role picks work from, and the status it hands over to. */
export const CONTENT_ROLE_STAGES: Partial<
  Record<ContentRole, { from: ContentStatus; to: ContentStatus }>
> = {
  strategist: { from: 'idea', to: 'awaiting_brief_approval' },
  designer: { from: 'briefed', to: 'designed' },
  copywriter: { from: 'designed', to: 'captioned' },
  reviewer: { from: 'captioned', to: 'qa_passed' },
  gatekeeper: { from: 'qa_passed', to: 'awaiting_approval' },
  publisher: { from: 'approved', to: 'posted' },
};

const Timestamp = z
  .union([z.string(), z.date()])
  .transform((v) => (v instanceof Date ? v : new Date(v)));
const NullableTimestamp = Timestamp.nullable();
const NumericLike = z.union([z.number(), z.string()]).pipe(z.coerce.number());

export const ContentBrief = z.object({
  hooks: z.array(z.string().min(1).max(200)).min(1).max(3),
  angle: z.string().min(1).max(500),
  slides: z
    .array(z.object({ heading: z.string().min(1).max(80), body: z.string().max(240).default('') }))
    .min(1)
    .max(10),
  cta: z.string().min(1).max(200),
  /** Small line on the cover; the content title is used when empty. */
  subtitle: z.string().max(240).optional(),
});
export type ContentBrief = z.infer<typeof ContentBrief>;

/**
 * Slides a revision note points at, written as "slide 1,3 ..." (also "slide 2-4" or
 * "slide 1 dan 3") at the start of the note, from the dashboard or WhatsApp. Numbers start at 1.
 */
export function parseSlideTargets(note: string): { slides: number[]; rest: string } {
  const match = /^\s*slides?\s+((?:\d+\s*(?:-\s*\d+)?\s*(?:,|dan|&)?\s*)+)(.*)$/is.exec(note);
  if (!match) return { slides: [], rest: note.trim() };
  const slides = new Set<number>();
  for (const part of (match[1] ?? '').split(/,|dan|&/i)) {
    const range = /(\d+)\s*(?:-\s*(\d+))?/.exec(part);
    if (!range) continue;
    const from = Number(range[1]);
    const to = range[2] ? Number(range[2]) : from;
    for (let n = Math.min(from, to); n <= Math.max(from, to) && n <= 10; n++) {
      if (n >= 1) slides.add(n);
    }
  }
  return {
    slides: [...slides].sort((a, b) => a - b),
    rest: (match[2] ?? '').replace(/^[\s:;.-]+/, '').trim(),
  };
}

/** One human decision or note on a campaign (who, when, which gate, what). */
export const HumanNote = z.object({
  by: z.string(),
  at: z.string(),
  stage: z.enum(['brief', 'final']),
  decision: z.enum(['approve', 'revise', 'reject', 'schedule']),
  note: z.string().nullable(),
});
export type HumanNote = z.infer<typeof HumanNote>;

/** Design mode: AI illustrations under template text, or the typography-only editorial layout. */
export const DesignStyle = z.enum(['illustrated', 'text_first']);
export type DesignStyle = z.infer<typeof DesignStyle>;
/** Image engine: Codex CLI on the ChatGPT subscription, or the OpenAI Images API (key). */
export const ImageBackend = z.enum(['codex', 'openai']);
export type ImageBackend = z.infer<typeof ImageBackend>;
export const IMAGE_BACKEND_LABELS: Record<ImageBackend, string> = {
  codex: 'Codex (langganan ChatGPT)',
  openai: 'OpenAI API key',
};

/**
 * Design options written next to an idea approval, e.g. "SETUJU K7QX text-first api".
 * Unknown words are ignored; a missing option keeps the item's current value.
 */
export function parseDesignOptions(note: string | null | undefined): {
  designStyle?: DesignStyle;
  imageBackend?: ImageBackend;
} {
  const text = ` ${(note ?? '').toLowerCase()} `;
  const out: { designStyle?: DesignStyle; imageBackend?: ImageBackend } = {};
  if (/[\s,](text[-_ ]?first|teks|text)[\s,.]/.test(text)) out.designStyle = 'text_first';
  else if (/[\s,](normal|ilustrasi|illustrated|karakter)[\s,.]/.test(text))
    out.designStyle = 'illustrated';
  if (/[\s,](api[-_ ]?key|apikey|api|openai)[\s,.]/.test(text)) out.imageBackend = 'openai';
  else if (/[\s,]codex[\s,.]/.test(text)) out.imageBackend = 'codex';
  return out;
}

/**
 * Posting time written next to a final approval, read as WIB (UTC+7): "20/12 19:00",
 * "20/12/2026 19.00", "2026-12-20 19:00", or "besok 19:00". Returns null when absent or
 * not in the future relative to now.
 */
export function parseWibSchedule(note: string | null | undefined, now = new Date()): Date | null {
  const text = (note ?? '').toLowerCase();
  const time = /(?:jam\s*)?(\d{1,2})[:.](\d{2})/.exec(text);
  if (!time) return null;
  const hour = Number(time[1]);
  const minute = Number(time[2]);
  if (hour > 23 || minute > 59) return null;
  const wibNow = new Date(now.getTime() + 7 * 3600_000);
  let year = wibNow.getUTCFullYear();
  let month = wibNow.getUTCMonth() + 1;
  let day = wibNow.getUTCDate();
  const iso = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  const dmy = /(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?/.exec(
    text.replace(iso?.[0] ?? '\u0000', ' '),
  );
  if (iso) {
    [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  } else if (dmy) {
    day = Number(dmy[1]);
    month = Number(dmy[2]);
    if (dmy[3]) year = Number(dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3]);
  } else if (/\bbesok\b/.test(text)) {
    const tomorrow = new Date(Date.UTC(year, month - 1, day + 1));
    [year, month, day] = [
      tomorrow.getUTCFullYear(),
      tomorrow.getUTCMonth() + 1,
      tomorrow.getUTCDate(),
    ];
  } else if (!/\b(hari ini|nanti)\b/.test(text)) {
    return null;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  const at = new Date(Date.UTC(year, month - 1, day, hour - 7, minute));
  return at.getTime() > now.getTime() ? at : null;
}

export const DESIGN_STYLE_LABELS: Record<DesignStyle, string> = {
  illustrated: 'Ilustrasi',
  text_first: 'Text-first (Catatan Mentor)',
};

export const ContentItemRow = z.object({
  id: z.guid(),
  org_id: z.guid(),
  title: z.string(),
  pillar: ContentPillar.nullable(),
  format: ContentFormat,
  status: ContentStatus,
  idea: z.unknown().nullable(),
  brief: z.unknown().nullable(),
  /** Slide texts and colors written by the designer (checked by the QA reviewer). */
  design: z.unknown().nullable().default(null),
  class_id: z.guid().nullable(),
  caption: z.string().nullable(),
  hashtags: z.array(z.string()).nullable(),
  asset_urls: z.array(z.string()),
  platform_targets: z.array(z.string()),
  scheduled_at: NullableTimestamp,
  approved_at: NullableTimestamp,
  approved_via: z.enum(['telegram', 'email', 'ui', 'whatsapp']).nullable(),
  post_ids: z.record(z.string(), z.unknown()).nullable(),
  tebar_accounts: z.array(z.string()).default([]),
  human_notes: z.array(HumanNote).default([]),
  approved_by: z.string().nullable().default(null),
  design_style: DesignStyle.default('illustrated'),
  image_backend: ImageBackend.nullable().default(null),
  /** Slug of a real photo in brand/speakers, placed on the cover as-is. */
  speaker_photo: z.string().nullable().default(null),
  review_notes: z.string().nullable(),
  revision_count: z.number().int().nonnegative(),
  attempts: z.number().int().nonnegative(),
  retry_at: NullableTimestamp,
  locked_by: z.string().nullable(),
  locked_at: NullableTimestamp,
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type ContentItemRow = z.infer<typeof ContentItemRow>;

export const ClassScheduleRow = z.object({
  id: z.guid(),
  org_id: z.guid(),
  nama_kelas: z.string(),
  tanggal_mulai: z.union([z.string(), z.date()]).nullable(),
  jadwal: z.string().nullable(),
  harga_normal: NumericLike.nullable(),
  promo: z.string().nullable(),
  mentor: z.string().nullable(),
  link_daftar: z.string().nullable(),
  aktif: z.boolean(),
});
export type ClassScheduleRow = z.infer<typeof ClassScheduleRow>;

export const ContentEventType = z.enum([
  'claimed',
  'progress',
  'handoff',
  'transition',
  'error',
  'approved',
  'revision',
  'rejected',
  'posted',
  'would_post',
  'notified',
]);
export type ContentEventType = z.infer<typeof ContentEventType>;

export const ContentEventRow = z.object({
  id: NumericLike,
  org_id: z.guid(),
  actor: z.string(),
  agent_id: z.string().nullable(),
  content_id: z.guid().nullable(),
  type: ContentEventType,
  message: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()).nullable(),
  created_at: Timestamp,
});
export type ContentEventRow = z.infer<typeof ContentEventRow>;

export const ApprovalChannel = z.enum(['telegram', 'email', 'ui', 'whatsapp']);
export type ApprovalChannel = z.infer<typeof ApprovalChannel>;
export const ApprovalDecision = z.enum(['approve', 'revise', 'reject']);
export type ApprovalDecision = z.infer<typeof ApprovalDecision>;

export const ApprovalStage = z.enum(['brief', 'final']);
export type ApprovalStage = z.infer<typeof ApprovalStage>;

export const ApprovalRow = z.object({
  id: z.guid(),
  stage: ApprovalStage,
  org_id: z.guid(),
  content_id: z.guid(),
  channel: ApprovalChannel,
  decision: ApprovalDecision.nullable(),
  note: z.string().nullable(),
  decided_at: NullableTimestamp,
  closed_at: NullableTimestamp,
  expires_at: NullableTimestamp,
  created_at: Timestamp,
});
export type ApprovalRow = z.infer<typeof ApprovalRow>;
