import { describe, expect, it } from 'vitest';
import { applyPillarMix, plannedAt, weekOf, type WeeklyIdea } from '../../src/content/weekly';

const idea = (pillar: WeeklyIdea['pillar'], day: number): WeeklyIdea => ({
  title: `Ide ${pillar} ${day}`,
  pillar,
  format: 'carousel',
  class_id: null,
  day,
});

describe('weekly calendar', () => {
  it('keeps class promotion at most 40% of the week', () => {
    const plan = [
      idea('bootcamp', 0),
      idea('jadwal', 1),
      idea('private_course', 2),
      idea('tips', 3),
      idea('testimoni', 4),
      idea('bootcamp', 5),
    ];
    const kept = applyPillarMix(plan);
    const promo = kept.filter((i) => ['bootcamp', 'private_course', 'jadwal'].includes(i.pillar));
    expect(promo.length).toBeLessThanOrEqual(Math.floor(plan.length * 0.4));
    expect(kept.map((i) => i.pillar)).toEqual(['bootcamp', 'jadwal', 'tips', 'testimoni']);
  });

  it('computes the ISO week in WIB, also across midnight and the year boundary', () => {
    // Sunday 2026-12-06 20:00 UTC is Monday 03:00 WIB (week 50).
    expect(weekOf(new Date('2026-12-06T20:00:00Z')).key).toBe('2026-W50');
    expect(weekOf(new Date('2026-12-06T16:00:00Z')).key).toBe('2026-W49');
    expect(weekOf(new Date('2027-01-01T05:00:00Z')).key).toBe('2026-W53');
    expect(weekOf(new Date('2026-12-06T20:00:00Z')).monday.toISOString()).toBe(
      '2026-12-06T17:00:00.000Z',
    );
  });

  it('plans posts at 19:00 WIB on the chosen day', () => {
    const { monday } = weekOf(new Date('2026-12-08T03:00:00Z'));
    expect(plannedAt(monday, 2).toISOString()).toBe('2026-12-09T12:00:00.000Z');
  });
});
