import { z } from 'zod';

// Server-only env schemas (web server and worker). Kept out of the main entry point so the
// browser bundle never contains the names of server secrets. Import from '@intelligo/shared/env'.

/** Treats empty strings from .env files as missing values. */
const optionalString = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().optional(),
);

const BooleanFromString = z.enum(['true', 'false']).transform((v) => v === 'true');

/** Server-side env for the Next.js app (route handlers, server actions). Never sent to the browser. */
export const WebServerEnv = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  ORG_ID: z.guid(),
  /** Chat (Fase 4) calls the model from the server; required only when chat is used. */
  ANTHROPIC_API_KEY: optionalString,
  MODEL_WORK: z.string().min(1),
  MODEL_FAST: z.string().min(1),
  USD_TO_IDR: z.coerce.number().positive().default(16000),
  LLM_MODE: z.enum(['live', 'scripted']).default('live'),
  /** Effort for chat replies (low suits conversation). */
  EFFORT_CHAT: z
    .preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
    )
    .default('low'),
  LLM_REFUSAL_FALLBACK: BooleanFromString.default(true),
  MODEL_PRICING_JSON: optionalString,
  /** Approval channels (Fase 10): Telegram webhook and email confirmation pages. */
  TELEGRAM_BOT_TOKEN: optionalString,
  TELEGRAM_ALLOWED_CHAT_ID: optionalString,
  TELEGRAM_WEBHOOK_SECRET: optionalString,
  TELEGRAM_API_BASE: z.url().default('https://api.telegram.org'),
  /** WhatsApp via Fonnte: replies "SETUJU <kode>" arrive at /api/fonnte/webhook?secret=... */
  FONNTE_TOKEN: optionalString,
  FONNTE_API_BASE: z.url().default('https://api.fonnte.com'),
  FONNTE_WEBHOOK_SECRET: optionalString,
  /** Numbers allowed to decide in a private chat, comma separated (group: anyone who mentions the bot). */
  APPROVER_WA: optionalString,
  /** Optional WhatsApp group (120363...@g.us): notices go there instead of a private chat. */
  WA_GROUP_ID: optionalString,
  APPROVAL_LINK_SECRET: optionalString,
  /** Bearer secret for /api/cron/watchdog (Vercel Cron or an external pinger). */
  CRON_SECRET: optionalString,
  /** Minutes without a heartbeat before the watchdog alerts that the worker is down. */
  WATCHDOG_STALE_MINUTES: z.coerce.number().int().positive().default(5),
  /** Signing secret (whsec_...) of the Tebar webhook endpoint /api/tebar/webhook. */
  TEBAR_WEBHOOK_SECRET: optionalString,
});
export type WebServerEnv = z.infer<typeof WebServerEnv>;

