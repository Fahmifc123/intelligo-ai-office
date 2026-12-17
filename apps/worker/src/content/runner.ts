import {
  canTransitionContent,
  CONTENT_ROLE_AGENTS,
  CONTENT_ROLE_STAGES,
  type ContentItemRow,
  type ContentRole,
  type ContentStatus,
} from '@intelligo/shared';
import type { Db } from '../lib/db';
import type { Logger } from '../lib/log';
import { setAgentState } from '../state/agent-state';
import {
  claimNext,
  ContentDeletedError,
  contentExists,
  logContentEvent,
  patchContent,
  recordFailure,
  transition,
  type ContentPatch,
} from './store';

/** Retries per stage after the first failure (spec section 6: at most 2, with backoff). */
export const MAX_STAGE_RETRIES = 2;
const BACKOFF_MS = [30_000, 120_000] as const;

export interface StageResult {
  to: ContentStatus;
  /** After a revision request: the stage that redoes the work (e.g. briefed or designed). */
  then?: ContentStatus;
  patch?: ContentPatch;
  note?: string;
  /** Short line for the office bubble and the event feed. */
  summary: string;
}

export interface StageContext {
  db: Db;
  log: Logger;
  orgId: string;
  role: ContentRole;
  agentId: string | null;
  /** Writes a `progress` event and updates the agent's status bubble. */
  progress(message: string): Promise<void>;
}

/** One pipeline role: claims items in `from` and returns where they go next. */
export interface StageHandler {
  role: ContentRole;
  from: ContentStatus;
  process(item: ContentItemRow, ctx: StageContext): Promise<StageResult>;
  /** Called once the stage gave up on an item (moved to failed / needs_human). */
  onGiveUp?(item: ContentItemRow, message: string): Promise<void>;
}

export interface RunnerOptions {
  db: Db;
  log: Logger;
  orgId: string;
  handlers: readonly StageHandler[];
  /** Opens the human gate when a stage moves an item into awaiting_brief_approval (gate 1). */
  onBriefGate?: (item: ContentItemRow) => Promise<void>;
  /**
   * The model subscription quota ran out: the pipeline has been paused; tell the human.
   * Called once per pause.
   */
  onQuotaExhausted?: (message: string) => Promise<void>;
  /** Idle polling interval range; NOTIFY wake-ups make most claims immediate. */
  pollMinMs?: number;
  pollMaxMs?: number;
  /** Injected for tests. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
}

const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });

/**
 * Runs every configured role as its own loop in parallel. Roles never call each other: they
 * only claim items by status and move them on with transition_status (spec section 2).
 */
export class ContentRunner {
  private readonly wakers = new Map<string, AbortController>();
  private readonly loops: Promise<void>[] = [];
  private stopped = false;

  constructor(private readonly options: RunnerOptions) {}

  start(): void {
    for (const handler of this.options.handlers) this.loops.push(this.loop(handler));
  }

  /** Wakes idle loops early (NOTIFY on content_items). */
  wake(): void {
    for (const controller of this.wakers.values()) controller.abort();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wake();
    await Promise.all(this.loops);
  }

  /** Processes at most one item for a role; returns whether one was found. Used by tests. */
  async tick(handler: StageHandler): Promise<boolean> {
    const { db, orgId } = this.options;
    const item = await claimNext(db, orgId, `${handler.role}:${process.pid}`, handler.from);
    if (!item) return false;
    await this.process(handler, item);
    return true;
  }

  private async loop(handler: StageHandler): Promise<void> {
    const sleep = this.options.sleep ?? defaultSleep;
    const random = this.options.random ?? Math.random;
    const min = this.options.pollMinMs ?? 5_000;
    const max = this.options.pollMaxMs ?? 15_000;
    while (!this.stopped) {
      let found = false;
      try {
        found = await this.tick(handler);
      } catch (error) {
        this.options.log.error(
          { role: handler.role, err: error instanceof Error ? error.message : String(error) },
          'loop konten gagal',
        );
      }
      if (found || this.stopped) continue;
      const controller = new AbortController();
      this.wakers.set(`${handler.role}:${handler.from}`, controller);
      await sleep(min + Math.floor(random() * (max - min)), controller.signal);
      this.wakers.delete(`${handler.role}:${handler.from}`);
    }
  }

