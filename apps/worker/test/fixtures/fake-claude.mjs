#!/usr/bin/env node
// Stand-in for `claude -p --output-format json`. Behaviour comes from FAKE_CLAUDE_MODE.
import { appendFileSync, readdirSync } from 'node:fs';

let stdin = '';
process.stdin.on('data', (c) => (stdin += c));
process.stdin.on('end', () => {
  const args = process.argv.slice(2);
  if (process.env.FAKE_CLAUDE_LOG)
    appendFileSync(
      process.env.FAKE_CLAUDE_LOG,
      JSON.stringify({ args, stdin, files: readdirSync(process.cwd()) }) + '\n',
    );
  const mode = process.env.FAKE_CLAUDE_MODE ?? 'ok';
  const usage = {
    input_tokens: 10,
    output_tokens: 20,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  };
  const base = { type: 'result', usage, modelUsage: { 'claude-test': {} }, total_cost_usd: 0.01 };
  if (mode === 'quota') {
    process.stdout.write(
      JSON.stringify({
        ...base,
        is_error: true,
        subtype: 'error',
        result: 'Claude AI usage limit reached|1765000000',
      }),
    );
    process.exit(1);
  }
  if (mode === 'auth') {
    process.stdout.write(
      JSON.stringify({ ...base, is_error: true, result: 'Invalid API key · Please run /login' }),
    );
    process.exit(1);
  }
  const output = process.env.FAKE_CLAUDE_OUTPUT ?? '{"ok":true}';
  const invalidFirst = mode === 'invalid-once' && !stdin.includes('tidak valid');
  if (invalidFirst) {
    process.stdout.write(
      JSON.stringify({ ...base, is_error: false, subtype: 'success', result: 'bukan json' }),
    );
    return;
  }
  process.stdout.write(
    JSON.stringify({
      ...base,
      is_error: false,
      subtype: 'success',
      result: output,
      structured_output: JSON.parse(output),
    }),
  );
});
