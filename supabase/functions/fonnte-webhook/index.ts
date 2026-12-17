// Supabase Edge Function (Deno): Fonnte posts incoming WhatsApp messages here.
// Deploy with verify_jwt = false; the function checks ?secret= itself.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import { handleFonnte, isWaGroupId, parseApprovers, type Decision } from './handler.ts';

const env = (name: string): string => Deno.env.get(name)?.trim() ?? '';

const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

const config = {
  webhookSecret: env('FONNTE_WEBHOOK_SECRET'),
  token: env('FONNTE_TOKEN'),
  groupId: env('WA_GROUP_ID'),
  approvers: parseApprovers(env('APPROVER_WA')),
  botIds: env('WA_BOT_IDS')
    .split(',')
    .map((id) => id.replace(/\D/g, ''))
    .filter((id) => id.length >= 8),
};
const apiBase = (env('FONNTE_API_BASE') || 'https://api.fonnte.com').replace(/\/+$/, '');

async function readBody(req: Request): Promise<unknown> {
  const type = req.headers.get('content-type') ?? '';
  if (type.includes('application/x-www-form-urlencoded') || type.includes('multipart/form-data')) {
    const form = await req.formData().catch(() => null);
    return form ? Object.fromEntries(form.entries()) : null;
  }
  return req.json().catch(() => null);
}

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  const body = req.method === 'POST' ? await readBody(req) : null;
  const result = await handleFonnte(req.method, url.searchParams.get('secret') ?? '', body, {
    config,
    async findOpen() {
      const { data, error } = await admin
        .from('approvals')
        .select('id, channel_ref')
        .eq('channel', 'whatsapp')
        .is('decided_at', null)
        .is('closed_at', null)
        .gt('expires_at', new Date().toISOString())
        .order('created_at', { ascending: false })
        .limit(50);
      if (error || !data) return [];
      return data.flatMap((row: { id: unknown; channel_ref: unknown }) => {
        const ref = row.channel_ref as { code?: unknown } | null;
        return typeof ref?.code === 'string' ? [{ id: String(row.id), code: ref.code }] : [];
      });
    },
    async record(id: string, decision: Decision, decidedBy: string, note: string | null) {
      const now = new Date().toISOString();
      const { data, error } = await admin
        .from('approvals')
        .update({ decision, note, decided_by: decidedBy, decided_at: now })
        .eq('id', id)
        .eq('channel', 'whatsapp')
        .is('decided_at', null)
        .is('closed_at', null)
        .gt('expires_at', now)
        .select('id');
      return !error && (data?.length ?? 0) > 0;
    },
    async requestIdeas(topic: string | null, requestedBy: string) {
      // Single-org deployment: the request goes to every settings row (one org).
      const { error } = await admin
        .from('settings')
        .update({
          ideas_requested_at: new Date().toISOString(),
          ideas_request_topic: topic,
          ideas_requested_by: requestedBy,
        })
        .not('org_id', 'is', null);
      return !error;
    },
    async send(target: string, message: string) {
      if (!target) return;
      await fetch(`${apiBase}/send`, {
        method: 'POST',
        headers: { authorization: config.token },
        body: new URLSearchParams({
          target,
          message: message.slice(0, 3500),
          countryCode: isWaGroupId(target) ? '0' : '62',
        }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => undefined);
    },
    log(fields: Record<string, unknown>) {
      console.info(JSON.stringify({ at: 'fonnte-webhook', ...fields }));
    },
  });
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { 'content-type': 'application/json' },
  });
});
