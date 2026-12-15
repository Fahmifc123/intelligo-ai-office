import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import sharp from 'sharp';
import { QuotaExceededError } from './claude-cli';
import { ImageError, type GeneratedImage, type ImageClient, type ImageRequest } from './image';
import { LlmConfigError } from './types';

export interface CodexOptions {
  path: string;
  timeoutMs: number;
  env?: Record<string, string>;
}

const QUOTA = /usage limit|rate limit|quota|too many requests|limit reached/i;
const AUTH = /not logged in|login required|unauthorized|please (run|log)|authentication/i;
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);

function newestImage(dir: string): string | undefined {
  let best: { file: string; time: number } | undefined;
  const walk = (current: string, depth: number): void => {
    for (const name of readdirSync(current)) {
      const file = join(current, name);
      const stat = statSync(file);
      if (stat.isDirectory() && depth < 3) walk(file, depth + 1);
      else if (stat.isFile() && IMAGE_EXT.has(extname(name).toLowerCase())) {
        if (!best || stat.mtimeMs > best.time) best = { file, time: stat.mtimeMs };
      }
    }
  };
  walk(dir, 0);
  return best?.file;
}

/**
 * Cover illustrations through Codex CLI (`codex exec` + the `$imagegen` skill), logged in with
 * a ChatGPT plan: no image API key. Codex runs in an empty scratch folder and must save exactly
 * one image there; the result is normalised to JPEG.
 */
export class CodexImageClient implements ImageClient {
  readonly mode = 'live' as const;

  constructor(private readonly options: CodexOptions) {}

  async generate(request: ImageRequest): Promise<GeneratedImage> {
    const dir = mkdtempSync(join(tmpdir(), 'intelligo-codex-'));
    const prompt = [
      'Gunakan $imagegen untuk membuat SATU gambar ilustrasi, lalu simpan sebagai file',
      '`ilustrasi.png` di folder kerja saat ini. Jangan membuat file lain dan jangan menjalankan',
      'perintah lain selain yang perlu untuk menyimpan gambar itu.',
      '',
      request.prompt,
    ].join('\n');
    try {
      const out = await new Promise<{ code: number | null; text: string }>((resolve, reject) => {
        const child = spawn(
          this.options.path,
          ['exec', '--skip-git-repo-check', '--sandbox', 'workspace-write', '-C', dir, '-'],
          {
            cwd: dir,
            env: { ...process.env, ...this.options.env },
            stdio: ['pipe', 'pipe', 'pipe'],
          },
        );
        let text = '';
        const timer = setTimeout(() => child.kill('SIGTERM'), this.options.timeoutMs);
        child.stdout.on('data', (c: Buffer) => (text += c.toString('utf8')));
        child.stderr.on('data', (c: Buffer) => (text += c.toString('utf8')));
        child.on('error', (error) => {
          clearTimeout(timer);
          reject(
            (error as NodeJS.ErrnoException).code === 'ENOENT'
              ? new LlmConfigError(
                  `Codex CLI tidak ditemukan (${this.options.path}). Pasang dan login dulu di worker.`,
                )
              : error,
          );
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          resolve({ code, text });
        });
        child.stdin.end(prompt);
      });
      const file = newestImage(dir);
      if (!file) {
        if (QUOTA.test(out.text))
          throw new QuotaExceededError(`Kuota Codex habis: ${out.text.trim().slice(-200)}`);
        if (AUTH.test(out.text))
          throw new LlmConfigError('Codex belum login di worker. Jalankan `codex login` di VPS.');
        throw new ImageError(
          `Codex tidak menghasilkan gambar (exit ${out.code ?? '?'}): ${out.text.trim().slice(-300)}`,
        );
      }
      const bytes = await sharp(readFileSync(file))
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 90 })
        .toBuffer();
      return { bytes, contentType: 'image/jpeg', model: 'codex:imagegen' };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
