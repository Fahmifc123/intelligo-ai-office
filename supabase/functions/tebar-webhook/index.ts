// Supabase Edge Function (Deno): Tebar posts post.published / post.failed here.
// Deploy with verify_jwt = false; the function checks Tebar-Signature itself.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import { handleTebar, type TebarItem } from './handler.ts';

const env = (name: string): string => Deno.env.get(name)?.trim() ?? '';

const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(async (req: Request) => {
  const raw = req.method === 'POST' ? await req.text() : '';
  const result = await handleTebar(req.method, raw, req.headers.get('tebar-signature') ?? '', {
    secret: env('TEBAR_WEBHOOK_SECRET'),
    now: () => Math.floor(Date.now() / 1000),
    async findItem(postId: string): Promise<TebarItem | null> {
      const { data } = await admin
        .from('content_items')
        .select('id, status, post_ids')
        .eq('post_ids->tebar->>post_id', postId)
        .maybeSingle();
      if (!data) return null;
      return {
        id: String(data.id),
        status: String(data.status),
        post_ids: (data.post_ids ?? null) as Record<string, unknown> | null,
      };
    },
    async insertEvent(id: string, type: string, contentId: string | null) {
      const { error } = await admin
        .from('tebar_webhook_events')
        .insert({ id, type, content_id: contentId });
      if (!error) return 'ok';
      return error.code === '23505' ? 'duplicate' : 'error';
    },
    async updateItem(id: string, patch: Record<string, unknown>) {
      await admin.from('content_items').update(patch).eq('id', id);
    },
    async transition(id: string, to: 'posted' | 'failed', note: string) {
      await admin.rpc('transition_status', {
        p_id: id,
        p_from: 'scheduled',
        p_to: to,
        p_actor: 'tebar',
        p_note: note,
      });
    },
    log(fields: Record<string, unknown>) {
      console.info(JSON.stringify({ at: 'tebar-webhook', ...fields }));
    },
  });
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { 'content-type': 'application/json' },
  });
});
