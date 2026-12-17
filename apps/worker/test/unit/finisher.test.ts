import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { BRAND } from '../../src/content/design/palette';
import { finishSlide, logoFile, speakerFile } from '../../src/content/design/finisher';
import { CodexImageClient } from '../../src/llm/codex-image';
import { QuotaExceededError } from '../../src/llm/claude-cli';
import { LlmConfigError } from '../../src/llm/types';
import { ImageError } from '../../src/llm/image';

const FAKE = join(__dirname, '..', 'fixtures', 'fake-codex.mjs');
const LOG = join(__dirname, '..', 'fixtures', '.fake-codex.log');
afterEach(() => rmSync(LOG, { force: true }));

const blank = (color: string) =>
  sharp({ create: { width: 1080, height: 1350, channels: 3, background: color } })
    .png()
    .toBuffer();

describe('finisher', () => {
  it('outputs feed 1080x1350, square 1080x1080 and story 1080x1920 JPEGs', async () => {
    const out = await finishSlide({ slide: await blank(BRAND.navy), background: BRAND.navy });
    const sizes = await Promise.all(
      (['feed', 'square', 'story'] as const).map(async (k) => {
        const m = await sharp(out[k]).metadata();
        return [m.format, m.width, m.height];
      }),
    );
    expect(sizes).toEqual([
      ['jpeg', 1080, 1350],
      ['jpeg', 1080, 1080],
      ['jpeg', 1080, 1920],
    ]);
  });

  it('pastes the official logo from brand/ (the pixels change where the logo goes)', async () => {
    const slide = await blank(BRAND.navy);
    const out = await finishSlide({ slide, background: BRAND.navy });
    const region = { left: 88, top: 88, width: 300, height: 60 };
    const before = await sharp(await sharp(slide).extract(region).toBuffer()).stats();
    const after = await sharp(await sharp(out.feed).extract(region).toBuffer()).stats();
    expect(after.channels[0]?.max).toBeGreaterThan((before.channels[0]?.max ?? 0) + 50);
    // Dark navy pages always get the full white logo.
    expect(logoFile(BRAND.navy)).toMatch(/logos\/horizontal-white\.png$/);
    expect(logoFile('#ffffff')).toMatch(/logos\/horizontal-color\.png$/);
    expect(logoFile(BRAND.orange)).toMatch(/logos\/horizontal-white\.png$/);
  });

  it('places a real speaker photo as-is and only accepts safe slugs', async () => {
    const photo = await sharp({
      create: { width: 400, height: 400, channels: 3, background: '#00ff00' },
    })
      .jpeg()
      .toBuffer();
    const out = await finishSlide({
      slide: await blank('#ffffff'),
      background: '#ffffff',
      speakerPhoto: photo,
    });
    const crop = await sharp(out.feed)
      .extract({ left: 400, top: 400, width: 50, height: 50 })
      .toBuffer();
    const stats = await sharp(crop).stats();
    expect(stats.channels[1]?.mean).toBeGreaterThan(200);
    expect(stats.channels[0]?.mean).toBeLessThan(60);
    expect(speakerFile('../etc/passwd')).toBeUndefined();
    expect(speakerFile('tidak-ada')).toBeUndefined();
  });
});

describe('CodexImageClient', () => {
  const client = (mode: string) =>
    new CodexImageClient({
      path: FAKE,
      timeoutMs: 10_000,
      env: { FAKE_CODEX_MODE: mode, FAKE_CODEX_LOG: LOG },
    });

  it('returns the image Codex saved, asks for $imagegen and runs sandboxed', async () => {
    const image = await client('ok').generate({ prompt: 'Topik: SQL', seed: 1 });
    expect(image.contentType).toBe('image/jpeg');
    expect(image.model).toBe('codex:imagegen');
    expect((await sharp(image.bytes).metadata()).format).toBe('jpeg');
    const call = JSON.parse(readFileSync(LOG, 'utf8').trim()) as { args: string[]; stdin: string };
    expect(call.stdin).toContain('$imagegen');
    expect(call.stdin).toContain('Topik: SQL');
    expect(call.args).toEqual(expect.arrayContaining(['exec', '--sandbox', 'workspace-write']));
  });

  it('maps quota, login and missing-image failures', async () => {
    await expect(client('quota').generate({ prompt: 'x', seed: 1 })).rejects.toBeInstanceOf(
      QuotaExceededError,
    );
    await expect(client('auth').generate({ prompt: 'x', seed: 1 })).rejects.toBeInstanceOf(
      LlmConfigError,
    );
    await expect(client('none').generate({ prompt: 'x', seed: 1 })).rejects.toBeInstanceOf(
      ImageError,
    );
  });
});
