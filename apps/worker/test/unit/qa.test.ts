import { ClassScheduleRow, ContentItemRow } from '@intelligo/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { BRAND } from '../../src/content/design/palette';
import { renderSlide } from '../../src/content/design/render';
import { buildDesign, type DesignSpec } from '../../src/content/design/template';
import { revisionTarget, runQaChecks } from '../../src/content/qa';
import { MemoryMediaStore } from '../../src/media/store';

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
  angle: 'x',
  slides: [{ heading: 'Belajar dari praktisi', body: 'Project nyata' }],
  cta: 'Daftar sekarang',
};

describe('runQaChecks', () => {
  const media = new MemoryMediaStore();
  let design: DesignSpec;
  let urls: string[];

  beforeAll(async () => {
    design = buildDesign('Promo', brief, cls, 'carousel');
    urls = [];
    for (const [i, slide] of design.slides.entries()) {
      urls.push(
        await media.upload(
          `qa/${i}.jpg`,
          await renderSlide(slide, i, design.slides.length),
          'image/jpeg',
        ),
      );
    }
  });

  const item = (patch: Partial<Record<string, unknown>>) =>
    ContentItemRow.parse({
      id: '00000000-0000-4000-8000-00000000e001',
      org_id: cls.org_id,
      title: 'Promo',
      pillar: 'bootcamp',
      format: 'carousel',
      status: 'captioned',
      idea: null,
      brief,
      design,
      class_id: cls.id,
      caption:
        'Mulai 11 Januari 2027. Investasi Rp 7.500.000. Daftar di https://intelligo.id/daftar',
      hashtags: ['#datascience'],
      asset_urls: urls,
      platform_targets: ['instagram'],
      scheduled_at: null,
      approved_at: null,
      approved_via: null,
      post_ids: null,
      review_notes: null,
      revision_count: 0,
      attempts: 0,
      retry_at: null,
      locked_by: null,
      locked_at: null,
      created_at: new Date(),
      updated_at: new Date(),
      ...patch,
    });

  it('passes a poster and caption that match class_schedule', async () => {
    expect(await runQaChecks(item({}), cls, media)).toEqual([]);
  });

  it('sends a wrong price in the caption back to the copywriter', async () => {
    const issues = await runQaChecks(
      item({ caption: 'Investasi Rp 5.000.000. Daftar sekarang' }),
      cls,
      media,
    );
    expect(issues).toEqual([
      { target: 'caption', message: 'Harga Rp 5.000.000 tidak sesuai jadwal kelas.' },
    ]);
    expect(revisionTarget(issues)).toBe('designed');
  });

  it('sends a poster whose data does not match class_schedule back to the designer', async () => {
    const wrong = structuredClone(design);
    const cta = wrong.slides.at(-1);
    if (!cta) throw new Error('tidak ada CTA');
    cta.facts = ['Mulai 1 Februari 2027', 'Investasi Rp 6.000.000', 'intelligo.id/daftar'];
    const issues = await runQaChecks(item({ design: wrong }), cls, media);
    expect(issues.map((i) => i.target)).toEqual(['design', 'design']);
    expect(issues.map((i) => i.message).join(' ')).toContain('Rp 6.000.000');
    expect(revisionTarget(issues)).toBe('briefed');
  });

  it('rejects black text on orange, unknown links, and images that are not 4:5', async () => {
    const wrong = structuredClone(design);
    const cta = wrong.slides.at(-1);
    if (!cta) throw new Error('tidak ada CTA');
    cta.text = '#000000';
    cta.background = BRAND.orange;
    const square = await sharp({
      create: { width: 1080, height: 1080, channels: 3, background: '#023047' },
    })
      .jpeg()
      .toBuffer();
    const squareUrl = await media.upload('qa/square.jpg', square, 'image/jpeg');
    const issues = await runQaChecks(
      item({
        design: wrong,
        asset_urls: [...urls.slice(0, -1), squareUrl],
        caption: 'Daftar di https://contoh-lain.com/promo',
      }),
      cls,
      media,
    );
    const text = issues.map((i) => i.message).join(' | ');
    expect(text).toContain('teks hitam di atas oranye');
    expect(text).toContain('1080x1350');
    expect(text).toContain('contoh-lain.com');
  });
});
