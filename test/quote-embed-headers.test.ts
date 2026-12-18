import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Express } from 'express';
import { JN_API_KEY_DUMMY } from './allowed-literals';

const FRAME_ANCESTORS = "frame-ancestors 'self' https://kanddroofingnc.com https://www.kanddroofingnc.com";

const savedEnv = {
  nodeEnv: process.env.NODE_ENV,
  sessionSecret: process.env.SESSION_SECRET,
  databaseUrl: process.env.DATABASE_URL,
};

let server: Server;
let base: string;

function restoreEnv() {
  if (savedEnv.nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = savedEnv.nodeEnv;
  if (savedEnv.sessionSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = savedEnv.sessionSecret;
  if (savedEnv.databaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedEnv.databaseUrl;
}

function builtAssetPath(): string {
  const dir = path.join(process.cwd(), 'dist', 'assets');
  const file = fs.readdirSync(dir).find((name) => name.endsWith('.js') || name.endsWith('.css'));
  assert.ok(file, 'dist/assets is missing a built file; run npm run build first');
  return `/assets/${file}`;
}

async function readHeaders(urlPath: string) {
  const res = await fetch(`${base}${urlPath}`, { redirect: 'manual' });
  await res.arrayBuffer();
  return {
    status: res.status,
    type: res.headers.get('content-type'),
    csp: res.headers.get('content-security-policy'),
    xfo: res.headers.get('x-frame-options'),
    corp: res.headers.get('cross-origin-resource-policy'),
    nosniff: res.headers.get('x-content-type-options'),
  };
}

before(async () => {
  process.env.NODE_ENV = 'production';
  process.env.SESSION_SECRET = JN_API_KEY_DUMMY;
  process.env.DATABASE_URL = 'postgresql://127.0.0.1:1/quote_embed_headers?connect_timeout=1';
  const loaded = await import('../server/index.ts') as { default: Express };
  const app = loaded.default;
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  restoreEnv();
  if (!server) return;
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

describe('quote embed headers', () => {
  const quotePaths = ['/quote', '/quote/', '/quote?embed=1', '/quote/?embed=1'];

  for (const urlPath of quotePaths) {
    it(`lets the K&D site frame ${urlPath}`, async () => {
      const res = await fetch(`${base}${urlPath}`, { redirect: 'manual' });
      const html = await res.text();
      assert.equal(res.status, 200, urlPath);
      assert.match(res.headers.get('content-type') || '', /text\/html/);
      assert.match(html, /id="root"/);
      assert.equal(res.headers.get('x-frame-options'), null);
      assert.equal(res.headers.get('content-security-policy'), FRAME_ANCESTORS);
      assert.equal(res.headers.get('content-security-policy')?.includes(';'), false);
      assert.equal(res.headers.get('cross-origin-resource-policy'), 'cross-origin');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    });
  }

  it('keeps every other route same-origin with no CSP', async () => {
    const assetPath = builtAssetPath();
    const locked = ['/', '/login', '/api/roof/maps-key', assetPath, '/?embed=1', '/quotes', '/quote/extra'];
    for (const urlPath of locked) {
      const headers = await readHeaders(urlPath);
      assert.equal(headers.xfo, 'SAMEORIGIN', `${urlPath} xfo=${headers.xfo} status=${headers.status}`);
      assert.equal(headers.csp, null, urlPath);
      assert.equal(headers.corp, 'same-origin', urlPath);
      assert.equal(headers.nosniff, 'nosniff', urlPath);
      if (urlPath === '/api/roof/maps-key') assert.equal(headers.status, 200);
      if (urlPath === assetPath) assert.equal(headers.status, 200);
      if (urlPath === '/' || urlPath === '/login') {
        assert.equal(headers.status, 200);
        assert.match(headers.type || '', /text\/html/);
      }
    }
  });
});
