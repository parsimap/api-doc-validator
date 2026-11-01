import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createHttpExecutor } from '../src/http.js';
import { assertNoResourceLeaks } from './helpers/resources.js';

test('network integration cleanup retains no servers, sockets, timers, or temporary directories', async (t) => {
  let directory = '';
  await assertNoResourceLeaks(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'validator-leaks-'));
    const server = http.createServer((request, response) => {
      if (request.url === '/redirect')
        response.writeHead(302, { location: '/ok' }).end();
      else if (request.url === '/timeout') {
        /* leave open until the executor aborts it */
      } else
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end('{"ok":true}');
    });
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.rm(directory, { recursive: true, force: true });
    };
    t.after(close);
    try {
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const base = await loadConfig(undefined, {
        docsRoot: `${origin}/docs/`,
        apiBaseUrl: `${origin}/`,
        dryRun: false,
      });
      const executor = createHttpExecutor({
        ...base,
        request: {
          ...base.request,
          retries: 0,
          timeoutMs: 20,
          minIntervalMsPerHost: 0,
        },
      });
      await executor.execute({
        method: 'GET',
        url: `${origin}/ok`,
        headers: {},
      });
      await executor.execute({
        method: 'GET',
        url: `${origin}/redirect`,
        headers: {},
      });
      await executor.execute({
        method: 'GET',
        url: `${origin}/timeout`,
        headers: {},
      });
    } finally {
      await close();
    }
  });
  await assert.rejects(fs.access(directory), { code: 'ENOENT' });
});
