/** Brand palette from the Intelligo.id logo. */
export const BRAND = {
  navy: '#023047',
  /** Lighter end of the feed's blue gradient (instagram.com/intelligo.id). */
  blue: '#0B5A8C',
  orange: '#FF5400',
  white: '#FFFFFF',
  ink: '#0B1B2B',
  mist: '#EAF1F6',
} as const;

/** Black (or near-black ink) text on an orange background is never allowed (brand rule). */
export function isForbiddenCombo(background: string, text: string): boolean {
  const bg = background.toUpperCase();
  const fg = text.toUpperCase();
  return bg === BRAND.orange && (fg === '#000000' || fg === BRAND.ink.toUpperCase());
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of a #RRGGBB color. */
export function luminance(hex: string): number {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) throw new Error(`Warna tidak valid: ${hex}`);
  const [r, g, b] = [match[1], match[2], match[3]].map((h) => parseInt(h ?? '0', 16));
  return 0.2126 * channel(r ?? 0) + 0.7152 * channel(g ?? 0) + 0.0722 * channel(b ?? 0);
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

/**
 * All poster text is large (at least 34 px bold on a 1080 px canvas), so WCAG AA asks for 3:1
 * (AA large text). Anything below fails QA.
 */
export const MIN_CONTRAST = 3;
