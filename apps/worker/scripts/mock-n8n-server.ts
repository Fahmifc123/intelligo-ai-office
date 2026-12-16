import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { maskPii } from '@intelligo/shared';
import { SIGNATURE_HEADER, verifySignature } from '@intelligo/shared/hmac';
import { z } from 'zod';

export interface MockCall {
  workflow: string;
  body: unknown;
  signatureValid: boolean;
  receivedAt: string;
}

export interface MockN8nServer {
  url: string;
  port: number;
  calls: MockCall[];
  close(): Promise<void>;
}

const sheets = z
  .record(z.string(), z.array(z.record(z.string(), z.unknown())))
  .parse(
    JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../../../n8n/sample-data/sheets.json'), 'utf8'),
    ),
  );

const SheetRequest = z.object({ sheet: z.string(), range: z.string().optional() });
const DocRequest = z.object({ title: z.string(), markdown: z.string() });

function reply(
  workflow: string,
  body: unknown,
  callNumber: number,
): { status: number; json: unknown } {
  switch (workflow) {
    case 'sheet-read': {
      const request = SheetRequest.safeParse(body);
      if (!request.success) return { status: 400, json: { error: 'sheet wajib diisi' } };
      const rows = sheets[request.data.sheet];
      if (!rows) return { status: 404, json: { error: `Sheet "${request.data.sheet}" tidak ada` } };
      return { status: 200, json: { rows } };
    }
    case 'doc-create': {
      const request = DocRequest.safeParse(body);
      if (!request.success)
        return { status: 400, json: { error: 'title dan markdown wajib diisi' } };
      const id = `mock-${callNumber}-${Date.now().toString(36)}`;
      return {
        status: 200,
        json: { url: `https://docs.google.com/document/d/${id}/edit`, document_id: id },
      };
    }
    default:
      return { status: 200, json: { ok: true, workflow } };
  }
}

/**
 * Local stand-in for n8n: verifies X-Intelligo-Signature like the real workflows must, records
 * calls (GET /__calls, DELETE to reset), and serves the sample sheets from n8n/sample-data.
 */
