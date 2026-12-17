import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { ReactElement, ReactNode } from 'react';
import satori, { type SatoriOptions } from 'satori';
import sharp from 'sharp';
import { BRAND } from './palette';
import { SLIDE_HEIGHT, SLIDE_WIDTH, type SlideSpec } from './template';

const require = createRequire(import.meta.url);

/** Inter for every text on the slides (content office spec). */
function loadFonts(): SatoriOptions['fonts'] {
  const font = (file: string): Buffer =>
    readFileSync(resolve(require.resolve('@fontsource/inter/package.json'), '..', 'files', file));
  return [
    { name: 'Inter', data: font('inter-latin-800-normal.woff'), weight: 800, style: 'normal' },
    { name: 'Inter', data: font('inter-latin-900-italic.woff'), weight: 900, style: 'italic' },
    { name: 'Inter', data: font('inter-latin-400-normal.woff'), weight: 400, style: 'normal' },
    { name: 'Inter', data: font('inter-latin-600-normal.woff'), weight: 600, style: 'normal' },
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

/** Last words of a heading get the orange pill highlight seen on the feed. */
export function splitHighlight(heading: string): { lead: string; highlight: string } {
  const words = heading.trim().split(/\s+/);
  if (words.length < 3) return { lead: '', highlight: heading.trim() };
  const take = words.length >= 6 ? 3 : 2;
  return { lead: words.slice(0, -take).join(' '), highlight: words.slice(-take).join(' ') };
}

const pill = (text: string, size: number, style: Style = {}): ReactElement =>
  el(
    'div',
    {
      backgroundColor: BRAND.orange,
      color: BRAND.white,
      borderRadius: 999,
      padding: `${Math.round(size * 0.18)}px ${Math.round(size * 0.45)}px`,
      fontSize: size,
      fontWeight: 900,
      fontStyle: 'italic',
      alignSelf: 'flex-start',
      ...style,
    },
    text,
  );

function slideElement(
  spec: SlideSpec,
  index: number,
  total: number,
  illustration?: string,
  photoSlot = false,
): ReactElement {
  const mascot = mascotDataUri(spec.mascot);
  const big = spec.kind !== 'content';
  const { lead, highlight } = splitHighlight(spec.heading);
  const headingSize = big ? 84 : 72;
  // Content slides show their illustration under the text; the cover shows it on top.
  const below = spec.kind === 'content' && Boolean(illustration);
  const visual =
    illustration && !below
      ? el(
          'img',
          { width: INNER, height: 480, borderRadius: 32, marginTop: 40, objectFit: 'cover' },
          undefined,
          {
            src: illustration,
            width: INNER,
            height: 480,
          },
        )
      : photoSlot
        ? el('div', { width: INNER, height: 520, marginTop: 56 })
        : null;
  return el(
    'div',
    {
      width: SLIDE_WIDTH,
      height: SLIDE_HEIGHT,
      flexDirection: 'column',
      backgroundColor: spec.background,
      backgroundImage: `linear-gradient(160deg, ${BRAND.blue} 0%, ${spec.background} 70%)`,
      color: spec.text,
      fontFamily: 'Inter',
      padding: PAD,
      boxSizing: 'border-box',
      position: 'relative',
    },
    [
      el(
        'div',
        { justifyContent: 'space-between', alignItems: 'center', fontSize: 30, fontWeight: 600 },
        [
          // Space for the official logo, pasted by the Finisher (never rendered as text).
          el('div', { width: 300, height: 60 }),
          el(
            'div',
            {
              border: `3px solid ${BRAND.white}`,
              borderRadius: 999,
              padding: '4px 18px',
              color: BRAND.white,
            },
            `${index + 1}/${total}`,
          ),
        ],
      ),
      visual ?? el('div', { height: 40 }),
      spec.eyebrow
        ? el('div', { marginTop: 40, alignItems: 'center', gap: 16 }, [
            pill(spec.eyebrow, 34),
            el('div', {
              width: 56,
              height: 10,
              backgroundColor: spec.accent,
              borderRadius: 5,
              transform: 'rotate(-30deg)',
            }),
          ])
        : el('div', {}),
      el(
        'div',
        {
          flexDirection: 'column',
          width: INNER,
          marginTop: 28,
          fontWeight: 900,
          fontStyle: 'italic',
          fontSize: headingSize,
          lineHeight: 1.08,
        },
        [
          lead ? el('div', { flexWrap: 'wrap', width: INNER }, lead) : el('div', {}),
          pill(highlight, headingSize, { marginTop: 12, maxWidth: INNER, flexWrap: 'wrap' }),
        ],
      ),
      spec.body
        ? el(
            'div',
            {
              width: mascot ? INNER - 320 : INNER,
              flexWrap: 'wrap',
              fontSize: 40,
              lineHeight: 1.3,
              marginTop: 36,
              fontWeight: 600,
              backgroundColor: BRAND.white,
              color: BRAND.navy,
              borderRadius: 28,
              padding: '28px 36px',
              boxSizing: 'border-box',
            },
            spec.body,
          )
        : el('div', {}),
      below && illustration
        ? el(
            'img',
            { width: INNER, height: 420, borderRadius: 32, marginTop: 36, objectFit: 'cover' },
            undefined,
            { src: illustration, width: INNER, height: 420 },
          )
        : el('div', {}),
      el(
        'div',
        {
          width: mascot ? INNER - 320 : INNER,
          flexDirection: 'column',
          marginTop: 'auto',
          gap: 10,
          fontSize: 36,
          fontWeight: 600,
        },
        [
          ...spec.facts.map((fact) => el('div', { color: spec.text }, fact)),
          el(
            'div',
            {
              alignSelf: 'center',
              marginTop: 18,
              border: `2px solid ${BRAND.white}`,
              borderRadius: 999,
              padding: '6px 28px',
              fontSize: 26,
              color: BRAND.white,
            },
            'www.intelligo.id',
          ),
        ],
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
  /** Leave the illustration box empty: the Finisher places a real photo there. */
  slot?: 'photo-slot',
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
      slot === 'photo-slot',
    ),
    { width: SLIDE_WIDTH, height: SLIDE_HEIGHT, fonts },
  );
  return sharp(Buffer.from(svg))
    .flatten({ background: BRAND.white })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
}
