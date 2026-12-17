import { describe, expect, it } from 'vitest';
import { parseDesignOptions, parseWibSchedule } from '../src/content';

describe('design options next to an idea approval', () => {
  it('reads style and image engine words', () => {
    expect(parseDesignOptions('text-first codex')).toEqual({
      designStyle: 'text_first',
      imageBackend: 'codex',
    });
    expect(parseDesignOptions('normal api')).toEqual({
      designStyle: 'illustrated',
      imageBackend: 'openai',
    });
    expect(parseDesignOptions('Text First, API-KEY')).toEqual({
      designStyle: 'text_first',
      imageBackend: 'openai',
    });
    expect(parseDesignOptions('mantap')).toEqual({});
    expect(parseDesignOptions(null)).toEqual({});
  });
});

describe('posting time next to a final approval (WIB)', () => {
  // 17 Dec 2026, 10:00 WIB.
  const now = new Date('2026-12-17T03:00:00Z');

  it('reads day/month and time as WIB', () => {
    expect(parseWibSchedule('20/12 19:00', now)?.toISOString()).toBe('2026-12-20T12:00:00.000Z');
    expect(parseWibSchedule('20-12-2026 jam 07.30', now)?.toISOString()).toBe(
      '2026-12-20T00:30:00.000Z',
    );
    expect(parseWibSchedule('2026-12-21 08:00', now)?.toISOString()).toBe(
      '2026-12-21T01:00:00.000Z',
    );
  });

  it('understands besok and hari ini', () => {
    expect(parseWibSchedule('besok 19:00', now)?.toISOString()).toBe('2026-12-18T12:00:00.000Z');
    expect(parseWibSchedule('hari ini 19:00', now)?.toISOString()).toBe('2026-12-17T12:00:00.000Z');
  });

  it('ignores past, invalid, or missing times', () => {
    expect(parseWibSchedule('hari ini 08:00', now)).toBeNull();
    expect(parseWibSchedule('31/02 10:00', now)).toBeNull();
    expect(parseWibSchedule('20/12', now)).toBeNull();
    expect(parseWibSchedule('oke mantap', now)).toBeNull();
  });
});
