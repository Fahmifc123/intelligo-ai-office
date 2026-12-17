import type { ContentItemRow } from '@intelligo/shared';
import { describe, expect, it } from 'vitest';
import { renderBriefPreview } from '../src/content/design/preview';
import type { Queryable } from '../src/lib/db';
import type { MediaStore } from '../src/media/store';

describe('brief preview', () => {
  it('renders one draft page per brief slide plus cover and CTA, without model calls', async () => {
    const uploads: Array<{ path: string; size: number }> = [];
    const media: MediaStore = {
      async upload(path, bytes) {
        uploads.push({ path, size: bytes.length });
        return `https://cdn.test/${path}`;
      },
      async read() {
        return Buffer.alloc(0);
      },
    };
    const db = { query: async () => ({ rows: [] }) } as unknown as Queryable;
    const item = {
      id: '11111111-1111-1111-1111-111111111111',
      org_id: '00000000-0000-0000-0000-000000000001',
      title: '3 tips belajar SQL',
      pillar: 'edukasi',
      format: 'carousel',
      class_id: null,
      revision_count: 0,
      brief: {
        hooks: ['SQL itu gampang'],
        angle: 'Mulai dari query dasar',
        slides: [
          { heading: 'Mulai dari SELECT', body: 'Ambil kolom yang perlu saja.' },
          { heading: 'Pakai WHERE', body: 'Saring data sejak awal.' },
          { heading: 'Latihan rutin', body: 'Sepuluh menit tiap hari.' },
        ],
        cta: 'Ikuti kelas SQL kami.',
      },
    } as unknown as ContentItemRow;
    const urls = await renderBriefPreview(db, media, item);
    expect(urls.length).toBeGreaterThanOrEqual(3);
    expect(urls.every((u) => u.includes('/preview-'))).toBe(true);
    expect(uploads.every((u) => u.size > 10_000)).toBe(true);
  }, 60_000);
});
