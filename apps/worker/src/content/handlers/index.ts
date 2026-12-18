import { createContentLlm } from '../../llm/factory';
import { ContentRole } from '@intelligo/shared';
import type { JobDeps } from '../../jobs/deps';
import { openApprovalChannels, ownerNotifier } from '../channels';
import { createPublishProvider, createTebarClient, publisherHandlers } from './publisher';
import type { StageHandler } from '../runner';
import { demoHandlers } from './demo';
import { copywriterHandler } from './copywriter';
import { designerHandler } from './designer';
import { reviewerHandler } from './reviewer';
import { strategistHandler } from './strategist';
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
    gatekeeperHandler((orgId, contentId) => openApprovalChannels(deps, orgId, contentId)),
    ...publisherHandlers({
      db: deps.db,
      env: deps.env,
      provider: createPublishProvider(deps.env),
      tebar: createTebarClient(deps.env),
      notify: ownerNotifier(deps.env, deps.log),
    }),
  ];
  const llmDeps = { db: deps.db, env: deps.env, llm: deps.llm, log: deps.log, prices: deps.prices };
  handlers.push(
    designerHandler({
      db: deps.db,
      env: deps.env,
      images: deps.images,
      media: deps.contentMedia,
      ...(deps.llm.mode === 'scripted'
        ? {}
        : { artDirection: { ...llmDeps, llm: createContentLlm(deps.env, deps.llm) } }),
    }),
  );
  if (deps.llm.mode === 'scripted') {
    handlers.push(...demoHandlers(deps.env.CONTENT_DEMO_STEP_MS));
    handlers.push(reviewerHandler({ ...llmDeps, media: deps.contentMedia }, false));
  } else {
    const textDeps = { ...llmDeps, llm: createContentLlm(deps.env, deps.llm) };
    handlers.push(strategistHandler(textDeps));
    handlers.push(copywriterHandler(textDeps));
    // Text-only language check: same subscription CLI as the other content roles.
    handlers.push(reviewerHandler({ ...textDeps, media: deps.contentMedia }, true));
  }
  const roles = enabledRoles(deps.env.CONTENT_AGENTS);
  return handlers.filter((h) => roles.has(h.role));
}
