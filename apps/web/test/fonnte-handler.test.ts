import { describe, expect, it } from 'vitest';
import {
  handleFonnte,
  type Decision,
  type FonnteDeps,
  type OpenApproval,
} from '../../../supabase/functions/fonnte-webhook/handler';
import * as shared from '@intelligo/shared/whatsapp';
import * as edge from '../../../supabase/functions/fonnte-webhook/handler';

const GROUP = '120363415200149378@g.us';
const BOT = '6285872247179';
const SECRET = 'rahasia-webhook-uji';

function harness(open: OpenApproval[], approvers: string[] = ['6281234569950']) {
  const sent: { target: string; message: string }[] = [];
  const decided: { id: string; decision: Decision; by: string; note: string | null }[] = [];
  const ideas: { topic: string | null; by: string }[] = [];
  const deps: FonnteDeps = {
    config: { webhookSecret: SECRET, token: 'tok', groupId: GROUP, approvers },
    findOpen: () => Promise.resolve(open.filter((o) => !decided.some((d) => d.id === o.id))),
    record: (id, decision, by, note) => {
      if (decided.some((d) => d.id === id)) return Promise.resolve(false);
      decided.push({ id, decision, by, note });
      return Promise.resolve(true);
    },
    requestIdeas: (topic, by) => {
      ideas.push({ topic, by });
      return Promise.resolve(true);
    },
    send: (target, message) => {
      sent.push({ target, message });
      return Promise.resolve();
    },
    log: () => undefined,
  };
  const post = (body: unknown, secret = SECRET) => handleFonnte('POST', secret, body, deps);
  return { deps, sent, decided, ideas, post };
}

