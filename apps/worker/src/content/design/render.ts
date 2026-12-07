import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { ReactElement, ReactNode } from 'react';
import satori, { type SatoriOptions } from 'satori';
import sharp from 'sharp';
import { BRAND } from './palette';
import { SLIDE_HEIGHT, SLIDE_WIDTH, type SlideSpec } from './template';

const require = createRequire(import.meta.url);

/** Same type families as the web UI: Bricolage Grotesque headings, Figtree body. */
function loadFonts(): SatoriOptions['fonts'] {
  const font = (pkg: string, file: string): Buffer =>
    readFileSync(resolve(require.resolve(`${pkg}/package.json`), '..', 'files', file));
  return [
    {
      name: 'Bricolage',
      data: font('@fontsource/bricolage-grotesque', 'bricolage-grotesque-latin-800-normal.woff'),
      weight: 800,
      style: 'normal',
    },
    {
      name: 'Figtree',
      data: font('@fontsource/figtree', 'figtree-latin-400-normal.woff'),
      weight: 400,
      style: 'normal',
    },
    {
      name: 'Figtree',
      data: font('@fontsource/figtree', 'figtree-latin-600-normal.woff'),
      weight: 600,
      style: 'normal',
    },
  ];
}

let fonts: SatoriOptions['fonts'] | undefined;

/** Mascot poses live in apps/web/public/mascot/<pose>.png; a missing file is simply skipped. */
export const MASCOT_DIR = resolve(import.meta.dirname, '../../../../web/public/mascot');

function mascotDataUri(pose: SlideSpec['mascot']): string | undefined {
  if (!pose) return undefined;
  const file = resolve(MASCOT_DIR, `${pose}.png`);
  return existsSync(file)
    ? `data:image/png;base64,${readFileSync(file).toString('base64')}`
    : undefined;
}

type Style = Record<string, string | number>;

const PAD = 88;
const INNER = SLIDE_WIDTH - PAD * 2;

/** Plain element objects (no React runtime): satori only needs type, props, and key. */
const el = (
  type: string,
  style: Style,
  children?: ReactNode,
  extra: Record<string, unknown> = {},
): ReactElement => ({
  type,
  key: null,
  props: {
    style: { display: 'flex', ...style },
    ...extra,
    ...(children === undefined ? {} : { children }),
  },
});

function slideElement(
  spec: SlideSpec,
  index: number,
  total: number,
  illustration?: string,
): ReactElement {
  const mascot = mascotDataUri(spec.mascot);
  const big = spec.kind !== 'content';
  return el(
    'div',
    {
      width: SLIDE_WIDTH,
      height: SLIDE_HEIGHT,
      flexDirection: 'column',
      backgroundColor: spec.background,
      color: spec.text,
      fontFamily: 'Figtree',
      padding: PAD,
      boxSizing: 'border-box',
      position: 'relative',
    },
    [
      el(
        'div',
        { justifyContent: 'space-between', alignItems: 'center', fontSize: 30, fontWeight: 600 },
        [
          el('div', { color: spec.text }, 'INTELLIGO.ID'),
          el('div', { color: spec.accent }, `${index + 1}/${total}`),
        ],
      ),
      illustration
        ? el(
            'img',
            { width: 904, height: 520, borderRadius: 32, marginTop: 56, objectFit: 'cover' },
            undefined,
            {
              src: illustration,
              width: 904,
              height: 520,
            },
          )
        : el('div', { height: 120 }),
      el('div', {
        width: 120,
        height: 14,
        backgroundColor: spec.accent,
        borderRadius: 7,
        marginTop: 56,
      }),
      el(
        'div',
        {
          fontFamily: 'Bricolage',
          fontWeight: 800,
          fontSize: big ? 92 : 80,
          lineHeight: 1.05,
          marginTop: 36,
        },
        spec.heading,
      ),
      spec.body
        ? el(
            'div',
            {
              width: mascot ? INNER - 320 : INNER,
              flexWrap: 'wrap',
              fontSize: 44,
              lineHeight: 1.3,
              marginTop: 32,
              fontWeight: 400,
            },
            spec.body,
          )
        : el('div', {}),
      el(
        'div',
        {
          width: mascot ? INNER - 320 : INNER,
          flexDirection: 'column',
          marginTop: 'auto',
          gap: 12,
          fontSize: 38,
          fontWeight: 600,
        },
        spec.facts.map((fact) => el('div', { color: spec.text }, fact)),
      ),
      mascot
        ? el(
            'img',
            { position: 'absolute', right: 56, bottom: 56, width: 300, height: 300 },
            undefined,
            {
              src: mascot,
              width: 300,
              height: 300,
            },
          )
        : el('div', {}),
    ],
  );
}

/** Renders one slide to a 1080x1350 JPEG (Instagram 4:5). */
export async function renderSlide(
  spec: SlideSpec,
  index: number,
  total: number,
  illustration?: { bytes: Buffer; contentType: string },
): Promise<Buffer> {
  fonts ??= loadFonts();
  const svg = await satori(
    slideElement(
      spec,
      index,
      total,
      illustration
        ? `data:${illustration.contentType};base64,${illustration.bytes.toString('base64')}`
        : undefined,
    ),
    { width: SLIDE_WIDTH, height: SLIDE_HEIGHT, fonts },
  );
  return sharp(Buffer.from(svg))
    .flatten({ background: BRAND.white })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
}
