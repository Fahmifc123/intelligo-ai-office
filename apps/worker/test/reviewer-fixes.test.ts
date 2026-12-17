import { describe, expect, it } from 'vitest';
import { applyTextFixes } from '../src/content/handlers/reviewer';

describe('reviewer text fixes', () => {
  it('corrects slide text inside the brief so the redesign does not repeat the error', () => {
    const brief = {
      hooks: ['Agen AI bekerja'],
      slides: [{ heading: 'Saring pesan', body: 'Agen menyaring masuk pesan pelanggan.' }],
      cta: 'Daftar',
    };
    const out = applyTextFixes(brief, [
      {
        find: 'Agen menyaring masuk pesan pelanggan',
        replace: 'Agen menyaring pesan pelanggan yang masuk',
      },
    ]);
    expect(out.changed).toBe(true);
    expect(JSON.stringify(out.value)).toContain('Agen menyaring pesan pelanggan yang masuk.');
    expect(applyTextFixes(brief, [{ find: 'tidak ada', replace: 'x' }]).changed).toBe(false);
  });
});
