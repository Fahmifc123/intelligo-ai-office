import { ContentRole } from '@intelligo/shared';
import type { JobDeps } from '../../jobs/deps';
import { openUiApproval } from '../approval';
import type { StageHandler } from '../runner';
import { demoHandlers } from './demo';
import { gatekeeperHandler } from './gatekeeper';

/** Roles this worker process runs (env CONTENT_AGENTS, comma separated; default all). */
export function enabledRoles(value: string | undefined): Set<ContentRole> {
  if (!value || value.trim() === '' || value.trim() === 'all') return new Set(ContentRole.options);
  const roles = value
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => ContentRole.parse(r));
  return new Set(roles);
}

/**
 * Stage handlers for this worker. Scripted mode uses deterministic stand-ins for the creative
 * roles so e2e tests and demos run without API keys.
 */
export function createContentHandlers(deps: JobDeps): StageHandler[] {
  const handlers: StageHandler[] = [
    gatekeeperHandler(async (orgId, contentId) => {
      await openUiApproval(deps.db, orgId, contentId);
      return ['ui'];
    }),
  ];
  if (deps.llm.mode === 'scripted') {
    handlers.push(...demoHandlers(deps.media, deps.env.CONTENT_DEMO_STEP_MS));
  }
  const roles = enabledRoles(deps.env.CONTENT_AGENTS);
  return handlers.filter((h) => roles.has(h.role));
}
