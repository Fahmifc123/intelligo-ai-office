'use server';

import { ContentFormat, ContentPillar, DesignStyle } from '@intelligo/shared';
import { z } from 'zod';
import { authorize } from '@/lib/auth';
import { getAdminSupabase } from '@/lib/supabase/admin';
import { runAction, UserError, type ActionResult } from './result';

/* Content pipeline (Fase 10). The web app only records intents (new idea, a decision, a pause);
   the worker moves items through the pipeline and applies decisions. */

const NewIdea = z.object({
  title: z.string().trim().min(3, 'Judul ide minimal 3 karakter.').max(200),
  pillar: ContentPillar,
  format: ContentFormat.exclude(['reel']),
  classId: z.guid().nullable(),
  designStyle: DesignStyle.default('illustrated'),
  /** File slug in brand/speakers on the worker (real photo, used as-is). */
  speakerPhoto: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]{1,64}$/, 'Nama foto pembicara hanya huruf kecil, angka, dan tanda minus.')
    .nullable()
    .default(null),
});

export async function addContentIdea(
  input: z.input<typeof NewIdea>,
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const viewer = await authorize(['owner', 'staff']);
    const parsed = NewIdea.safeParse(input);
    if (!parsed.success) throw new UserError(parsed.error.issues[0]?.message ?? 'Ide tidak valid.');
    const { data, error } = await getAdminSupabase()
      .from('content_items')
      .insert({
        org_id: viewer.orgId,
        title: parsed.data.title,
        pillar: parsed.data.pillar,
        format: parsed.data.format,
        class_id: parsed.data.classId,
        speaker_photo: parsed.data.speakerPhoto,
        design_style: parsed.data.designStyle,
        idea: { source: 'manual', requested_by: viewer.role },
      })
      .select('id')
      .single();
    if (error || !data) throw new UserError('Gagal menyimpan ide.');
    return { id: String(data.id) };
  });
}

/** datetime-local from the form, interpreted as WIB (Asia/Jakarta, UTC+7). */
const WibDateTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'Format jadwal tidak valid.')
  .transform((v) => new Date(`${v}:00+07:00`));

const Decision = z
  .object({
    contentId: z.guid(),
    decision: z.enum(['approve', 'revise', 'reject']),
    note: z.string().trim().max(1000).optional(),
    scheduledAt: WibDateTime.optional(),
  })
  .refine((d) => d.decision !== 'revise' || (d.note ?? '').length >= 3, {
    message: 'Tulis catatan revisi minimal 3 karakter.',
  });

const GATE_STAGE: Record<string, 'brief' | 'final'> = {
  awaiting_brief_approval: 'brief',
  awaiting_approval: 'final',
};

const approverName = (email: string): string => email.split('@')[0] || 'owner';

/**
 * Records Fahmi's decision on the UI channel of the item's current gate (idea or final). The
 * worker applies it: the first decision on any channel (UI, Telegram, email) wins and the
 * other channels are closed. A final approval may carry the posting time.
 */
export async function decideContent(input: z.input<typeof Decision>): Promise<ActionResult> {
  return runAction(async () => {
    const viewer = await authorize(['owner']);
    const parsed = Decision.safeParse(input);
    if (!parsed.success)
      throw new UserError(parsed.error.issues[0]?.message ?? 'Keputusan tidak valid.');
    const admin = getAdminSupabase();
    const { data: item } = await admin
      .from('content_items')
      .select('status')
      .eq('id', parsed.data.contentId)
      .eq('org_id', viewer.orgId)
      .maybeSingle();
    if (!item) throw new UserError('Konten tidak ditemukan.');
    const stage = GATE_STAGE[String(item.status)];
    if (!stage) throw new UserError('Konten ini sudah diputuskan.');
    if (parsed.data.scheduledAt && stage !== 'final')
      throw new UserError('Jadwal tayang diisi saat persetujuan final.');
    const { data, error } = await admin
      .from('approvals')
      .update({
        decision: parsed.data.decision,
        note: parsed.data.note || null,
        decided_by: approverName(viewer.email),
        decided_at: new Date().toISOString(),
        scheduled_at: parsed.data.scheduledAt?.toISOString() ?? null,
      })
      .eq('content_id', parsed.data.contentId)
      .eq('channel', 'ui')
      .eq('stage', stage)
      .is('closed_at', null)
      .is('decided_at', null)
      .select('id');
    if (error) throw new UserError('Gagal menyimpan keputusan.');
    if (!data || data.length === 0) throw new UserError('Konten ini sudah diputuskan.');
    return undefined;
  });
}

