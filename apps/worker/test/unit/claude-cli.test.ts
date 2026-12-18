import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ClaudeCliLlm, QuotaExceededError } from '../../src/llm/claude-cli';
import { LlmConfigError } from '../../src/llm/types';

const FAKE = join(__dirname, '..', 'fixtures', 'fake-claude.mjs');
const LOG = join(__dirname, '..', 'fixtures', '.fake-claude.log');
const schema = z.object({ ok: z.boolean() });
const request = {
  model: 'model-x',
  system: 'Kamu copywriter.',
  prompt: 'Tulis caption.',
  jsonSchema: { type: 'object' },
  schema,
  maxTokens: 100,
};

function llm(mode: string, extra: Record<string, string> = {}): ClaudeCliLlm {
  return new ClaudeCliLlm({
    path: FAKE,
    timeoutMs: 10_000,
    env: { FAKE_CLAUDE_MODE: mode, FAKE_CLAUDE_LOG: LOG, ...extra },
  });
}

afterEach(() => rmSync(LOG, { force: true }));

describe('ClaudeCliLlm', () => {
  it('returns validated JSON, passes the prompt on stdin and disables tools', async () => {
    const result = await llm('ok').json(request);
    expect(result.value).toEqual({ ok: true });
    expect(result.messages[0]?.model).toBe('cli:claude-test');
    const call = JSON.parse(readFileSync(LOG, 'utf8').trim()) as { args: string[]; stdin: string };
    expect(call.stdin).toBe('Tulis caption.');
    expect(call.args).toEqual(expect.arrayContaining(['-p', '--model', 'model-x', '--tools', '']));
    expect(call.args).toContain('--no-session-persistence');
  });

  it('puts images in the working folder and allows only Read', async () => {
    const result = await llm('ok').json({
      ...request,
      images: [{ mediaType: 'image/jpeg', data: Buffer.from('jpg').toString('base64') }],
    });
    expect(result.value).toEqual({ ok: true });
    const call = JSON.parse(readFileSync(LOG, 'utf8').trim()) as {
      args: string[];
      stdin: string;
      files: string[];
    };
    expect(call.files).toEqual(['gambar-1.jpg']);
    expect(call.args).toEqual(
      expect.arrayContaining(['--tools', 'Read', '--allowedTools', 'Read']),
    );
    expect(call.stdin).toContain('./gambar-1.jpg');
    expect(call.stdin).toContain('Tulis caption.');
  });

  it('retries once with the validation error when the answer is not valid JSON', async () => {
    const result = await llm('invalid-once').json(request);
    expect(result.value).toEqual({ ok: true });
    expect(readFileSync(LOG, 'utf8').trim().split('\n')).toHaveLength(2);
  });

  it('returns an error after two invalid answers', async () => {
    const result = await llm('ok', { FAKE_CLAUDE_OUTPUT: '{"ok":"ya"}' }).json(request);
    expect(result.value).toBeNull();
    expect(result.error).toBeTruthy();
  });

  it('signals an exhausted subscription quota', async () => {
    await expect(llm('quota').json(request)).rejects.toBeInstanceOf(QuotaExceededError);
  });

  it('signals a missing login', async () => {
    await expect(llm('auth').json(request)).rejects.toBeInstanceOf(LlmConfigError);
  });

  it('reports a missing CLI binary clearly', async () => {
    const missing = new ClaudeCliLlm({ path: '/nonexistent/claude', timeoutMs: 1000 });
    await expect(missing.json(request)).rejects.toBeInstanceOf(LlmConfigError);
  });
});
