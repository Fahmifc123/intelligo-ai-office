import type { ClassScheduleRow, ContentItemRow } from '@intelligo/shared';
import sharp from 'sharp';
import type { MediaStore } from '../media/store';
import { contrastRatio, isForbiddenCombo, MIN_CONTRAST } from './design/palette';
import { classFacts, DesignSpec, SLIDE_HEIGHT, SLIDE_WIDTH } from './design/template';

export const MAX_CAPTION = 2200;
export const MAX_HASHTAGS = 30;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export type QaTarget = 'design' | 'caption';

export interface QaIssue {
  target: QaTarget;
  message: string;
}

const PRICE = /Rp\s?\d{1,3}(?:[.,]\d{3})+/g;
const URL = /\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s)]*)?/gi;
const digits = (s: string): string => s.replace(/\D/g, '');

/** Amounts a text may mention: the class price and numbers in the promo text. */
function allowedPrices(cls: ClassScheduleRow | undefined): Set<string> {
  const allowed = new Set<string>();
  if (cls?.harga_normal) allowed.add(String(Math.round(cls.harga_normal)));
  for (const price of cls?.promo?.match(PRICE) ?? []) allowed.add(digits(price));
  return allowed;
}

function checkFacts(text: string, cls: ClassScheduleRow | undefined, target: QaTarget): QaIssue[] {
  const issues: QaIssue[] = [];
  const allowed = allowedPrices(cls);
  for (const price of text.match(PRICE) ?? []) {
    if (!allowed.has(digits(price))) {
      issues.push({ target, message: `Harga ${price} tidak sesuai jadwal kelas.` });
    }
  }
  // Links: same host as the registration link must be exactly that link (or the bare brand
  // domain); links to other hosts are not allowed in a post.
  const norm = (u: string): string =>
    u
      .replace(/^https?:\/\//, '')
      .replace(/[.,]+$/, '')
      .replace(/\/+$/, '')
      .toLowerCase();
  const link = cls?.link_daftar ? norm(cls.link_daftar) : undefined;
  const host = link?.split('/')[0];
  for (const found of text.match(URL) ?? []) {
    const url = norm(found);
    if (link && (url === link || url === host)) continue;
    issues.push({
      target,
      message: link
        ? `Link ${found} tidak sama dengan link daftar (${cls?.link_daftar ?? ''}).`
        : `Link ${found} tidak ada di jadwal kelas.`,
    });
  }
  return issues;
}

/**
 * Deterministic QA checklist (spec section 7). Poster text is read from the design data the
 * template printed, never by OCR. Returns every issue found (empty = pass).
 */
export async function runQaChecks(
  item: ContentItemRow,
  cls: ClassScheduleRow | undefined,
  media: MediaStore,
): Promise<QaIssue[]> {
  const issues: QaIssue[] = [];
  const design = DesignSpec.safeParse(item.design);
  if (!design.success) {
    issues.push({
      target: 'design',
      message: 'Data desain tidak ada; poster harus dirender ulang.',
    });
  } else {
    const expected = classFacts(cls);
    for (const [index, slide] of design.data.slides.entries()) {
      const where = `Slide ${index + 1}`;
      if (isForbiddenCombo(slide.background, slide.text)) {
        issues.push({
          target: 'design',
          message: `${where}: teks hitam di atas oranye tidak diizinkan.`,
        });
      }
      if (contrastRatio(slide.background, slide.text) < MIN_CONTRAST) {
        issues.push({
          target: 'design',
          message: `${where}: kontras teks kurang dari ${MIN_CONTRAST}:1.`,
        });
      }
      const text = [slide.heading, slide.body, ...slide.facts].join(' ');
      issues.push(
        ...checkFacts(text, cls, 'design').map((i) => ({
          ...i,
          message: `${where}: ${i.message}`,
        })),
      );
      for (const fact of slide.facts) {
        if (fact.startsWith('Mulai ') && expected.date && fact !== `Mulai ${expected.date}`) {
          issues.push({
            target: 'design',
            message: `${where}: tanggal mulai harus ${expected.date}.`,
          });
        }
      }
    }
    if (item.asset_urls.length !== design.data.slides.length) {
      issues.push({ target: 'design', message: 'Jumlah gambar tidak sama dengan jumlah slide.' });
    }
  }
  for (const [index, url] of item.asset_urls.entries()) {
    try {
      const bytes = await media.read(url);
      const meta = await sharp(bytes).metadata();
      if (meta.format !== 'jpeg')
        issues.push({ target: 'design', message: `Gambar ${index + 1} harus JPEG.` });
      if (meta.width !== SLIDE_WIDTH || meta.height !== SLIDE_HEIGHT)
        issues.push({ target: 'design', message: `Gambar ${index + 1} harus 1080x1350 (4:5).` });
      if (bytes.length > MAX_IMAGE_BYTES)
        issues.push({ target: 'design', message: `Gambar ${index + 1} lebih dari 8 MB.` });
    } catch {
      issues.push({ target: 'design', message: `Gambar ${index + 1} tidak bisa dibaca.` });
    }
  }

  const caption = item.caption ?? '';
  if (caption.trim().length === 0) issues.push({ target: 'caption', message: 'Caption kosong.' });
  if (caption.length > MAX_CAPTION)
    issues.push({ target: 'caption', message: `Caption lebih dari ${MAX_CAPTION} karakter.` });
  if ((item.hashtags?.length ?? 0) > MAX_HASHTAGS)
    issues.push({ target: 'caption', message: `Hashtag lebih dari ${MAX_HASHTAGS}.` });
  issues.push(...checkFacts(caption, cls, 'caption'));
  return issues;
}

/** Design problems are fixed by the designer (back to briefed), caption problems by the copywriter. */
export function revisionTarget(issues: readonly QaIssue[]): 'briefed' | 'designed' {
  return issues.some((i) => i.target === 'design') ? 'briefed' : 'designed';
}
