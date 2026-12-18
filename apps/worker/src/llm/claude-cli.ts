import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { validateJson } from './json';
import {
  LlmConfigError,
  type JsonRequest,
  type JsonResult,
  type LlmClient,
  type LlmMessage,
} from './types';

/** The subscription quota ran out: the stage waits instead of failing (content office spec 4). */
export class QuotaExceededError extends Error {
  override readonly name = 'QuotaExceededError';
}

export class CliError extends Error {}

const CliResult = z
  .object({
    is_error: z.boolean().optional(),
    subtype: z.string().optional(),
    result: z.string().optional(),
    structured_output: z.unknown().optional(),
    usage: z
      .object({
        input_tokens: z.number().optional(),
        output_tokens: z.number().optional(),
        cache_read_input_tokens: z.number().optional(),
        cache_creation_input_tokens: z.number().optional(),
      })
      .passthrough()
      .optional(),
    modelUsage: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

const QUOTA =
  /usage limit|limit reached|hit your limit|rate limit|quota|too many requests|529|overloaded/i;
const AUTH =
  /not logged in|invalid api key|please run \/login|authentication|unauthorized|oauth token/i;

export interface CliOptions {
  path: string;
  timeoutMs: number;
  /** Extra environment for the child (tests); the worker's own environment is inherited. */
  env?: Record<string, string>;
}

interface CliRun {
  stdout: string;
  stderr: string;
  code: number | null;
}

function run(
  options: CliOptions,
  args: string[],
  input: string,
  signal?: AbortSignal,
  files: ReadonlyArray<{ name: string; bytes: Buffer }> = [],
): Promise<CliRun> {
  // An empty working directory: the repository's CLAUDE.md and settings never leak into prompts.
  // Images for the request are the only files in it.
  const cwd = mkdtempSync(join(tmpdir(), 'intelligo-claude-'));
  for (const file of files) writeFileSync(join(cwd, file.name), file.bytes);
  return new Promise((resolve, reject) => {
    const child = spawn(options.path, args, {
      cwd,
      env: { ...process.env, ...options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), options.timeoutMs);
    signal?.addEventListener('abort', () => child.kill('SIGTERM'));
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? new LlmConfigError(
              `Claude Code CLI tidak ditemukan (${options.path}). Pasang dan login dulu di worker.`,
            )
          : error,
      );
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code });
    });
    child.stdin.end(input);
  });
}

/**
 * Content roles through Claude Code headless mode (`claude -p`), logged in with a Claude
 * subscription (`claude setup-token` / CLAUDE_CODE_OAUTH_TOKEN), so no API key is needed.
 * Tools are disabled: the model only answers with JSON validated by Zod.
 */
export class ClaudeCliLlm implements LlmClient {
  readonly mode = 'live' as const;

  constructor(private readonly options: CliOptions) {}

  turn(): Promise<LlmMessage> {
    return Promise.reject(
      new LlmConfigError('Mode CLI hanya untuk peran konten (JSON); tugas kantor memakai API.'),
    );
  }

  async json<T>(request: JsonRequest<T>): Promise<JsonResult<T>> {
    // Images go into the empty working directory and the model may only Read files there.
    const files = (request.images ?? []).map((image, index) => ({
      name: `gambar-${index + 1}.${image.mediaType === 'image/png' ? 'png' : 'jpg'}`,
      bytes: Buffer.from(image.data, 'base64'),
    }));
    const args = [
      '-p',
      '--output-format',
      'json',
      '--model',
      request.model,
      '--system-prompt',
      request.system,
      '--json-schema',
      JSON.stringify(request.jsonSchema),
      '--tools',
      files.length > 0 ? 'Read' : '',
      ...(files.length > 0 ? ['--allowedTools', 'Read'] : []),
      '--no-session-persistence',
      '--strict-mcp-config',
    ];
    const messages: LlmMessage[] = [];
    const intro =
      files.length > 0
        ? `Sebelum menjawab, buka dan lihat gambar berikut dengan tool Read (path relatif dari folder kerja): ${files.map((f) => `./${f.name}`).join(', ')}.\n\n`
        : '';
    const basePrompt = `${intro}${request.prompt}`;
    let prompt = basePrompt;
    let lastError = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const out = await run(this.options, args, prompt, request.signal, files);
      const parsed = CliResult.safeParse(safeJson(out.stdout));
      const text = `${parsed.success ? (parsed.data.result ?? '') : out.stdout} ${out.stderr}`;
      if (!parsed.success || parsed.data.is_error || out.code !== 0) {
        if (QUOTA.test(text))
          throw new QuotaExceededError(
            `Kuota langganan Claude habis: ${text.trim().slice(0, 200)}`,
          );
        if (AUTH.test(text))
          throw new LlmConfigError(
            'Claude Code belum login di worker. Jalankan `claude setup-token` lalu isi CLAUDE_CODE_OAUTH_TOKEN.',
          );
        throw new CliError(
          `Claude Code gagal (exit ${out.code ?? '?'}): ${text.trim().slice(0, 300)}`,
        );
      }
      const data = parsed.data;
      const model = Object.keys(data.modelUsage ?? {})[0] ?? request.model;
      messages.push({
        id: `cli_${Date.now()}`,
        model: `cli:${model}`,
        usage: {
          input_tokens: data.usage?.input_tokens ?? 0,
          output_tokens: data.usage?.output_tokens ?? 0,
          cache_read_input_tokens: data.usage?.cache_read_input_tokens ?? 0,
          cache_creation_input_tokens: data.usage?.cache_creation_input_tokens ?? 0,
        },
      } as unknown as LlmMessage);
      const candidate =
        data.structured_output !== undefined
          ? JSON.stringify(data.structured_output)
          : (data.result ?? '');
      const result = validateJson(request.schema, candidate);
      if (result.ok) return { value: result.value, messages };
      lastError = result.error;
      prompt = `${basePrompt}\n\nJawaban sebelumnya tidak valid: ${result.error}. Balas ulang hanya dengan JSON yang valid sesuai skema.`;
    }
    return { value: null, messages, error: lastError };
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text.trim());
  } catch {
    return null;
  }
}
