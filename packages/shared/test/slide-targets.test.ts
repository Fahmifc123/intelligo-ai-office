import { describe, expect, it } from 'vitest';
import { parseSlideTargets } from '../src/content';

describe('parseSlideTargets', () => {
  it('reads lists, ranges and "dan" at the start of a note', () => {
    expect(parseSlideTargets('slide 1,3 rapikan')).toEqual({ slides: [1, 3], rest: 'rapikan' });
    expect(parseSlideTargets('Slide 2-4 dan 6: tambah gambar')).toEqual({
      slides: [2, 3, 4, 6],
      rest: 'tambah gambar',
    });
  });

  it('leaves a note without slide numbers for the whole carousel', () => {
    expect(parseSlideTargets('rapikan semua slide')).toEqual({
      slides: [],
      rest: 'rapikan semua slide',
    });
  });
});
