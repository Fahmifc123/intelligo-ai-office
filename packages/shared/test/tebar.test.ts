import { describe, expect, it } from 'vitest';
import { signTebar, verifyTebarSignature } from '../src/tebar';

describe('Tebar webhook signature', () => {
  const body = '{"id":"evt_1","type":"post.published","data":{"post_id":"p1"}}';
  const now = 1_800_000_000;

  it('accepts a valid signature and rejects tampering, wrong secret, and old timestamps', () => {
    const header = signTebar(body, 'whsec_x', now);
    expect(header).toMatch(/^t=1800000000,v1=[0-9a-f]{64}$/);
    expect(verifyTebarSignature(body, header, 'whsec_x', now)).toBe(true);
    expect(verifyTebarSignature(`${body} `, header, 'whsec_x', now)).toBe(false);
    expect(verifyTebarSignature(body, header, 'whsec_y', now)).toBe(false);
    expect(verifyTebarSignature(body, header, 'whsec_x', now + 301)).toBe(false);
    expect(verifyTebarSignature(body, 'v1=abc', 'whsec_x', now)).toBe(false);
    expect(verifyTebarSignature(body, '', 'whsec_x', now)).toBe(false);
  });
});
