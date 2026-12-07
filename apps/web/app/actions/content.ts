'use server';

import { ContentFormat, ContentPillar } from '@intelligo/shared';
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
        idea: { source: 'manual', requested_by: viewer.role },
      })
      .select('id')
      .single();
    if (error || !data) throw new UserError('Gagal menyimpan ide.');
    return { id: String(data.id) };
  });
}

const Decision = z
  .object({
    contentId: z.guid(),
    decision: z.enum(['approve', 'revise', 'reject']),
    note: z.string().trim().max(1000).optional(),
  })
  .refine((d) => d.decision !== 'revise' || (d.note ?? '').length >= 3, {
    message: 'Tulis catatan revisi minimal 3 karakter.',
  });

/**
 * Records Fahmi's decision on the UI approval channel. The worker applies it: the first
 * decision on any channel (UI, Telegram, email) wins and the other channels are closed.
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
    if (item.status !== 'awaiting_approval') throw new UserError('Konten ini sudah diputuskan.');
    const { data, error } = await admin
      .from('approvals')
      .update({
        decision: parsed.data.decision,
        note: parsed.data.note || null,
        decided_by: viewer.email.split('@')[0] ?? 'owner',
        decided_at: new Date().toISOString(),
      })
      .eq('content_id', parsed.data.contentId)
      .eq('channel', 'ui')
      .is('closed_at', null)
      .is('decided_at', null)
      .select('id');
    if (error) throw new UserError('Gagal menyimpan keputusan.');
    if (!data || data.length === 0) throw new UserError('Konten ini sudah diputuskan.');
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