describe('Fonnte webhook handler (Supabase Edge Function)', () => {
  it('answers GET, refuses a wrong secret and reports missing configuration', async () => {
    const { deps, post } = harness([]);
    expect((await handleFonnte('GET', '', null, deps)).status).toBe(200);
    expect((await post({ sender: GROUP }, 'salah')).status).toBe(401);
    const empty = { ...deps, config: { ...deps.config, webhookSecret: '' } };
    expect((await handleFonnte('POST', SECRET, {}, empty)).status).toBe(503);
  });

  it('IDE asks the strategist for new ideas, with an optional topic', async () => {
    const { sent, ideas, decided, post } = harness([{ id: 'a1', code: 'K7QX' }]);
    await post({ sender: GROUP, member: '6289999999999', device: BOT, message: `@${BOT} ide` });
    await post({
      sender: GROUP,
      member: '6289999999999',
      device: BOT,
      message: `@${BOT} cari ide karier data untuk fresh graduate`,
    });
    expect(ideas.map((i) => i.topic)).toEqual([null, 'karier data untuk fresh graduate']);
    expect(ideas[0]?.by).toBe('whatsapp:6289****9999');
    expect(decided).toEqual([]);
    expect(sent.at(-1)?.message).toContain('karier data untuk fresh graduate');
    // Without a mention nothing happens; a private non-approver is refused.
    await post({ sender: GROUP, member: '6289999999999', device: BOT, message: 'ide' });
    await post({ sender: '6281111111111', device: BOT, message: 'ide' });
    expect(ideas).toHaveLength(2);
    expect(edge.parseIdeaCommand('identitas')).toBeNull();
  });

  it('ignores group chatter without a mention and other groups', async () => {
    const { sent, decided, post } = harness([{ id: 'a1', code: 'K7QX' }]);
    await post({ sender: GROUP, member: '6289999999999', device: BOT, message: 'setuju' });
    await post({
      sender: GROUP,
      member: '6289999999999',
      device: BOT,
      message: '@6281299990000 setuju',
    });
    await post({
      sender: '120363999999999999@g.us',
      member: '6289999999999',
      device: BOT,
      message: `@${BOT} setuju`,
    });
    expect(decided).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('lets any group member who mentions the bot decide, without a code when one is open', async () => {
    const { sent, decided, post } = harness([{ id: 'a1', code: 'K7QX' }]);
    const result = await post({
      sender: GROUP,
      member: '6289999999999',
      device: BOT,
      message: `@${BOT} setuju`,
    });
    expect(result.status).toBe(200);
    expect(decided).toEqual([
      { id: 'a1', decision: 'approve', by: 'whatsapp:6289****9999', note: null },
    ]);
    expect(sent).toEqual([
      { target: GROUP, message: 'Disetujui (kode K7QX). Keputusan tercatat.' },
    ]);
  });

  it('accepts a mention by the bot LID and a member LID', async () => {
    const { deps, decided, post } = harness([{ id: 'a1', code: 'K7QX' }]);
    await post({
      sender: GROUP,
      member: '279712345675386',
      device: BOT,
      message: '@111122223333444 setuju',
    });
    expect(decided).toEqual([]);
    deps.config.botIds = ['111122223333444'];
    await post({
      sender: GROUP,
      member: '279712345675386@lid',
      device: BOT,
      message: '@111122223333444 setuju',
    });
    expect(decided).toEqual([
      { id: 'a1', decision: 'approve', by: 'whatsapp:2797****5386', note: null },
    ]);
  });

  it('needs the code when several are open, and takes a revision note', async () => {
    const { sent, decided, post } = harness([
      { id: 'a1', code: 'K7QX' },
      { id: 'a2', code: 'M3PR' },
    ]);
    const msg = (message: string) =>
      post({ sender: GROUP, member: '6289999999999', device: BOT, message });
    await msg(`@${BOT} setuju`);
    expect(sent.at(-1)?.message).toBe(
      'Ada 2 konten menunggu. Sertakan kodenya, misalnya SETUJU K7QX.',
    );
    await msg(`@${BOT} revisi m3pr ganti foto cover`);
    expect(decided).toEqual([
      { id: 'a2', decision: 'revise', by: 'whatsapp:6289****9999', note: 'ganti foto cover' },
    ]);
    await msg(`@${BOT} tolak ZZZZ`);
    expect(sent.at(-1)?.message).toContain('Kode ZZZZ tidak berlaku');
  });

  it('says so when nothing is waiting', async () => {
    const { sent, post } = harness([]);
    await post({ sender: GROUP, member: '6289999999999', device: BOT, message: `@${BOT} setuju` });
    expect(sent).toEqual([
      { target: GROUP, message: 'Tidak ada konten yang menunggu persetujuan.' },
    ]);
  });

  it('allows only APPROVER_WA in a private chat', async () => {
    const { sent, decided, post } = harness([{ id: 'a1', code: 'K7QX' }]);
    await post({ sender: '6289999999999', message: 'SETUJU K7QX' });
    expect(decided).toEqual([]);
    expect(sent.at(-1)?.message).toBe('Maaf, nomor ini tidak berhak menyetujui konten.');
    await post({ sender: '081234569950', message: 'SETUJU K7QX' });
    expect(decided.map((d) => d.id)).toEqual(['a1']);
  });

  it('parses commands exactly like the shared web helper', () => {
    const cases = [
      'SETUJU K7QX',
      '  tolak k7qx ',
      'Revisi K7QX judul kurang jelas',
      'setuju',
      'revisi ganti foto',
      'setuju dong',
      'SETUJU K0OX',
      'REVISI K7QX',
      'halo',
    ];
    for (const text of cases)
      expect(edge.parseWaCommand(text)).toEqual(shared.parseWaCommand(text));
    for (const n of ['0812-3456-9950', '+62 812 3456 9950', '0215551234', GROUP]) {
      expect(edge.normalizeWaNumber(n)).toBe(shared.normalizeWaNumber(n));
    }
    expect(edge.stripBotMention(`@${BOT} setuju`, BOT)).toBe(
      shared.stripBotMention(`@${BOT} setuju`, BOT),
    );
  });
});
