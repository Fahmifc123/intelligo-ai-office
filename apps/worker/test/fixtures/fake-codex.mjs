#!/usr/bin/env node
// Stand-in for `codex exec ... -C <dir> -`. Writes a PNG into <dir> unless FAKE_CODEX_MODE says otherwise.
import { writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const args = process.argv.slice(2);
const dir = args[args.indexOf('-C') + 1];
let stdin = '';
process.stdin.on('data', (c) => (stdin += c));
process.stdin.on('end', () => {
  if (process.env.FAKE_CODEX_LOG)
    appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify({ args, stdin }) + '\n');
  const mode = process.env.FAKE_CODEX_MODE ?? 'ok';
  if (mode === 'quota') {
    process.stderr.write('ERROR: You have hit your usage limit.\n');
    process.exit(1);
  }
  if (mode === 'auth') {
    process.stderr.write('Not logged in. Please run codex login\n');
    process.exit(1);
  }
  if (mode === 'none') {
    process.stdout.write('selesai tanpa gambar\n');
    return;
  }
  const size = 64,
    rows = [];
  for (let y = 0; y < size; y++) {
    const r = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x++) r.set([255, 84, 0], 1 + x * 3);
    rows.push(r);
  }
  const crcT = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b) => {
    let c = 0xffffffff;
    for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (t, d) => {
    const l = Buffer.alloc(4);
    l.writeUInt32BE(d.length);
    const body = Buffer.concat([Buffer.from(t), d]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(body));
    return Buffer.concat([l, body, c]);
  };
  const h = Buffer.alloc(13);
  h.writeUInt32BE(size, 0);
  h.writeUInt32BE(size, 4);
  h.set([8, 2, 0, 0, 0], 8);
  writeFileSync(
    join(dir, 'ilustrasi.png'),
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', h),
      chunk('IDAT', deflateSync(Buffer.concat(rows))),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  );
  process.stdout.write('Gambar disimpan ke ilustrasi.png\n');
});
