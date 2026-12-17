import { ClassScheduleRow } from '@intelligo/shared';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  BRAND,
  contrastRatio,
  isForbiddenCombo,
  MIN_CONTRAST,
} from '../../src/content/design/palette';
import { renderSlide } from '../../src/content/design/render';
import { CREAM, splitCta, buildDesign } from '../../src/content/design/template';

const cls = ClassScheduleRow.parse({
  id: '00000000-0000-4000-8000-00000000c001',
  org_id: '00000000-0000-0000-0000-000000000001',
  nama_kelas: 'Bootcamp Data Science Batch 22',
  tanggal_mulai: '2027-01-11',
  jadwal: 'Senin, Rabu, Jumat 19.00-21.00 WIB',
  harga_normal: 7500000,
  promo: 'Diskon 50% untuk 5 pendaftar pertama',
  mentor: 'Mentor praktisi',
  link_daftar: 'https://intelligo.id/daftar',
  aktif: true,
});
const brief = {
  hooks: ['Mau pindah karier ke data?'],
  angle: 'Ajak mulai belajar',
  slides: [{ heading: 'Belajar dari praktisi', body: 'Project nyata' }],
  cta: 'Daftar sekarang',
};

describe('brand palette', () => {
  it('blocks black text on orange', () => {
    expect(isForbiddenCombo(BRAND.orange, '#000000')).toBe(true);
    expect(isForbiddenCombo(BRAND.orange, BRAND.white)).toBe(false);
  });

  it('computes WCAG contrast', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 0);
    expect(contrastRatio(BRAND.navy, BRAND.white)).toBeGreaterThan(10);
  });
});

describe('buildDesign', () => {
  const design = buildDesign('Promo', brief, cls, 'carousel');

  it('has a cover, at least two content slides, and a call to action', () => {
    expect(design.slides.map((s) => s.kind)).toEqual(['cover', 'content', 'content', 'cta']);
  });

  it('prints dates, prices, and links straight from class_schedule', () => {
    const cta = design.slides.at(-1);
    expect(cta?.facts).toEqual([
      'Mulai 11 Januari 2027',
      'Investasi Rp 7.500.000',
      'intelligo.id/daftar',
    ]);
  });

  it('keeps every slide readable and within the brand rules', () => {
    for (const slide of design.slides) {
      expect(isForbiddenCombo(slide.background, slide.text)).toBe(false);
      expect(contrastRatio(slide.background, slide.text)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    }
  });

  it('turns a poster with several points into slides so no point is lost', () => {
    const many = {
      ...brief,
      slides: [
        { heading: 'Satu', body: 'a' },
        { heading: 'Dua', body: 'b' },
        { heading: 'Tiga', body: 'c' },
      ],
    };
    expect(buildDesign('Tips', many, undefined, 'poster').slides).toHaveLength(5);
  });

  it('never cuts a long call to action mid-word', () => {
    const cta =
      'Simpan poster ini sebagai checklist belajarmu, dan share ke temanmu yang ingin jadi data analyst. Follow Intelligo ID untuk tips data dan AI lainnya.';
    const out = splitCta(cta);
    expect(out.heading.length).toBeLessThanOrEqual(90);
    expect(`${out.heading} ${out.rest}`.replace(/,? /g, ' ')).toContain('data analyst');
    expect(cta.startsWith(out.heading)).toBe(true);
    expect(out.heading.endsWith('data a')).toBe(false);
  });

  it('text-first mode uses cream pages, a navy closing page, and no illustrations', () => {
    const many = {
      ...brief,
      slides: [
        { heading: 'Satu', body: 'a' },
        { heading: 'Dua', body: 'b' },
      ],
    };
    const d = buildDesign('Tips', many, undefined, 'carousel', 'text_first');
    expect(d.slides.every((s) => s.layout === 'text_first')).toBe(true);
    expect(d.slides[0]?.background).toBe(CREAM);
    expect(d.slides.at(-1)?.background).toBe('#023047');
    expect(buildDesign('Tips', many, undefined, 'carousel').slides[0]?.layout).toBe('illustrated');
  });

  it('makes a single slide for a poster', () => {
    expect(buildDesign('Promo', brief, cls, 'poster').slides).toHaveLength(1);
  });
});

describe('renderSlide', () => {
  it('renders a 1080x1350 JPEG', async () => {
    const [cover] = buildDesign('Promo', brief, cls, 'carousel').slides;
    if (!cover) throw new Error('tidak ada cover');
    const jpeg = await renderSlide(cover, 0, 4);
    const meta = await sharp(jpeg).metadata();
    expect(meta).toMatchObject({ format: 'jpeg', width: 1080, height: 1350 });
    expect(jpeg.length).toBeLessThan(8 * 1024 * 1024);
  });
});