const Reschedule = z.object({ contentId: z.guid(), scheduledAt: WibDateTime });

/** "Ubah jadwal" for content that is approved but not posted yet. Logged as a human note. */
export async function rescheduleContent(input: z.input<typeof Reschedule>): Promise<ActionResult> {
  return runAction(async () => {
    const viewer = await authorize(['owner']);
    const parsed = Reschedule.safeParse(input);
    if (!parsed.success)
      throw new UserError(parsed.error.issues[0]?.message ?? 'Jadwal tidak valid.');
    if (parsed.data.scheduledAt.getTime() < Date.now() - 60_000)
      throw new UserError('Jadwal tayang tidak boleh di masa lalu.');
    const admin = getAdminSupabase();
    const { data: item } = await admin
      .from('content_items')
      .select('status, human_notes, post_ids')
      .eq('id', parsed.data.contentId)
      .eq('org_id', viewer.orgId)
      .maybeSingle();
    if (!item || !['approved', 'scheduled'].includes(String(item.status)))
      throw new UserError('Jadwal hanya bisa diubah untuk konten yang disetujui dan belum tayang.');
    const tebarPost = z
      .object({ tebar: z.object({ post_id: z.string() }) })
      .safeParse(item.post_ids);
    if (tebarPost.success) {
      throw new UserError('Konten sudah dijadwalkan di Tebar. Ubah jadwalnya langsung di Tebar.');
    }
    const when = parsed.data.scheduledAt.toISOString();
    const notes = Array.isArray(item.human_notes) ? item.human_notes : [];
    const { error } = await admin
      .from('content_items')
      .update({
        scheduled_at: when,
        // A scheduled item is not claimed before its time (see transition_status).
        ...(item.status === 'scheduled' ? { retry_at: when } : {}),
        human_notes: [
          ...notes,
          {
            by: approverName(viewer.email),
            at: new Date().toISOString(),
            stage: 'final',
            decision: 'schedule',
            note: `Jadwal tayang ${when}`,
          },
        ],
      })
      .eq('id', parsed.data.contentId)
      .in('status', ['approved', 'scheduled']);
    if (error) throw new UserError('Gagal mengubah jadwal.');
    return undefined;
  });
}

const Retry = z.object({ contentId: z.guid() });

/** Failed post: back to approved so the publisher tries again. Needs Fahmi: back to the brief. */
export async function retryContent(input: z.input<typeof Retry>): Promise<ActionResult> {
  return runAction(async () => {
    const viewer = await authorize(['owner']);
    const parsed = Retry.safeParse(input);
    if (!parsed.success) throw new UserError('Konten tidak valid.');
    const admin = getAdminSupabase();
    const { data: item } = await admin
      .from('content_items')
      .select('status')
      .eq('id', parsed.data.contentId)
      .eq('org_id', viewer.orgId)
      .maybeSingle();
    const from = z.enum(['failed', 'needs_human']).safeParse(item?.status);
    if (!from.success)
      throw new UserError('Hanya konten gagal atau yang perlu Fahmi yang bisa diulang.');
    const { error } = await admin.rpc('transition_status', {
      p_id: parsed.data.contentId,
      p_from: from.data,
      p_to: from.data === 'failed' ? 'approved' : 'briefed',
      p_actor: viewer.email.split('@')[0] ?? 'owner',
      p_note: 'Diulang dari Papan Konten',
    });
    if (error) throw new UserError('Gagal mengulang konten.');
    return undefined;
  });
}

/** Needs Fahmi: skip further QA rounds and open the final gate (WhatsApp with the slides). */
export async function sendToFinalGate(input: z.input<typeof Retry>): Promise<ActionResult> {
  return runAction(async () => {
    const viewer = await authorize(['owner']);
    const parsed = Retry.safeParse(input);
    if (!parsed.success) throw new UserError('Konten tidak valid.');
    const admin = getAdminSupabase();
    const { data: item } = await admin
      .from('content_items')
      .select('status, asset_urls')
      .eq('id', parsed.data.contentId)
      .eq('org_id', viewer.orgId)
      .maybeSingle();
    if (item?.status !== 'needs_human')
      throw new UserError('Hanya konten yang perlu Fahmi yang bisa dikirim ke persetujuan final.');
    if (!Array.isArray(item.asset_urls) || item.asset_urls.length === 0)
      throw new UserError('Konten ini belum punya desain. Kembalikan ke brief dulu.');
    const { error } = await admin.rpc('transition_status', {
      p_id: parsed.data.contentId,
      p_from: 'needs_human',
      p_to: 'qa_passed',
      p_actor: viewer.email.split('@')[0] ?? 'owner',
      p_note: 'Dikirim ke persetujuan final oleh pemilik (lewati QA)',
    });
    if (error) throw new UserError('Gagal mengirim ke persetujuan final.');
    return undefined;
  });
}

