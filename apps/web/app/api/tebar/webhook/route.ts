import {
  TEBAR_SIGNATURE_HEADER,
  TebarPostEventData,
  TebarWebhookEvent,
  verifyTebarSignature,
} from '@intelligo/shared/tebar';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { readServerEnv } from '@/lib/server-env';
import { getAdminSupabase } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const TebarState = z.record(z.string(), z.unknown());

/**
 * Tebar webhook (content office spec): verifies Tebar-Signature over the raw body, deduplicates
 * on the event id, and finishes the item: post.published -> posted, post.failed -> failed.
 * Answers fast (Tebar waits 5 s) and 200 for events it does not need.
 */
export async function POST(request: NextRequest) {
  const env = readServerEnv();
  if (!env.TEBAR_WEBHOOK_SECRET) {
    return NextResponse.json({ error: 'Webhook Tebar belum dikonfigurasi.' }, { status: 503 });
  }
  const raw = await request.text();
  const signature = request.headers.get(TEBAR_SIGNATURE_HEADER) ?? '';
  if (!verifyTebarSignature(raw, signature, env.TEBAR_WEBHOOK_SECRET)) {
    return NextResponse.json({ error: 'Tanda tangan tidak valid.' }, { status: 401 });
  }
  const event = TebarWebhookEvent.safeParse(parseJson(raw));
  if (!event.success) return NextResponse.json({ error: 'Event tidak valid.' }, { status: 400 });
  if (event.data.type !== 'post.published' && event.data.type !== 'post.failed') {
    return NextResponse.json({ ok: true, ignored: true });
  }
  const data = TebarPostEventData.safeParse(event.data.data);
  if (!data.success)
    return NextResponse.json({ error: 'Data event tidak valid.' }, { status: 400 });

  const admin = getAdminSupabase();
  const { data: item } = await admin
    .from('content_items')
    .select('id, status, post_ids')
    .eq('post_ids->tebar->>post_id', data.data.post_id)
    .maybeSingle();

  // Deduplicate: Tebar may deliver the same event more than once.
  const { error: dupError } = await admin.from('tebar_webhook_events').insert({
    id: event.data.id,
    type: event.data.type,
    content_id: item ? String(item.id) : null,
  });
  if (dupError) {
    if (dupError.code === '23505') return NextResponse.json({ ok: true, duplicate: true });
    return NextResponse.json({ error: 'Gagal mencatat event.' }, { status: 500 });
  }
  if (!item) return NextResponse.json({ ok: true, unknown_post: true });

  const postIds = TebarState.parse(item.post_ids ?? {});
  const previous = TebarState.safeParse(postIds.tebar).data ?? {};
  const published = event.data.type === 'post.published';
  const failure = `Tebar gagal (${data.data.platform ?? '-'}): ${
    data.data.error_message ?? data.data.error_code ?? 'tanpa keterangan'
  }`.slice(0, 1000);
  await admin
    .from('content_items')
    .update({
      post_ids: {
        ...postIds,
        tebar: {
          ...previous,
          status: published ? 'published' : 'failed',
          ...(data.data.permalink ? { permalink: data.data.permalink } : {}),
        },
      },
      ...(published ? {} : { review_notes: failure }),
    })
    .eq('id', item.id);
  if (item.status === 'scheduled') {
    await admin.rpc('transition_status', {
      p_id: String(item.id),
      p_from: 'scheduled',
      p_to: published ? 'posted' : 'failed',
      p_actor: 'tebar',
      p_note: published
        ? `Tayang${data.data.permalink ? `: ${data.data.permalink}` : ''}`
        : failure,
    });
  }
  return NextResponse.json({ ok: true });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
