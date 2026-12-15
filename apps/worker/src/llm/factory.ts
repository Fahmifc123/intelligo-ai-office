import type { WorkerEnv } from '@intelligo/shared/env';
import { AnthropicLlm } from './anthropic';
import { ClaudeCliLlm } from './claude-cli';
import { ScriptedLlm } from './scripted';
import { LlmConfigError, type JsonResult, type LlmClient, type LlmMessage } from './types';

/** Used when no API key is configured: office features keep working, tasks fail clearly. */
class MissingKeyLlm implements LlmClient {
  readonly mode = 'live' as const;
  private readonly error =
    'ANTHROPIC_API_KEY belum diisi di worker. Isi di .env lalu restart worker.';
  async turn(): Promise<LlmMessage> {
    throw new LlmConfigError(this.error);
  }
  async json<T>(): Promise<JsonResult<T>> {
    throw new LlmConfigError(this.error);
  }
}

export function createLlm(env: WorkerEnv): LlmClient {
  if (env.LLM_MODE === 'scripted') return new ScriptedLlm();
  if (!env.ANTHROPIC_API_KEY) return new MissingKeyLlm();
  return new AnthropicLlm(env.ANTHROPIC_API_KEY);
}

/**
 * Text roles of the content office (strategist, copywriter). Default is the Claude Code CLI
 * logged in with a subscription, so the pipeline needs no API key.
 */
export function createContentLlm(env: WorkerEnv, fallback: LlmClient): LlmClient {
  if (fallback.mode === 'scripted' || env.CONTENT_LLM_BACKEND === 'api') return fallback;
  return new ClaudeCliLlm({ path: env.CLAUDE_CLI_PATH, timeoutMs: env.CLAUDE_CLI_TIMEOUT_MS });
}
