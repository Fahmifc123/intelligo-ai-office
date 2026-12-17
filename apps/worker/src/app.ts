import { createContentLlm } from './llm/factory';
import { parsePricingOverrides } from '@intelligo/shared';
import type { WorkerEnv } from '@intelligo/shared/env';
import type { Job, PgBoss } from 'pg-boss';
import type { z } from 'zod';
import { applyApprovalDecision, escalateNeedsHuman, sweepApprovals } from './content/approval';
import {
  announceDecision,
  ownerNotifier,
  openApprovalChannels,
  remindStaleApprovals,
} from './content/channels';
import { createContentHandlers, enabledRoles } from './content/handlers';
import { maybeRunScout } from './content/scout';
import { maybeGenerateWeeklyIdeas, maybeRunIdeaRequest } from './content/weekly';
import { ContentRunner } from './content/runner';
import { Dispatcher, type DispatchNotification } from './dispatcher';
import type { JobDeps } from './jobs/deps';
import { answerChat, sweepChats } from './jobs/chat';
import { handleActionDecision, handleExecuteAction, sweepActions } from './jobs/actions';
import { sweepWaitingParents } from './jobs/delegation';
import {
  dispatchTask,
  recordCancellation,
  failOrphanedJobs,
  recoverInterruptedWork,
  sweepTasks,
} from './jobs/dispatch';
import { handleReviewTask } from './jobs/review-task';
import { handleRouteTask } from './jobs/route-task';
import { handleRunTask } from './jobs/run-task';
import type { Db } from './lib/db';
import { createJobFailureTracker } from './lib/alert';
import type { HealthState } from './lib/health';
import { beat } from './lib/heartbeat';
import type { Logger } from './lib/log';
import { createImageClient, type ImageClient } from './llm/image';
import type { LlmClient } from './llm/types';
import { CONTENT_BUCKET, createMediaStore, type MediaStore } from './media/store';
import { applyOfficeMode, runIdleTick } from './office/office';
import type { OfficeModeName, Rng } from './office/plan';
import { ActionJob, ensureQueues, QUEUES, RunTaskJob, TaskJob } from './queues';

export const IDLE_TICK_MS = 20_000;

/**
 * Task jobs must start within a second (the office reacts live). NOTIFY wake-ups are an
 * optimization; polling every second is the guarantee.
 */
const POLLING = { pollingIntervalSeconds: 1, notifyPollingIntervalSeconds: 1 } as const;

export interface WorkerDeps {
  env: WorkerEnv;
  db: Db;
  boss: PgBoss;
  log: Logger;
  rng: Rng;
  llm: LlmClient;
  /** Defaults from env (OpenAI Images / Supabase Storage, or scripted). */
  images?: ImageClient;
  media?: MediaStore;
  contentMedia?: MediaStore;
  health: HealthState;
  sleep?: (ms: number) => Promise<void>;
}