  private async process(handler: StageHandler, item: ContentItemRow): Promise<void> {
    const { db, log, orgId } = this.options;
    const agentId = CONTENT_ROLE_AGENTS[handler.role];
    const setBubble = async (text: string, working: boolean): Promise<void> => {
      if (!agentId) return;
      await setAgentState(db, {
        orgId,
        agentId,
        activity: working ? 'working' : 'idle',
        statusText: text.slice(0, 80),
        targetSpot: 'desk',
        ...(working ? {} : { currentTaskId: null }),
        event: { type: 'note', payload: { ambient: true, content_id: item.id } },
      });
    };
    const ctx: StageContext = {
      db,
      log,
      orgId,
      role: handler.role,
      agentId,
      progress: async (message) => {
        // Every progress step is a checkpoint: a deleted item stops long work (illustrations).
        if (!(await contentExists(db, item.id))) throw new ContentDeletedError();
        await logContentEvent(db, {
          orgId,
          actor: handler.role,
          agentId,
          contentId: item.id,
          type: 'progress',
          message,
        });
        await setBubble(message, true);
      },
    };

    await logContentEvent(db, {
      orgId,
      actor: handler.role,
      agentId,
      contentId: item.id,
      type: 'claimed',
      message: item.title,
    });
    await setBubble(`Mengerjakan: ${item.title}`, true);

    let result: StageResult;
    try {
      result = await handler.process(item, ctx);
    } catch (error) {
      if (error instanceof ContentDeletedError || !(await contentExists(db, item.id))) {
        log.info({ contentId: item.id, role: handler.role }, 'konten dihapus, tahap dihentikan');
        await setBubble('Konten dihapus, berhenti', false);
        return;
      }
      await this.fail(handler, item, agentId, error);
      await setBubble('Error, dicoba lagi nanti', false);
      return;
    }
    if (!(await contentExists(db, item.id))) {
      await setBubble('Konten dihapus, berhenti', false);
      return;
    }
    if (result.patch) await patchContent(db, item.id, result.patch);
    let moved = await transition(db, item.id, handler.from, result.to, handler.role, result.note);
    // A revision request is routed straight back to the stage that has to redo its work.
    if (moved?.status === 'revision_requested' && result.then) {
      moved =
        (await transition(db, item.id, 'revision_requested', result.then, handler.role)) ?? moved;
    }
    if (moved?.status === 'awaiting_brief_approval') {
      await this.options.onBriefGate?.(moved);
    }
    if (moved) {
      await logContentEvent(db, {
        orgId,
        actor: handler.role,
        agentId,
        contentId: item.id,
        type: 'handoff',
        message: result.summary,
        payload: { to: moved.status },
      });
    } else {
      log.warn({ contentId: item.id, role: handler.role }, 'item sudah dipindah pihak lain');
    }
    await setBubble(result.summary, false);
  }

  /** Error: back off and retry up to MAX_STAGE_RETRIES times, then hand the item to Fahmi. */
  private async fail(
    handler: StageHandler,
    item: ContentItemRow,
    agentId: string | null,
    error: unknown,
  ): Promise<void> {
    const { db, log, orgId } = this.options;
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof Error && error.name === 'QuotaExceededError') {
      // Not the item's fault: release it untouched and pause the whole pipeline until a human
      // resumes it (quota resets on its own schedule). No retry is consumed.
      await db.query(
        `update public.content_items set locked_by = null, locked_at = null, updated_at = now()
          where id = $1`,
        [item.id],
      );
      const paused = await db.query(
        `update public.settings set content_paused = true
          where org_id = $1 and not content_paused returning org_id`,
        [orgId],
      );
      await logContentEvent(db, {
        orgId,
        actor: handler.role,
        agentId,
        contentId: item.id,
        type: 'error',
        message: `Kuota habis, pipeline dijeda: ${message}`.slice(0, 500),
        payload: { quota: true },
      });
      log.warn({ role: handler.role }, 'kuota model habis, pipeline konten dijeda');
      if ((paused.rowCount ?? 0) > 0) await this.options.onQuotaExhausted?.(message);
      return;
    }
    log.warn({ contentId: item.id, role: handler.role, err: message }, 'tahap konten gagal');
    const attempts = await recordFailure(
      db,
      item.id,
      `${handler.role}: ${message}`.slice(0, 1000),
      BACKOFF_MS[Math.min(item.attempts, BACKOFF_MS.length - 1)] ?? 120_000,
    );
    await logContentEvent(db, {
      orgId,
      actor: handler.role,
      agentId,
      contentId: item.id,
      type: 'error',
      message: message.slice(0, 500),
      payload: { attempts },
    });
    if (attempts > MAX_STAGE_RETRIES) {
      // Publishing failures become `failed` (retry from the UI); creative stages go to Fahmi.
      const target: ContentStatus = canTransitionContent(handler.from, 'failed')
        ? 'failed'
        : 'needs_human';
      if (canTransitionContent(handler.from, target)) {
        await handler.onGiveUp?.(item, message);
        await transition(
          db,
          item.id,
          handler.from,
          target,
          handler.role,
          `Gagal ${attempts} kali di tahap ${handler.role}: ${message}`.slice(0, 1000),
        );
      }
    }
  }
}

/** Stage table for a role (from CONTENT_ROLE_STAGES), for handlers that follow it. */
export function stageOf(role: ContentRole): { from: ContentStatus; to: ContentStatus } {
  const stage = CONTENT_ROLE_STAGES[role];
  if (!stage) throw new Error(`Peran ${role} tidak punya tahap`);
  return stage;
}
