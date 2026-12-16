import { describe, expect, it } from 'vitest';
import { newWaCode } from '../src/approval';
import {
  isWaGroupId,
  normalizeWaNumber,
  parseApprovers,
  parseWaCommand,
  stripBotMention,
  WA_CODE_ALPHABET,
} from '../src/whatsapp';

describe('normalizeWaNumber', () => {
  it('turns local, +62 and 62 forms into 62...', () => {
    expect(normalizeWaNumber('0812-3456-9950')).toBe('6281234569950');
    expect(normalizeWaNumber('+62 812 3456 9950')).toBe('6281234569950');
    expect(normalizeWaNumber('6281234569950')).toBe('6281234569950');
    expect(normalizeWaNumber('81234569950')).toBe('6281234569950');
  });

  it('rejects group ids, landlines and junk', () => {
    expect(normalizeWaNumber('120363025551234567@g.us')).toBeNull();
    expect(normalizeWaNumber('0215551234')).toBeNull();
    expect(normalizeWaNumber('')).toBeNull();
    expect(normalizeWaNumber('08123')).toBeNull();
  });
});

describe('parseWaCommand', () => {
  it('reads approve, reject and revise with a note, case-insensitively', () => {
    expect(parseWaCommand('SETUJU K7QX')).toEqual({
      decision: 'approve',
      code: 'K7QX',
      note: null,
    });
    expect(parseWaCommand('  tolak k7qx ')).toEqual({
      decision: 'reject',
      code: 'K7QX',
      note: null,
    });
    expect(parseWaCommand('Revisi K7QX judul kurang jelas\nganti warna')).toEqual({
      decision: 'revise',
      code: 'K7QX',
      note: 'judul kurang jelas\nganti warna',
    });
  });

  it('ignores chatter, unknown verbs, bad codes and revisions without a note', () => {
    expect(parseWaCommand('halo, sudah dikirim?')).toBeNull();
    expect(parseWaCommand('KIRIM K7QX')).toBeNull();
    expect(parseWaCommand('SETUJU K0OX')).toBeNull();
    expect(parseWaCommand('SETUJU K7QXY')).toBeNull();
    expect(parseWaCommand('REVISI K7QX')).toBeNull();
  });
});

describe('group helpers', () => {
  it('recognizes group ids and parses several approvers', () => {
    expect(isWaGroupId('120363415200149378@g.us')).toBe(true);
    expect(isWaGroupId('6281234569950')).toBe(false);
    expect(parseApprovers('0812-3456-9950, +62 813 1111 2222, salah, 081234569950')).toEqual([
      '6281234569950',
      '6281311112222',
    ]);
    expect(parseApprovers(undefined)).toEqual([]);
  });

  it('needs the bot to be mentioned in a group', () => {
    expect(stripBotMention('@6285700001111 SETUJU K7QX', '085700001111')).toBe('SETUJU K7QX');
    expect(stripBotMention('@628999912345 @6285700001111  setuju', '6285700001111')).toBe('setuju');
    expect(stripBotMention('SETUJU K7QX', '6285700001111')).toBeNull();
    expect(stripBotMention('@6281299990000 SETUJU K7QX', '6285700001111')).toBeNull();
  });

  it('accepts a command without a code', () => {
    expect(parseWaCommand('setuju')).toEqual({ decision: 'approve', code: null, note: null });
    expect(parseWaCommand('revisi ganti foto')).toEqual({
      decision: 'revise',
      code: null,
      note: 'ganti foto',
    });
    expect(parseWaCommand('setuju dong')).toBeNull();
  });
});

describe('newWaCode', () => {
  it('makes 4 characters from the unambiguous alphabet', () => {
    for (let i = 0; i < 50; i += 1) {
      const code = newWaCode();
      expect(code).toHaveLength(4);
      expect([...code].every((c) => WA_CODE_ALPHABET.includes(c))).toBe(true);
    }
  });
});
