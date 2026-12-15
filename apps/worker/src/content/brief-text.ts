import { ContentBrief, type ContentItemRow } from '@intelligo/shared';

/** Plain-text brief for the idea gate (Telegram and email). */
export function briefText(item: ContentItemRow): string {
  const brief = ContentBrief.safeParse(item.brief);
  if (!brief.success) return '(brief belum lengkap)';
  return [
    `Hook: ${brief.data.hooks.map((h, i) => `${i + 1}. ${h}`).join(' ')}`,
    `Angle: ${brief.data.angle}`,
    ...brief.data.slides.map(
      (s, i) => `Slide ${i + 1}: ${s.heading}${s.body ? ` - ${s.body}` : ''}`,
    ),
    `CTA: ${brief.data.cta}`,
  ].join('\n');
}