/** Worker talks to Postgres directly (as the service role would), never through PostgREST. */
export const WorkerEnv = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'DATABASE_URL harus URL Postgres'),
  ORG_ID: z.guid(),
  /** Required once the agent runner is active; validated at call time. */
  ANTHROPIC_API_KEY: optionalString,
  MODEL_WORK: z.string().min(1),
  MODEL_FAST: z.string().min(1),
  N8N_BASE_URL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.url().optional(),
  ),
  N8N_WEBHOOK_SECRET: optionalString,
  DRY_RUN: BooleanFromString.default(true),
  USD_TO_IDR: z.coerce.number().positive().default(16000),
  MAX_STEPS: z.coerce.number().int().positive().default(8),
  /** `scripted` replaces the model with deterministic responses (e2e and offline demos only). */
  LLM_MODE: z.enum(['live', 'scripted']).default('live'),
  /** Effort for MODEL_WORK runs; empty disables the parameter (for models without effort support). */
  EFFORT_WORK: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  ),
  /** Server-side refusal fallback on MODEL_WORK runs (Claude API only). */
  LLM_REFUSAL_FALLBACK: BooleanFromString.default(true),
  /** Optional JSON price table override: {"model-prefix": {input, output, cacheRead, cacheWrite}}. */
  MODEL_PRICING_JSON: optionalString,
  /** Total wall-clock limit for one task run (SPEC: 5 minutes). */
  TASK_TIMEOUT_MS: z.coerce.number().int().positive().default(300_000),
  /** Ambient idle behaviour every 20 s; e2e runs turn it off for deterministic assertions. */
  IDLE_TICK_ENABLED: BooleanFromString.default(true),
  /** Optional Slack/Discord-compatible webhook for job failure alerts (Fase 8). */
  ALERT_WEBHOOK_URL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.url().optional(),
  ),
  /** Carousel images (Fase 9): OpenAI Images API. Required only when the designer runs. */
  OPENAI_API_KEY: optionalString,
  /** Image model id, e.g. gpt-image-1 (never hardcoded). */
  /**
   * Cover illustrations: `codex` runs Codex CLI ($imagegen) logged in with ChatGPT, no API key;
   * `openai` uses OPENAI_API_KEY + MODEL_IMAGE.
   */
  IMAGE_BACKEND: z.enum(['codex', 'openai']).default('codex'),
  CODEX_CLI_PATH: z.string().default('codex'),
  CODEX_CLI_TIMEOUT_MS: z.coerce.number().int().positive().default(600_000),
  MODEL_IMAGE: optionalString,
  IMAGE_SIZE: z.enum(['1024x1024', '1024x1536', '1536x1024']).default('1024x1024'),
  IMAGE_QUALITY: z.enum(['low', 'medium', 'high']).default('medium'),
  /** Estimated price per generated image, for the cost pages. */
  IMAGE_COST_USD: z.coerce.number().nonnegative().default(0.04),
  /** Supabase Storage for generated images (bucket `posters`); same values as the web app. */
  NEXT_PUBLIC_SUPABASE_URL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.url().optional(),
  ),
  SUPABASE_SERVICE_ROLE_KEY: optionalString,
  /** Content pipeline (Fase 10): roles this process runs, e.g. "designer,copywriter"; default all. */
  CONTENT_AGENTS: optionalString,
  CONTENT_PIPELINE_ENABLED: BooleanFromString.default(true),
  /**
   * How content roles reach the model: `cli` runs Claude Code (`claude -p`) logged in with a
   * Claude subscription, no API key; `api` uses ANTHROPIC_API_KEY.
   */
  CONTENT_LLM_BACKEND: z.enum(['cli', 'api']).default('cli'),
  CLAUDE_CLI_PATH: z.string().default('claude'),
  CLAUDE_CLI_TIMEOUT_MS: z.coerce.number().int().positive().default(300_000),
  /** Weekly content calendar every Monday from 07:00 WIB (live model only). */
  CONTENT_WEEKLY_ENABLED: BooleanFromString.default(true),
  /** Pause between demo steps in scripted mode so the office animation is visible. */
  CONTENT_DEMO_STEP_MS: z.coerce.number().int().nonnegative().default(800),
  /** Approval channels (Fase 10). Each channel is used only when its variables are set. */
  TELEGRAM_BOT_TOKEN: optionalString,
  TELEGRAM_ALLOWED_CHAT_ID: optionalString,
  TELEGRAM_API_BASE: z.url().default('https://api.telegram.org'),
  /** WhatsApp via Fonnte (needs APPROVAL_LINK_SECRET and PUBLIC_SITE_URL for the link). */
  FONNTE_TOKEN: optionalString,
  FONNTE_API_BASE: z.url().default('https://api.fonnte.com'),
  APPROVER_WA: optionalString,
  WA_GROUP_ID: optionalString,
  RESEND_API_KEY: optionalString,
  RESEND_API_BASE: z.url().default('https://api.resend.com'),
  RESEND_FROM: z.string().default('Intelligo AI Office <onboarding@resend.dev>'),
  APPROVER_EMAIL: optionalString,
  APPROVAL_LINK_SECRET: optionalString,
  /** Public web URL for links in approval emails, e.g. https://office.intelligo.id */
  PUBLIC_SITE_URL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.url().optional(),
  ),
  /** Publisher (Fase 10). Only the publisher stage reads these. */
  PUBLISH_PROVIDER: z.enum(['tebar', 'meta', 'postiz']).default('tebar'),
  /** Tebar.app API (default publisher): key with write scope, kept only in the worker env. */
  TEBAR_API_KEY: optionalString,
  TEBAR_API_BASE: z.url().default('https://api.tebar.app/v1'),
  /** Comma-separated Tebar account ids used when an item names no accounts. */
  TEBAR_ACCOUNT_IDS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  META_IG_USER_ID: optionalString,
  META_ACCESS_TOKEN: optionalString,
  META_GRAPH_BASE: z.url().default('https://graph.facebook.com/v21.0'),
  POSTIZ_API_URL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.url().optional(),
  ),
  POSTIZ_API_KEY: optionalString,
  POSTIZ_INTEGRATION_ID: optionalString,
  /** Trend Scout (Fase 10): daily signals from YouTube and Reddit. */
  SCOUT_ENABLED: BooleanFromString.default(true),
  YOUTUBE_API_KEY: optionalString,
  YOUTUBE_API_BASE: z.url().default('https://www.googleapis.com/youtube/v3'),
  REDDIT_BASE: z.url().default('https://www.reddit.com'),
  /** Name of this worker process in worker_heartbeats (one row per name). */
  WORKER_NAME: z.string().min(1).max(64).default('worker-utama'),
  /** Port for the health check endpoint (Fase 8). */
  HEALTH_PORT: z.coerce.number().int().positive().default(8787),
  /**
   * Connection pool sizes. Supabase's session pooler (port 5432) allows 15 clients in total,
   * so a worker behind it needs e.g. DB_POOL_MAX=6 and PGBOSS_POOL_MAX=4.
   */
  DB_POOL_MAX: z.coerce.number().int().min(2).default(8),
  PGBOSS_POOL_MAX: z.coerce.number().int().min(2).default(10),
});
export type WorkerEnv = z.infer<typeof WorkerEnv>;
