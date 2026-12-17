import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp, { type OverlayOptions } from 'sharp';
import { SLIDE_HEIGHT, SLIDE_WIDTH } from './template';

/** Official brand files (repo root `brand/`), pasted by code; never drawn by a model. */
export const BRAND_DIR = resolve(import.meta.dirname, '../../../../../brand');

export const OUTPUT_SIZES = {
  feed: { width: SLIDE_WIDTH, height: SLIDE_HEIGHT },
  square: { width: 1080, height: 1080 },
  story: { width: 1080, height: 1920 },
} as const;
export type OutputSize = keyof typeof OUTPUT_SIZES;

const LOGO_WIDTH = 300;
const LOGO_TOP = 88;
const LOGO_LEFT = 88;
/** Speaker photo box on the cover (left column under the header). */
export const SPEAKER_BOX = { left: 88, top: 204, width: 904, height: 520 } as const;

function luminance(hex: string): number {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

/**
 * Picks the official logo variant for a background: white on orange (never navy text on
 * orange), full color on light pages, and full white on dark navy (brand rule).
 */
export function logoFile(background: string, dir = BRAND_DIR): string {
  const hex = background.replace('#', '').toUpperCase();
  const n = Number.parseInt(hex, 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const orange = r > 200 && g < 140 && b < 80;
  const pick = (variant: string, fallback: string): string => {
    const file = resolve(dir, 'logos', `${variant}.png`);
    return existsSync(file) ? file : resolve(dir, fallback);
  };
  if (orange) return pick('horizontal-white', 'logo-dark-bg.png');
  if (luminance(background) < 0.5) return pick('horizontal-white', 'logo-dark-bg.png');
  return pick('horizontal-color', 'logo-light-bg.png');
}

/** Slug of a speaker photo in brand/speakers; only safe file names, never a path. */
export function speakerFile(slug: string, dir = BRAND_DIR): string | undefined {
  if (!/^[a-z0-9-]{1,64}$/.test(slug)) return undefined;
  for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
    const file = resolve(dir, 'speakers', `${slug}.${ext}`);
    if (existsSync(file)) return file;
  }
  return undefined;
}

export interface FinishInput {
  /** Rendered 1080x1350 slide (JPEG or PNG). */
  slide: Buffer;
  background: string;
  /** Real photo placed as-is (cover crop + resize only) in SPEAKER_BOX. */
  speakerPhoto?: Buffer;
  brandDir?: string;
}

/**
 * Finisher: pastes the official logo and an optional real speaker photo onto the rendered
 * slide, then lays the 4:5 slide out for every Instagram size on the slide's own background.
 */
export async function finishSlide(input: FinishInput): Promise<Record<OutputSize, Buffer>> {
  const dir = input.brandDir ?? BRAND_DIR;
  const layers: OverlayOptions[] = [];
  const logo = logoFile(input.background, dir);
  if (!existsSync(logo)) throw new Error(`Logo resmi tidak ditemukan: ${logo}`);
  layers.push({
    input: await sharp(readFileSync(logo)).resize({ width: LOGO_WIDTH }).png().toBuffer(),
    top: LOGO_TOP,
    left: LOGO_LEFT,
  });
  if (input.speakerPhoto) {
    const mask = Buffer.from(
      `<svg width="${SPEAKER_BOX.width}" height="${SPEAKER_BOX.height}"><rect width="100%" height="100%" rx="32" ry="32"/></svg>`,
    );
    layers.push({
      input: await sharp(input.speakerPhoto)
        .rotate()
        .resize(SPEAKER_BOX.width, SPEAKER_BOX.height, { fit: 'cover', position: 'attention' })
        .composite([{ input: mask, blend: 'dest-in' }])
        .png()
        .toBuffer(),
      top: SPEAKER_BOX.top,
      left: SPEAKER_BOX.left,
    });
  }
  const feed = await sharp(input.slide)
    .resize(SLIDE_WIDTH, SLIDE_HEIGHT)
    .composite(layers)
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
  const place = async (size: OutputSize): Promise<Buffer> => {
    const { width, height } = OUTPUT_SIZES[size];
    return sharp(feed)
      .resize(width, height, { fit: 'contain', background: input.background })
      .flatten({ background: input.background })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer();
  };
  return { feed, square: await place('square'), story: await place('story') };
}