/** "Pause semua agen": workers stop claiming new content work until it is switched off. */
export async function setContentPaused(paused: boolean): Promise<ActionResult> {
  return runAction(async () => {
    const viewer = await authorize(['owner']);
    const { error } = await getAdminSupabase()
      .from('settings')
      .update({ content_paused: z.boolean().parse(paused) })
      .eq('org_id', viewer.orgId);
    if (error) throw new UserError('Gagal mengubah status pause.');
    return undefined;
  });
}

const IdeaRequest = z.object({
  topic: z.string().trim().max(300, 'Topik maksimal 300 karakter.').optional(),
});

/**
 * "Cari ide baru": records a request in settings; the worker's strategist writes 3 to 5 ideas
 * on its next sweep and each waits at the idea gate. The web app never runs the model itself.
 */
export async function requestContentIdeas(
  input: z.input<typeof IdeaRequest>,
): Promise<ActionResult> {
  return runAction(async () => {
    const viewer = await authorize(['owner', 'staff']);
    const parsed = IdeaRequest.safeParse(input);
    if (!parsed.success)
      throw new UserError(parsed.error.issues[0]?.message ?? 'Topik tidak valid.');
    const { error } = await getAdminSupabase()
      .from('settings')
      .update({
        ideas_requested_at: new Date().toISOString(),
        ideas_request_topic: parsed.data.topic || null,
        ideas_requested_by: approverName(viewer.email),
      })
      .eq('org_id', viewer.orgId);
    if (error) throw new UserError('Gagal mengirim permintaan ide.');
    return undefined;
  });
}

const DeleteContent = z.object({ contentId: z.guid() });

/** Owner removes an item for good (with its approvals and events); not while an agent works on it. */
export async function deleteContent(input: z.input<typeof DeleteContent>): Promise<ActionResult> {
  return runAction(async () => {
    const viewer = await authorize(['owner']);
    const parsed = DeleteContent.safeParse(input);
    if (!parsed.success) throw new UserError('Konten tidak valid.');
    const admin = getAdminSupabase();
    const { data: item } = await admin
      .from('content_items')
      .select('locked_by')
      .eq('id', parsed.data.contentId)
      .eq('org_id', viewer.orgId)
      .maybeSingle();
    if (!item) throw new UserError('Konten tidak ditemukan.');
    if (item.locked_by)
      throw new UserError('Konten sedang dikerjakan agen. Tunggu sampai tahapnya selesai.');
    const { error } = await admin
      .from('content_items')
      .delete()
      .eq('id', parsed.data.contentId)
      .eq('org_id', viewer.orgId)
      .is('locked_by', null);
    if (error) throw new UserError('Gagal menghapus konten.');
    return undefined;
  });
}

const BulkDelete = z.object({
  status: z.enum(['awaiting_brief_approval', 'awaiting_approval']),
});

/** Owner clears a whole approval gate at once; items an agent is working on are kept. */
export async function deleteContentAtGate(
  input: z.input<typeof BulkDelete>,
): Promise<ActionResult<{ deleted: number }>> {
  return runAction(async () => {
    const viewer = await authorize(['owner']);
    const parsed = BulkDelete.safeParse(input);
    if (!parsed.success) throw new UserError('Gerbang tidak valid.');
    const { data, error } = await getAdminSupabase()
      .from('content_items')
      .delete()
      .eq('org_id', viewer.orgId)
      .eq('status', parsed.data.status)
      .is('locked_by', null)
      .select('id');
    if (error) throw new UserError('Gagal menghapus konten.');
    return { deleted: data?.length ?? 0 };
  });
}

/**
 * "Mulai ulang": deletes every content item that has not been posted, including items an
 * agent is working on (the worker stops at its next progress checkpoint).
 */
export async function resetContent(): Promise<ActionResult<{ deleted: number }>> {
  return runAction(async () => {
    const viewer = await authorize(['owner']);
    const { data, error } = await getAdminSupabase()
      .from('content_items')
      .delete()
      .eq('org_id', viewer.orgId)
      .neq('status', 'posted')
      .select('id');
    if (error) throw new UserError('Gagal menghapus konten.');
    return { deleted: data?.length ?? 0 };
  });
}
