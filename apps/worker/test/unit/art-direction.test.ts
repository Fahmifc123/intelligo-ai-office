import { describe, expect, it } from 'vitest';
import { lockUntargeted } from '../../src/content/handlers/art-direction';

const original = {
  hooks: ['Hook lama'],
  subtitle: 'Sub lama',
  angle: 'Angle',
  slides: [
    { heading: 'Poin A', body: 'Isi A' },
    { heading: 'Poin B', body: 'Isi B' },
  ],
  cta: 'Daftar sekarang',
};

describe('lockUntargeted', () => {
  it('keeps slides the note did not name and limits new pictures to named slides', () => {
    const result = lockUntargeted(
      original,
      {
        brief: {
          hooks: ['Hook baru'],
          subtitle: 'Sub baru',
          angle: 'Angle baru',
          slides: [
            { heading: 'Poin A baru', body: 'Isi A baru' },
            { heading: 'Poin B baru', body: 'Isi B baru' },
          ],
          cta: 'CTA baru',
        },
        picture_slides: [1, 3, 4],
        redraw: true,
      },
      [1, 3],
      [1],
      4,
    );
    expect(result.brief.hooks).toEqual(['Hook baru']);
    expect(result.brief.subtitle).toBe('Sub baru');
    expect(result.brief.angle).toBe('Angle');
    expect(result.brief.slides).toEqual([
      { heading: 'Poin A', body: 'Isi A' },
      { heading: 'Poin B baru', body: 'Isi B baru' },
    ]);
    expect(result.brief.cta).toBe('Daftar sekarang');
    expect(result.picture_slides.sort()).toEqual([1, 2, 3]);
  });
});