export function startMockN8nServer(secret: string, port = 0, log = false): Promise<MockN8nServer> {
  const calls: MockCall[] = [];
  const tebarPosts = new Map<string, { id: string; status: string; targets: unknown[] }>();
  const server = createServer((req, res) => {
    const send = (status: number, json: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(json));
    };
    if (req.method === 'GET' && req.url === '/health') return send(200, { status: 'ok' });
    if (req.url === '/__calls') {
      if (req.method === 'DELETE') calls.length = 0;
      return send(200, calls);
    }
    // Tebar API stand-in: honours Idempotency-Key like the real API (replay, no second post).
    const tebar = req.url?.match(/^\/tebar\/v1\/(posts(?:\/[^/]+(?:\/retry)?)?)$/);
    if (tebar?.[1]) {
      const path = tebar[1];
      let rawTebar = '';
      req.on('data', (chunk: Buffer) => {
        rawTebar += chunk.toString('utf8');
      });
      req.on('end', () => {
        const key = String(req.headers['idempotency-key'] ?? '');
        const auth = String(req.headers.authorization ?? '');
        calls.push({
          workflow: `tebar:${req.method ?? 'GET'} ${path}`,
          body: {
            body: parseOrRaw(rawTebar),
            idempotencyKey: key,
            bearer: auth.startsWith('Bearer '),
          },
          signatureValid: true,
          receivedAt: new Date().toISOString(),
        });
        if (req.method === 'POST' && path === 'posts') {
          const existing = tebarPosts.get(key);
          if (existing) {
            res.setHeader('Idempotent-Replayed', 'true');
            return send(200, existing);
          }
          const post = { id: `tp${tebarPosts.size + 1}`, status: 'scheduled', targets: [] };
          if (key) tebarPosts.set(key, post);
          return send(201, post);
        }
        if (req.method === 'POST' && path.endsWith('/retry')) return send(200, { ok: true });
        return send(200, { id: path.split('/')[1], status: 'scheduled', targets: [] });
      });
      return;
    }
    // Instagram Graph API stand-in for the publisher (Fase 10).
    const graph = req.url?.match(/^\/graph\/([^?]+)(?:\?(.*))?$/);
    if (graph?.[1]) {
      const path = graph[1];
      const query = new URLSearchParams(graph[2] ?? '');
      let rawGraph = '';
      req.on('data', (chunk: Buffer) => {
        rawGraph += chunk.toString('utf8');
      });
      req.on('end', () => {
        const params = Object.fromEntries(new URLSearchParams(rawGraph));
        delete params.access_token;
        calls.push({
          workflow: `graph:${req.method ?? 'GET'} ${path}`,
          body: req.method === 'POST' ? params : Object.fromEntries(query),
          signatureValid: true,
          receivedAt: new Date().toISOString(),
        });
        const n = calls.length;
        if (req.method === 'POST' && path.endsWith('/media_publish'))
          return send(200, { id: `m${n}` });
        if (req.method === 'POST' && path.endsWith('/media')) return send(200, { id: `c${n}` });
        if (query.get('fields') === 'permalink')
          return send(200, { permalink: `https://www.instagram.com/p/${path}/` });
        return send(200, { status_code: 'FINISHED' });
      });
      return;
    }
    // Fonnte stand-in (WhatsApp): form-encoded POST /fonnte/send with the raw device token.
    if (req.method === 'POST' && req.url === '/fonnte/send') {
      let rawFonnte = '';
      req.on('data', (chunk: Buffer) => {
        rawFonnte += chunk.toString('utf8');
      });
      req.on('end', () => {
        calls.push({
          workflow: 'fonnte:send',
          body: {
            ...Object.fromEntries(new URLSearchParams(rawFonnte)),
            authorized: Boolean(req.headers.authorization),
          },
          signatureValid: true,
          receivedAt: new Date().toISOString(),
        });
        send(200, { status: true, id: [`wa${calls.length}`] });
      });
      return;
    }
    // Telegram Bot API and Resend stand-ins for the content approval channels (Fase 10).
    const external = req.url?.match(/^\/(?:telegram\/bot[^/]+\/([A-Za-z]+)|resend\/(emails))$/);
    if (req.method === 'POST' && external) {
      const name = external[1] ? `telegram:${external[1]}` : 'resend:emails';
      let rawExternal = '';
      req.on('data', (chunk: Buffer) => {
        rawExternal += chunk.toString('utf8');
      });
      req.on('end', () => {
        let body: unknown;
        try {
          body = JSON.parse(rawExternal);
        } catch {
          body = rawExternal;
        }
        calls.push({
          workflow: name,
          body,
          signatureValid: true,
          receivedAt: new Date().toISOString(),
        });
        send(
          200,
          name.startsWith('telegram:')
            ? { ok: true, result: { message_id: calls.length } }
            : { id: `mock-${calls.length}` },
        );
      });
      return;
    }
    const match = req.url?.match(/^\/webhook\/([a-z-]+)$/);
    if (req.method !== 'POST' || !match?.[1]) return send(404, { error: 'not found' });
    const workflow = match[1];
    let raw = '';
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      const signatureValid = verifySignature(
        raw,
        String(req.headers[SIGNATURE_HEADER.toLowerCase()] ?? ''),
        secret,
      );
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
      calls.push({ workflow, body, signatureValid, receivedAt: new Date().toISOString() });
      if (log)
        console.log(
          `[mock-n8n] ${workflow} signature=${signatureValid ? 'valid' : 'INVALID'} ${maskPii(raw).slice(0, 200)}`,
        );
      if (!signatureValid) return send(401, { error: 'Signature tidak valid' });
      const result = reply(workflow, body, calls.length);
      send(result.status, result.json);
    });
  });
  return new Promise((resolvePromise) => {
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      resolvePromise({
        url: `http://127.0.0.1:${actualPort}/webhook`,
        port: actualPort,
        calls,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function parseOrRaw(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
