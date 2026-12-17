import {
  ClassScheduleRow,
  ContentItemRow,
  type ContentEventType,
  type ContentStatus,
} from '@intelligo/shared';
import type { Queryable } from '../lib/db';

/** Takes the oldest claimable item in `from` (see claim_next in the migration). */
export async function claimNext(
  q: Queryable,
  orgId: string,
  worker: string,
  from: ContentStatus,
): Promise<ContentItemRow | undefined> {
  const result = await q.query('select * from public.claim_next($1, $2, $3::content_status)', [
    orgId,
    worker,
    from,
  ]);
  return result.rows[0] ? ContentItemRow.parse(result.rows[0]) : undefined;
}

/**
 * Validated status change (transition_status). Returns the updated item, or undefined when the
 * item was no longer in `from` (someone else moved it first).
 */
export async function transition(
  q: Queryable,
  id: string,
  from: ContentStatus,
  to: ContentStatus,
  actor: string,
  note?: string,
): Promise<ContentItemRow | undefined> {
  const result = await q.query(
    'select * from public.transition_status($1, $2::content_status, $3::content_status, $4, $5)',
    [id, from, to, actor, note ?? null],
  );
  return result.rows[0] ? ContentItemRow.parse(result.rows[0]) : undefined;
}

export async function loadContent(q: Queryable, id: string): Promise<ContentItemRow | undefined> {
  const result = await q.query('select * from public.content_items where id = $1', [id]);
  return result.rows[0] ? ContentItemRow.parse(result.rows[0]) : undefined;
}

export async function loadClass(q: Queryable, id: string): Promise<ClassScheduleRow | undefined> {
  const result = await q.query('select * from public.class_schedule where id = $1', [id]);
  return result.rows[0] ? ClassScheduleRow.parse(result.rows[0]) : undefined;
}

export async function activeClasses(q: Queryable, orgId: string): Promise<ClassScheduleRow[]> {
  const result = await q.query(
    'select * from public.class_schedule where org_id = $1 and aktif order by tanggal_mulai nulls last',
    [orgId],
  );
  return result.rows.map((row) => ClassScheduleRow.parse(row));
}

export interface ContentEventInput {
  orgId: string;
  actor: string;
  agentId: string | null;
  contentId: string | null;
  type: ContentEventType;
  message?: string;
  payload?: Record<string, unknown>;
}

export async function logContentEvent(q: Queryable, event: ContentEventInput): Promise<void> {
  await q.query(
    // Skipped when the item was deleted meanwhile (the owner can reset content mid-stage).
    `insert into public.content_events (org_id, actor, agent_id, content_id, type, message, payload)
     select $1, $2, $3, $4, $5, $6, $7::jsonb
      where $4::uuid is null or exists (select 1 from public.content_items where id = $4::uuid)`,
    [
      event.orgId,
      event.actor,
      event.agentId,
      event.contentId,
      event.type,
      event.message ?? null,
      event.payload ? JSON.stringify(event.payload) : null,
    ],
  );
}

/** Columns a stage may write besides status (status only changes through transition()). */
export interface ContentPatch {
  title?: string;
  pillar?: string | null;
  format?: string;
  idea?: unknown;
  brief?: unknown;
  design?: unknown;
  class_id?: string | null;
  caption?: string | null;
  hashtags?: string[] | null;
  asset_urls?: string[];
  scheduled_at?: Date | null;
  post_ids?: Record<string, unknown> | null;
  review_notes?: string | null;
}

const JSON_COLUMNS = new Set(['idea', 'brief', 'design', 'post_ids']);
const PATCH_COLUMNS = new Set([
  'title',
  'pillar',
  'format',
  'idea',
  'brief',
  'design',
  'class_id',
  'caption',
  'hashtags',
  'asset_urls',
  'scheduled_at',
  'post_ids',
  'review_notes',
]);

export async function patchContent(q: Queryable, id: string, patch: ContentPatch): Promise<void> {
  // Column names come from this allowlist only, never from data.
  const entries = Object.entries(patch).filter(
    ([key, value]) => value !== undefined && PATCH_COLUMNS.has(key),
  );
  if (entries.length === 0) return;
  const sets = entries.map(
    ([key], i) => `${key} = $${i + 2}${JSON_COLUMNS.has(key) ? '::jsonb' : ''}`,
  );
  const values = entries.map(([key, value]) =>
    JSON_COLUMNS.has(key) && value !== null ? JSON.stringify(value) : value,
  );
  await q.query(
    `update public.content_items set ${sets.join(', ')}, updated_at = now() where id = $1`,
    [id, ...values],
  );
}

/** Failed attempt: back off and release the lock, or report how many attempts were made. */
export async function recordFailure(
  q: Queryable,
  id: string,
  note: string,
  backoffMs: number,
): Promise<number> {
  const result = await q.query<{ attempts: number }>(
    `update public.content_items
        set attempts = attempts + 1, review_notes = $2,
            retry_at = now() + ($3::int * interval '1 millisecond'),
            locked_by = null, locked_at = null, updated_at = now()
      where id = $1 returning attempts`,
    [id, note, backoffMs],
  );
  return result.rows[0]?.attempts ?? 0;
}

/** Thrown inside a stage when its item was deleted by the owner; the stage just stops. */
export class ContentDeletedError extends Error {
  constructor() {
    super('konten sudah dihapus');
    this.name = 'ContentDeletedError';
  }
}

export async function contentExists(q: Queryable, id: string): Promise<boolean> {
  const r = await q.query('select 1 from public.content_items where id = $1', [id]);
  return (r.rowCount ?? 0) > 0;
}
