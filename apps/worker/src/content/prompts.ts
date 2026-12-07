import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { ContentRole } from '@intelligo/shared';

/** Repository folder with one prompt per role (agents/prompts/<role>.md). */
export const DEFAULT_PROMPTS_DIR = resolve(import.meta.dirname, '../../../../agents/prompts');

/**
 * Reads the role's prompt from disk on every call, so editing the file changes the next job
 * without a redeploy or restart (spec section 6).
 */
export async function loadRolePrompt(
  role: ContentRole,
  dir = DEFAULT_PROMPTS_DIR,
): Promise<string> {
  return readFile(resolve(dir, `${role}.md`), 'utf8');
}
