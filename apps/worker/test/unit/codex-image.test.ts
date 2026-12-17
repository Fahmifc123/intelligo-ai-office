import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { codexImagesDir, newestImage } from '../../src/llm/codex-image';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function file(dir: string, name: string, mtimeMs: number): string {
  const path = join(dir, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, 'x');
  utimesSync(path, mtimeMs / 1000, mtimeMs / 1000);
  return path;
}

describe('Codex image lookup', () => {
  it('finds the newest image written after the run started in generated_images', () => {
    const home = mkdtempSync(join(tmpdir(), 'codex-home-'));
    dirs.push(home);
    const images = codexImagesDir({ CODEX_HOME: home });
    expect(images).toBe(join(home, 'generated_images'));
    file(images, 'old/exec-1.png', 1_000_000);
    const fresh = file(images, 'run/exec-2.png', 2_000_000);
    file(images, 'run/notes.txt', 3_000_000);
    expect(newestImage(images, 1_500_000)).toBe(fresh);
    expect(newestImage(images, 2_500_000)).toBeUndefined();
  });

  it('falls back to ~/.codex and tolerates a missing folder', () => {
    expect(codexImagesDir({ HOME: '/home/intelligo' })).toBe(
      '/home/intelligo/.codex/generated_images',
    );
    expect(newestImage('/nonexistent/codex/generated_images')).toBeUndefined();
  });
});
