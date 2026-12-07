'use client';

import { CONTENT_ROLE_AGENTS, CONTENT_STATUS_LABELS } from '@intelligo/shared';
import { formatTimeWib } from '@/lib/format';
import type { AgentSummary, OfficeSnapshot } from '@/lib/office/types';

const ROLE_BY_AGENT = new Map(
  Object.entries(CONTENT_ROLE_AGENTS)
    .filter((entry): entry is [string, string] => entry[1] !== null)
    .map(([role, agentId]) => [agentId, role]),
);

/**
 * Side panel section for agents in the content pipeline: the item they are working on and
 * their 20 most recent content events (spec section 8).
 */
export function AgentContentActivity({
  agent,
  snapshot,
}: {
  agent: AgentSummary;
  snapshot: OfficeSnapshot;
}) {
  const role = ROLE_BY_AGENT.get(agent.id);
  if (!role) return null;
  const events = snapshot.contentEvents.filter((e) => e.agent_id === agent.id).slice(0, 20);
  const current = Object.values(snapshot.contentItems).find((item) =>
    item.locked_by?.startsWith(`${role}:`),
  );
  return (
    <section
      aria-label="Kerja konten"
      data-testid="agent-content-activity"
      className="grid gap-2 border-b border-line p-3 text-sm"
    >
      <p className="text-xs font-bold tracking-wide text-muted uppercase">Pipeline konten</p>
      <p>
        {current ? (
          <>
            Sedang mengerjakan <span className="font-semibold">{current.title}</span> (
            {CONTENT_STATUS_LABELS[current.status]})
          </>
        ) : (
          <span className="text-muted">Tidak sedang mengerjakan konten.</span>
        )}
      </p>
      {events.length > 0 ? (
        <ol className="grid max-h-48 gap-1 overflow-auto text-xs">
          {events.map((event) => (
            <li key={event.id} className="grid grid-cols-[44px_1fr] gap-2">
              <span className="text-muted tabular-nums">{formatTimeWib(event.created_at)}</span>
              <span>{event.message ?? event.type}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