export interface RunningWorker {
  deps: JobDeps;
  stop(): Promise<void>;
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Registers jobs, the dispatcher, and timers. pg-boss must already be started. */
export async function startWorker(deps: WorkerDeps): Promise<RunningWorker> {
  const { env, db, boss, log, rng, health } = deps;
  const orgId = env.ORG_ID;
  const jobDeps: JobDeps = {
    db,
    boss,
    llm: deps.llm,
    images: deps.images ?? createImageClient(env),
    media: deps.media ?? createMediaStore(env),
    contentMedia: deps.contentMedia ?? createMediaStore(env, CONTENT_BUCKET),
    env,
    log,
    prices: parsePricingOverrides(env.MODEL_PRICING_JSON),
    sleep: deps.sleep ?? realSleep,
  };
  await ensureQueues(boss);

  // Before taking new jobs: clear what a previous (crashed) worker left behind.
  // Content roles (weekly plan, scout) use the subscription CLI like the pipeline, not the API key.
  const contentJobDeps: JobDeps = { ...jobDeps, llm: createContentLlm(env, deps.llm) };
  const orphaned = await failOrphanedJobs(jobDeps, Object.values(QUEUES));
  if (orphaned > 0) log.info({ orphaned }, 'job yatim dari worker sebelumnya ditandai gagal');
  const recovered = await recoverInterruptedWork(jobDeps, orgId);
  if (recovered > 0) log.info({ recovered }, 'tugas yang terputus diantrekan ulang');

  const heartbeat = { workerId: env.WORKER_NAME, orgId, startedAt: new Date() };
  const failures = createJobFailureTracker({ health, log, webhookUrl: env.ALERT_WEBHOOK_URL });

  /** Wraps a handler: validates job data, tracks consecutive failures (health check, alerts). */
  const work = <T>(
    name: string,
    schema: z.ZodType<T>,
    handler: (data: T) => Promise<void>,
    localConcurrency: number,
  ) =>
    boss.work(
      name,
      { localConcurrency, batchSize: 1, ...POLLING },
      async (jobs: Job<unknown>[]) => {
        for (const job of jobs) {
          try {
            await handler(schema.parse(job.data));
          } catch (error) {
            await failures.failed(name, job.id, error);
            throw error;
          }
          await failures.succeeded(name);
        }
      },
    );

  await work(QUEUES.routeTask, TaskJob, (data) => handleRouteTask(jobDeps, data), 4);
  await work(QUEUES.runTask, RunTaskJob, (data) => handleRunTask(jobDeps, data), 12);
  await work(QUEUES.reviewTask, TaskJob, (data) => handleReviewTask(jobDeps, data), 1);
  await work(QUEUES.executeAction, ActionJob, (data) => handleExecuteAction(jobDeps, data), 4);

  let meetingTimer: NodeJS.Timeout | undefined;
  let lastMode: OfficeModeName | null = null;
  const syncOfficeMode = async (): Promise<void> => {
    const result = await applyOfficeMode(db, orgId, rng, lastMode);
    lastMode = result.name;
    if (meetingTimer) clearTimeout(meetingTimer);
    meetingTimer = undefined;
    if (result.mode.meetingUntil && result.mode.meetingActive) {
      const delay = Math.max(0, result.mode.meetingUntil.getTime() - Date.now()) + 50;
      meetingTimer = setTimeout(
        () =>
          void syncOfficeMode().catch((error: unknown) =>
            log.error({ err: String(error) }, 'gagal mengakhiri rapat'),
          ),
        delay,
      );
    }
    if (result.changed > 0)
      log.info({ changed: result.changed, mode: result.name }, 'mode kantor diterapkan');
  };

  await boss.work(QUEUES.idleTick, async () => {
    const changed = await runIdleTick(db, orgId, rng);
    log.debug({ changed }, 'idle-tick');
  });

  // Content pipeline (Fase 10): one loop per role, coordinated only through content_items.
  const content = env.CONTENT_PIPELINE_ENABLED
    ? new ContentRunner({
        db,
        log,
        orgId,
        handlers: createContentHandlers(jobDeps),
        onBriefGate: async (item) => {
          await openApprovalChannels(jobDeps, orgId, item.id, 'brief');
        },
        onQuotaExhausted: async (message) => {
          await ownerNotifier(
            deps.env,
            deps.log,
          )(
            `Kuota langganan model habis, pipeline konten dijeda.\n${message.slice(0, 300)}\nLanjutkan dari dashboard setelah kuota pulih.`,
          );
        },
      })
    : undefined;
  content?.start();
  let weeklyNextTry = 0;
  let scoutNextTry = 0;

  const dispatcher = new Dispatcher(db, log, {
    onNotification: async (notification: DispatchNotification) => {
      switch (notification.kind) {
        case 'office':
          await syncOfficeMode();
          break;
        case 'task':
          await dispatchTask(jobDeps, notification.id);
          break;
        case 'task_cancelled':
          await recordCancellation(jobDeps, notification.id);
          break;
        case 'action':
          await handleActionDecision(jobDeps, notification.id);
          break;
        case 'content':
          content?.wake();
          break;
        case 'chat':
          await answerChat(contentJobDeps, notification.id);
          break;
        case 'approval': {
          const outcome = await applyApprovalDecision(db, log, notification.id);
          await announceDecision(jobDeps, notification.id, outcome);
          content?.wake();
          break;
        }
      }
    },
    sweep: async () => {
      await beat(db, heartbeat, {
        llm_mode: deps.llm.mode,
        content_pipeline: Boolean(content),
        dry_run: env.DRY_RUN,
      }).catch((error: unknown) => log.warn({ err: String(error) }, 'heartbeat gagal'));
      await syncOfficeMode();
      await sweepTasks(jobDeps);
      await sweepActions(jobDeps);
      await sweepWaitingParents(jobDeps);
      await sweepApprovals(db, log);
      if (content && (await escalateNeedsHuman(db, log, orgId)) > 0) content.wake();
      await sweepChats(contentJobDeps).catch((error: unknown) =>
        log.warn({ err: String(error) }, 'sweep chat gagal'),
      );
      await remindStaleApprovals(jobDeps);
      // At most one calendar attempt per 10 minutes, so a failing model never loops on cost.
      if (
        content &&
        Date.now() >= weeklyNextTry &&
        env.CONTENT_WEEKLY_ENABLED &&
        deps.llm.mode === 'live' &&
        enabledRoles(env.CONTENT_AGENTS).has('strategist')
      ) {
        weeklyNextTry = Date.now() + 10 * 60_000;
        await maybeGenerateWeeklyIdeas(contentJobDeps, orgId);
      }
      // "Cari ide baru" from the dashboard or WhatsApp: checked on every sweep.
      if (content && enabledRoles(env.CONTENT_AGENTS).has('strategist')) {
        await maybeRunIdeaRequest(contentJobDeps, orgId);
      }
      // Trend Scout: once a day (checked at most every 30 minutes).
      if (
        content &&
        Date.now() >= scoutNextTry &&
        env.SCOUT_ENABLED &&
        enabledRoles(env.CONTENT_AGENTS).has('scout')
      ) {
        scoutNextTry = Date.now() + 30 * 60_000;
        await maybeRunScout(contentJobDeps, orgId);
      }
    },
  });
  await dispatcher.start();

  const sendIdleTick = (): void => {
    boss
      .send(QUEUES.idleTick, {}, { singletonSeconds: Math.floor(IDLE_TICK_MS / 1000) - 2 })
      .catch((error: unknown) => {
        log.error({ err: String(error) }, 'gagal mengirim idle-tick');
      });
  };
  const idleTimer = env.IDLE_TICK_ENABLED ? setInterval(sendIdleTick, IDLE_TICK_MS) : undefined;

  return {
    deps: jobDeps,
    async stop() {
      if (idleTimer) clearInterval(idleTimer);
      if (meetingTimer) clearTimeout(meetingTimer);
      await dispatcher.stop();
      await content?.stop();
    },
  };
}
