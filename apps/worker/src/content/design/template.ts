import type { ClassScheduleRow, ContentBrief } from '@intelligo/shared';
import { z } from 'zod';
import { BRAND } from './palette';

export const SLIDE_WIDTH = 1080;
export const SLIDE_HEIGHT = 1350;

export const SlideKind = z.enum(['cover', 'content', 'cta']);
export type SlideKind = z.infer<typeof SlideKind>;

/** Everything printed on a slide, kept on the item (content_items.design) for the QA check. */
export const SlideSpec = z.object({
  kind: SlideKind,
  heading: z.string().min(1).max(90),
  body: z.string().max(260),
  /** Small facts line (date, schedule, price) rendered from class_schedule. */
  facts: z.array(z.string().max(120)).max(4),
  background: z.string(),
  text: z.string(),
  accent: z.string(),
  /** Small orange label above the heading (e.g. PENDAFTARAN DIBUKA). */
  eyebrow: z.string().max(40).default(''),
  /** 'text_first' renders the editorial Catatan Mentor layout (typography only). */
  layout: z.enum(['illustrated', 'text_first']).default('illustrated'),
  mascot: z
    .enum(['melambai', 'menunjuk', 'bingung', 'jempol', 'berpikir', 'tangan_terbuka'])
    .nullable(),
});
export type SlideSpec = z.infer<typeof SlideSpec>;

export const DesignSpec = z.object({
  width: z.literal(SLIDE_WIDTH),
  height: z.literal(SLIDE_HEIGHT),
  format: z.literal('jpeg'),
  slides: z.array(SlideSpec).min(1).max(10),
});
export type DesignSpec = z.infer<typeof DesignSpec>;

export const rupiah = (value: number | null | undefined): string =>
  value === null || value === undefined ? '' : `Rp ${Math.round(value).toLocaleString('id-ID')}`;

export function dateText(value: ClassScheduleRow['tanggal_mulai']): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(`${value}T00:00:00+07:00`);
  return date.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });
}

/** Facts printed on posters, always straight from class_schedule (never from the model). */
export function classFacts(cls: ClassScheduleRow | undefined): {
  date: string;
  price: string;
  promo: string;
  schedule: string;
  mentor: string;
  link: string;
} {
  return {
    date: cls ? dateText(cls.tanggal_mulai) : '',
    price: cls ? rupiah(cls.harga_normal) : '',
    promo: cls?.promo ?? '',
    schedule: cls?.jadwal ?? '',
    mentor: cls?.mentor ?? '',
    link: (cls?.link_daftar ?? '').replace(/^https?:\/\//, ''),
  };
}

/**
 * Cover, content slides (2 to 6), and a closing call to action. Text comes from the brief and
 * class_schedule; colors follow the brand rules (no black on orange).
 */
/**
 * Splits a long call to action into a heading that fits and a body with the rest, at a sentence
 * or word boundary, so no word is ever cut in half.
 */
export function splitCta(cta: string, max = 90): { heading: string; rest: string } {
  const text = cta.trim();
  if (text.length <= max) return { heading: text, rest: '' };
  const sentence = text.match(/^(.+?[.!?])\s+(.*)$/s);
  if (sentence?.[1] && sentence[1].length <= max) {
    return { heading: sentence[1], rest: sentence[2] ?? '' };
  }
  const clause = text.slice(0, max + 1).search(/,[^,]*$/);
  if (clause > 20) return { heading: text.slice(0, clause), rest: text.slice(clause + 1).trim() };
  const space = text.lastIndexOf(' ', max);
  const cut = space > 20 ? space : max;
  return { heading: text.slice(0, cut), rest: text.slice(cut).trim() };
}

export function buildDesign(
  title: string,
  brief: ContentBrief,
  cls: ClassScheduleRow | undefined,
  format: 'poster' | 'carousel' | 'reel',
  style: 'illustrated' | 'text_first' = 'illustrated',
): DesignSpec {
  const spec = buildIllustrated(title, brief, cls, format);
  if (style === 'illustrated') return spec;
  // Editorial mode: cream pages with navy type, a navy closing page; logo variant follows.
  return {
    ...spec,
    slides: spec.slides.map((slide) => ({
      ...slide,
      layout: 'text_first' as const,
      background: slide.kind === 'cta' ? BRAND.navy : CREAM,
      text: slide.kind === 'cta' ? BRAND.white : BRAND.navy,
      eyebrow: 'Catatan Mentor',
      mascot: null,
    })),
  };
}

/** Warm off-white page of the text-first mode. */
export const CREAM = '#FBF7F2';

function buildIllustrated(
  title: string,
  brief: ContentBrief,
  cls: ClassScheduleRow | undefined,
  format: 'poster' | 'carousel' | 'reel',
): DesignSpec {
  const facts = classFacts(cls);
  const cover: SlideSpec = {
    kind: 'cover',
    heading: (brief.hooks[0] ?? title).slice(0, 90),
    body: (brief.subtitle || cls?.nama_kelas || title).slice(0, 260),
    facts: [facts.date ? `Mulai ${facts.date}` : ''].filter(Boolean),
    background: BRAND.navy,
    text: BRAND.white,
    accent: BRAND.orange,
    eyebrow: facts.date ? 'PENDAFTARAN DIBUKA' : '',
    mascot: null,
    layout: 'illustrated',
  };
  const ctaText = splitCta(brief.cta);
  const cta: SlideSpec = {
    kind: 'cta',
    heading: ctaText.heading,
    body: [ctaText.rest, facts.promo].filter(Boolean).join(' ').slice(0, 260),
    facts: [
      facts.date ? `Mulai ${facts.date}` : '',
      facts.price ? `Investasi ${facts.price}` : '',
      facts.link,
    ].filter(Boolean),
    background: BRAND.navy,
    text: BRAND.white,
    accent: BRAND.orange,
    eyebrow: 'DAFTAR SEKARANG',
    mascot: null,
    layout: 'illustrated',
  };
  // A poster is one image; a brief with several points needs a carousel or the points are lost.
  if (format === 'poster' && brief.slides.length < 2) {
    return {
      width: SLIDE_WIDTH,
      height: SLIDE_HEIGHT,
      format: 'jpeg',
      slides: [{ ...cover, facts: cta.facts.slice(0, 3), body: cta.body || cover.body }],
    };
  }
  const content: SlideSpec[] = brief.slides.slice(0, 6).map((slide) => ({
    kind: 'content',
    heading: slide.heading.slice(0, 90),
    body: slide.body.slice(0, 260),
    facts: [],
    background: BRAND.navy,
    text: BRAND.white,
    accent: BRAND.orange,
    eyebrow: '',
    mascot: null,
    layout: 'illustrated',
  }));
  while (content.length < 2) {
    content.push({
      kind: 'content',
      heading: facts.schedule ? 'Jadwal kelas' : 'Belajar bersama mentor praktisi',
      body: facts.schedule || facts.mentor,
      facts: [],
      background: BRAND.navy,
      text: BRAND.white,
      accent: BRAND.orange,
      eyebrow: '',
      mascot: null,
      layout: 'illustrated',
    });
  }
  return {
    width: SLIDE_WIDTH,
    height: SLIDE_HEIGHT,
    format: 'jpeg',
    slides: [cover, ...content, cta],
  };
}
