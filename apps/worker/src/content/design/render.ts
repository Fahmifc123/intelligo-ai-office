import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { ReactElement, ReactNode } from 'react';
import satori, { type SatoriOptions } from 'satori';
import sharp from 'sharp';
import { BRAND, luminance } from './palette';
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
/** Crop height for a text-first picture; on the page it stretches to fill the free space. */
const TEXT_FIRST_ART_HEIGHT = 420;
/** Smallest picture height on a text-first page; the text shrinks before the picture does. */
const TEXT_FIRST_ART_MIN = 300;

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

/** Editorial "Catatan Mentor" page: bold type, brush highlight, accent bar; no generated art. */
function textFirstElement(
  spec: SlideSpec,
  index: number,
  total: number,
  illustration?: string,
): ReactElement {
  const dark = spec.kind === 'cta';
  const ink = dark ? BRAND.white : BRAND.navy;
  const soft = dark ? '#D5E1EC' : '#4A5868';
  const panel = dark ? '#16486A' : '#FCE9DB';
  const { lead, highlight } = splitHighlight(spec.heading);
  // A picture takes room: the heading shrinks so text and picture both fit.
  const size = illustration
    ? spec.kind === 'cover'
      ? 68
      : 64
    : spec.kind === 'content'
      ? 84
      : spec.kind === 'cta'
        ? 76
        : 92;
  const counter = `${String(index + 1).padStart(2, '0')}/${String(total).padStart(2, '0')}`;
  const panelText = spec.kind === 'cover' ? spec.body : spec.facts.join('  ·  ');
  return el(
    'div',
    {
      width: SLIDE_WIDTH,
      height: SLIDE_HEIGHT,
      flexDirection: 'column',
      backgroundColor: spec.background,
      color: ink,
      fontFamily: 'Inter',
      padding: PAD,
      boxSizing: 'border-box',
    },
    [
      // Space for the official logo, pasted by the Finisher (never rendered as text).
      el('div', { width: 300, height: 90 }),
      el(
        'div',
        {
          marginTop: 64,
          alignSelf: 'flex-start',
          border: `3px solid ${ink}`,
          borderRadius: 999,
          padding: '8px 28px',
          fontSize: 30,
          fontWeight: 600,
        },
        spec.eyebrow || 'Catatan Mentor',
      ),
      el(
        'div',
        {
          flexDirection: 'column',
          width: INNER,
          marginTop: 40,
          fontSize: size,
          fontWeight: 800,
          lineHeight: 1.05,
        },
        [
          lead ? el('div', { flexWrap: 'wrap', width: INNER }, lead) : el('div', {}),
          el(
            'div',
            {
              alignSelf: 'flex-start',
              maxWidth: INNER,
              flexWrap: 'wrap',
              marginTop: 14,
              backgroundColor: BRAND.orange,
              color: BRAND.white,
              fontWeight: 900,
              fontStyle: 'italic',
              padding: `${Math.round(size * 0.12)}px ${Math.round(size * 0.3)}px`,
              borderRadius: '14px 26px 12px 30px',
              transform: 'rotate(-1.5deg)',
            },
            highlight,
          ),
        ],
      ),
      spec.kind !== 'cover' && spec.body
        ? el('div', { marginTop: 48, width: INNER }, [
            el('div', { width: 8, borderRadius: 4, backgroundColor: BRAND.orange }),
            el(
              'div',
              {
                flexWrap: 'wrap',
                width: INNER - 40,
                marginLeft: 32,
                fontSize: 44,
                lineHeight: 1.36,
                fontWeight: 400,
                color: soft,
              },
              spec.body,
            ),
          ])
        : el('div', {}),
      panelText
        ? el(
            'div',
            {
              marginTop: 44,
              width: INNER,
              flexWrap: 'wrap',
              backgroundColor: panel,
              borderRadius: 28,
              padding: illustration ? '22px 32px' : '30px 40px',
              boxSizing: 'border-box',
              fontSize: illustration ? 36 : 46,
              fontWeight: 800,
              color: dark ? BRAND.white : BRAND.navy,
            },
            panelText,
          )
        : el('div', {}),
      // A picture asked for in a revision sits under the text, inside the same margins.
      // It fills whatever room the text leaves (never squashed into a strip), with a minimum.
      illustration
        ? el('div', {
            width: INNER,
            flexGrow: 1,
            minHeight: TEXT_FIRST_ART_MIN,
            marginTop: 32,
            borderRadius: 28,
            backgroundImage: `url(${illustration})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
          })
        : el('div', {}),
      el('div', { flexDirection: 'column', marginTop: illustration ? 24 : 'auto', width: INNER }, [
        el('div', { fontSize: 32, fontWeight: 600, color: soft }, counter),
        el('div', { height: 2, backgroundColor: soft, marginTop: 20, opacity: 0.6 }),
        el(
          'div',
          { alignSelf: 'flex-end', marginTop: 18, fontSize: 36, fontWeight: 800, color: ink },
          'intelligo.id',
        ),
      ]),
    ],
  );
}

/** Three short orange strokes beside the heading, as on the feed. */
function sparkle(): ReactElement {
  const stroke = (rotate: number, top: number, right: number) =>
    el('div', {
      position: 'absolute',
      top,
      right,
      width: 46,
      height: 9,
      borderRadius: 5,
      backgroundColor: BRAND.orange,
      transform: `rotate(${rotate}deg)`,
    });
  return el('div', { position: 'absolute', top: -34, right: 0, width: 120, height: 90 }, [
    stroke(-60, 6, 70),
    stroke(-30, 22, 30),
    stroke(0, 54, 6),
  ]);
}

/** Full-width orange button with the link, closing the carousel like the feed's CTA. */
function ctaBar(link: string): ReactElement {
  return el(
    'div',
    {
      width: INNER,
      marginTop: 18,
      justifyContent: 'space-between',
      alignItems: 'center',
      backgroundColor: BRAND.orange,
      color: BRAND.white,
      borderRadius: 999,
      padding: '22px 40px',
      boxSizing: 'border-box',
      fontSize: 38,
      fontWeight: 800,
    },
    [el('div', {}, link.replace(/^https?:\/\//, '')), el('div', { fontSize: 44 }, '->')],
  );
}

function slideElement(
  spec: SlideSpec,
  index: number,
  total: number,
  illustration?: string,
  photoSlot = false,
): ReactElement {
  if (spec.layout === 'text_first') return textFirstElement(spec, index, total, illustration);
  const mascot = mascotDataUri(spec.mascot);
  const lightPage = luminance(spec.background) > 0.6;
  // The class link (if any) becomes the orange call-to-action bar on the closing slide.
  const ctaLink = spec.facts.find((fact) => /intelligo\.id|https?:\/\//i.test(fact));
  const big = spec.kind !== 'content';
  // A content slide without a picture fills the page with larger, vertically centred text
  // instead of leaving a big empty area above the footer.
  const bare = spec.kind === 'content' && !illustration && !photoSlot;
  const { lead, highlight } = splitHighlight(spec.heading);
  const headingSize = big || bare ? 84 : 72;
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
      // Dark pages keep the feed's blue gradient; light pages stay plain white.
      ...(lightPage
        ? {}
        : {
            // Feed style: navy gradient with an orange glow rising from the bottom-right corner.
            backgroundImage: `radial-gradient(circle at 100% 100%, rgba(255,84,0,0.55) 0%, rgba(255,84,0,0.18) 22%, rgba(255,84,0,0) 42%), linear-gradient(160deg, ${BRAND.blue} 0%, ${spec.background} 62%)`,
          }),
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
              border: `3px solid ${spec.text}`,
              borderRadius: 999,
              padding: '4px 18px',
              color: spec.text,
            },
            `${index + 1}/${total}`,
          ),
        ],
      ),
      visual ?? el('div', { height: 40 }),
      bare ? el('div', { flexGrow: 1 }) : el('div', {}),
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
          position: 'relative',
        },
        [
          lightPage ? el('div', {}) : sparkle(),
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
              fontSize: bare ? 46 : 40,
              lineHeight: 1.3,
              marginTop: 36,
              fontWeight: 600,
              backgroundColor: lightPage ? BRAND.mist : BRAND.white,
              color: BRAND.navy,
              borderRadius: 28,
              padding: bare ? '40px 44px' : '28px 36px',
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
      bare ? el('div', { flexGrow: 1 }) : el('div', {}),
      el(
        'div',
        {
          width: mascot ? INNER - 320 : INNER,
          flexDirection: 'column',
          marginTop: bare ? 0 : 'auto',
          gap: 10,
          fontSize: 36,
          fontWeight: 600,
        },
        [
          ...spec.facts
            .filter((fact) => !(spec.kind === 'cta' && fact === ctaLink))
            .map((fact) => el('div', { color: spec.text }, fact)),
          spec.kind === 'cta' && !lightPage ? ctaBar(ctaLink ?? 'intelligo.id') : el('div', {}),
          el(
            'div',
            {
              alignSelf: 'center',
              marginTop: 18,
              border: `2px solid ${spec.text}`,
              borderRadius: 999,
              padding: '6px 28px',
              fontSize: 26,
              color: spec.text,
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

/** Size of the illustration box: wide under the text on content slides, taller on the cover. */
function illustrationBox(spec: SlideSpec): { width: number; height: number } {
  if (spec.layout === 'text_first') return { width: INNER, height: TEXT_FIRST_ART_HEIGHT };
  return { width: INNER, height: spec.kind === 'content' ? 420 : 480 };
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
  // Satori misreads the size of some generated images (wrong header type, odd aspect), which
  // pushed the picture out of its box. Crop it here to the exact box so nothing is guessed.
  const box = illustrationBox(spec);
  const art = illustration
    ? await sharp(illustration.bytes)
        .resize(box.width, box.height, { fit: 'cover', position: 'attention' })
        .jpeg({ quality: 90 })
        .toBuffer()
    : undefined;
  const svg = await satori(
    slideElement(
      spec,
      index,
      total,
      art ? `data:image/jpeg;base64,${art.toString('base64')}` : undefined,
      slot === 'photo-slot',
    ),
    { width: SLIDE_WIDTH, height: SLIDE_HEIGHT, fonts },
  );
  return sharp(Buffer.from(svg))
    .flatten({ background: BRAND.white })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
}
