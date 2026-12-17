import 'server-only';
import { z } from 'zod';
import { formatDateTimeWib } from '@/lib/format';
import type { getAdminSupabase } from '@/lib/supabase/admin';

type Admin = ReturnType<typeof getAdminSupabase>;

const ACTIVITY_LABELS: Record<string, string> = {
  idle: 'sedang santai, tidak ada tugas berjalan',
  working: 'sedang bekerja',
  reviewing: 'sedang mereview',
  meeting: 'sedang rapat',
  break: 'sedang istirahat',
  walking_to_review: 'sedang berjalan untuk mereview',
  offline: 'sedang offline',
};

const StateRow = z.object({
  activity: z.string(),
  status_text: z.string(),
  updated_at: z.string(),
});
const ContentEventRow = z.object({
  type: z.string(),
  message: z.string().nullable(),
  created_at: z.string(),
  content_items: z.object({ title: z.string(), status: z.string() }).nullable(),
});
const TaskRow = z.object({ title: z.string(), status: z.string(), created_at: z.string() });

function parseRows<T>(schema: z.ZodType<T>, rows: unknown[] | null): T[] {
  return (rows ?? []).flatMap((row) => {
    const r = schema.safeParse(row);
    return r.success ? [r.data] : [];
  });
}

/**
 * Progress report built only from the database, used when the web server has no model key.
 * It answers "sudah sampai mana" without calling any LLM.
 */
export async function buildAgentStatusReply(
  admin: Admin,
  orgId: string,
  agent: { id: string; name: string },
): Promise<string> {
  const [stateRes, eventsRes, tasksRes] = await Promise.all([
    admin
      .from('agent_states')
      .select('activity, status_text, updated_at')
      .eq('agent_id', agent.id)
      .eq('org_id', orgId)
      .maybeSingle(),
    admin
      .from('content_events')
      .select('type, message, created_at, content_items(title, status)')
      .eq('agent_id', agent.id)
      .eq('org_id', orgId)
      .order('id', { ascending: false })
      .limit(5),
    admin
      .from('tasks')
      .select('title, status, created_at')
      .eq('assignee_id', agent.id)
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(3),
  ]);

  const lines: string[] = [];
  const state = StateRow.safeParse(stateRes.data);
  if (state.success) {
    const activity = ACTIVITY_LABELS[state.data.activity] ?? state.data.activity;
    const detail = state.data.status_text ? ` (${state.data.status_text})` : '';
    lines.push(
      `Status ${agent.name} saat ini: ${activity}${detail}. Diperbarui ${formatDateTimeWib(new Date(state.data.updated_at))} WIB.`,
    );
  } else {
    lines.push(`Belum ada status tercatat untuk ${agent.name}.`);
  }

  const events = parseRows(ContentEventRow, eventsRes.data);
  if (events.length > 0) {
    lines.push('', 'Pekerjaan konten terakhir:');
    for (const e of events) {
      const title = e.content_items?.title ?? 'konten';
      lines.push(
        `- ${formatDateTimeWib(new Date(e.created_at))}: ${title}${e.message ? `, ${e.message}` : ''}`,
      );
    }
  }

  const tasks = parseRows(TaskRow, tasksRes.data);
  if (tasks.length > 0) {
    lines.push('', 'Tugas terakhir:');
    for (const t of tasks) lines.push(`- ${t.title} (${t.status})`);
  }

  if (events.length === 0 && tasks.length === 0) lines.push('', 'Belum ada pekerjaan tercatat.');
  lines.push(
    '',
    'Catatan: ini laporan otomatis dari data kantor. Untuk tanya jawab bebas, chat butuh ANTHROPIC_API_KEY di server web.',
  );
  return lines.join('\n');
}
