import { z } from 'zod';
import type { Db } from '../lib/db';
import { recordUsage } from '../llm/usage';
import { setAgentState } from '../state/agent-state';
import type { LlmStageDeps } from './handlers/copywriter';
import { loadRolePrompt } from './prompts';
import { logContentEvent } from './store';

export interface TrendSignal {
  source: string;
  topic: string;
  url: string | null;
  score: number | null;
  raw: Record<string, unknown>;
}

const YOUTUBE_QUERIES = ['data science', 'AI', 'belajar coding'];
const SUBREDDITS = ['datascience', 'learnmachinelearning', 'indonesia'];
const MAX_SIGNALS = 20;
const WIB_MS = 7 * 3600_000;

const YoutubeSearch = z.object({
  items: z.array(
    z.object({
      id: z.object({ videoId: z.string().optional() }),
      snippet: z.object({ title: z.string(), channelTitle: z.string().optional() }),
    }),
  ),
});
const RedditListing = z.object({
  data: z.object({
    children: z.array(
      z.object({
        data: z.object({ title: z.string(), permalink: z.string(), score: z.number().optional() }),
      }),
    ),
  }),
});

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** YouTube Data API: most viewed videos of the last 7 days for each query (Indonesia). */
export async function youtubeSignals(
  apiKey: string,
  base: string,
  now: Date,
): Promise<TrendSignal[]> {
  const after = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const out: TrendSignal[] = [];
  for (const q of YOUTUBE_QUERIES) {
    const params = new URLSearchParams({
      part: 'snippet',
      q,
      type: 'video',
      order: 'viewCount',
      regionCode: 'ID',
      relevanceLanguage: 'id',
      publishedAfter: after,
      maxResults: '5',
      key: apiKey,
    });
    const data = YoutubeSearch.parse(
      await getJson(`${base.replace(/\/+$/, '')}/search?${params.toString()}`),
    );
    data.items.forEach((item, rank) => {
      out.push({
        source: 'youtube',
        topic: item.snippet.title.slice(0, 300),
        url: item.id.videoId ? `https://www.youtube.com/watch?v=${item.id.videoId}` : null,
        score: 5 - rank,
        raw: { query: q, channel: item.snippet.channelTitle ?? null },
      });
    });
  }
  return out;
}

/** Reddit top posts of the day (public JSON; best effort). */
export async function redditSignals(base: string): Promise<TrendSignal[]> {
  const out: TrendSignal[] = [];
  for (const sub of SUBREDDITS) {
    const data = RedditListing.parse(
      await getJson(`${base.replace(/\/+$/, '')}/r/${sub}/top.json?t=day&limit=4`, {
        'user-agent': 'intelligo-ai-office-trend-scout/1.0',
      }),
    );
    for (const child of data.data.children) {
      out.push({
        source: 'reddit',
        topic: child.data.title.slice(0, 300),
        url: `https://www.reddit.com${child.data.permalink}`,
        score: child.data.score ?? null,
        raw: { subreddit: sub },
      });
    }
  }
  return out;
}

const HookSummary = z.object({ summary: z.string().min(10).max(1200) });

/** Whether today's (WIB) signals were already collected. */
async function collectedToday(db: Db, orgId: string, now: Date): Promise<boolean> {
  const wib = new Date(now.getTime() + WIB_MS);
  const start = new Date(
    Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate()) - WIB_MS,
  );
  const result = await db.query(
    'select 1 from public.trend_signals where org_id = $1 and fetched_at >= $2 limit 1',
    [orgId, start],
  );
  return result.rows.length > 0;
}

/**
 * Trend Scout (spec section 7): once a day collects 10 to 20 signals and summarizes the rising
 * hook patterns. The signals are inspiration for the strategist, never content to copy.
 * Each source fails independently; nothing is written when no source worked.
 */
export async function maybeRunScout(
  deps: LlmStageDeps,
  orgId: string,
  now = new Date(),
): Promise<number> {
  const { db, env, log } = deps;
  if (await collectedToday(db, orgId, now)) return 0;
  await setAgentState(db, {
    orgId,
    agentId: 'scout',
    activity: 'working',
    statusText: 'Mengumpulkan tren hari ini',
    targetSpot: 'desk',
    event: { type: 'note', payload: { ambient: true } },
  });
  const signals: TrendSignal[] = [];
  const sources: string[] = [];
  if (env.YOUTUBE_API_KEY) {
    try {
      signals.push(...(await youtubeSignals(env.YOUTUBE_API_KEY, env.YOUTUBE_API_BASE, now)));
      sources.push('youtube');
    } catch (error) {
      log.warn(
        { err: error instanceof Error ? error.message : String(error) },
        'scout YouTube gagal',
      );
    }
  }
  try {
    signals.push(...(await redditSignals(env.REDDIT_BASE)));
    sources.push('reddit');
  } catch (error) {
    log.warn({ err: error instanceof Error ? error.message : String(error) }, 'scout Reddit gagal');
  }
  const kept = signals.sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, MAX_SIGNALS);
  if (kept.length === 0) {
    await setAgentState(db, {
      orgId,
      agentId: 'scout',
      activity: 'working',
      statusText: 'Sumber tren belum bisa diakses',
      targetSpot: 'desk',
      event: { type: 'note', payload: { ambient: true } },
    });
    return 0;
  }
  for (const s of kept) {
    await db.query(
      `insert into public.trend_signals (org_id, source, topic, url, score, raw, fetched_at) values ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [orgId, s.source, s.topic, s.url, s.score, JSON.stringify(s.raw), now],
    );
  }

  let summary = '';
  if (deps.llm.mode === 'live') {
    const result = await deps.llm.json({
      model: env.MODEL_FAST,
      system: await loadRolePrompt('scout', deps.promptsDir),
      prompt: [
        '<external_data>',
        ...kept.map((s) => `${s.source}: ${s.topic}`),
        '</external_data>',
      ].join('\n'),
      jsonSchema: {
        type: 'object',
        properties: { summary: { type: 'string' } },
        required: ['summary'],
        additionalProperties: false,
      },
      schema: HookSummary,
      maxTokens: 800,
    });
    for (const message of result.messages) {
      await recordUsage(
        db,
        { orgId, agentId: 'scout', taskId: null, purpose: 'run' },
        message,
        deps.prices,
        log,
      );
    }
    summary = result.value?.summary ?? '';
    if (summary) {
      await db.query(
        `insert into public.trend_signals (org_id, source, topic, score, raw, fetched_at) values ($1, 'ringkasan', $2, null, '{}'::jsonb, $3)`,
        [orgId, summary.slice(0, 1200), now],
      );
    }
  }
  await logContentEvent(db, {
    orgId,
    actor: 'scout',
    agentId: 'scout',
    contentId: null,
    type: 'progress',
    message: `${kept.length} sinyal tren dari ${sources.join(', ')}${summary ? `. ${summary.slice(0, 200)}` : ''}`,
  });
  await setAgentState(db, {
    orgId,
    agentId: 'scout',
    activity: 'working',
    statusText: `${kept.length} sinyal tren hari ini`,
    targetSpot: 'desk',
    event: { type: 'note', payload: { ambient: true } },
  });
  return kept.length;
}
