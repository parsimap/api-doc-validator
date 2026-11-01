import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '../src/config.js';
import { createHttpExecutor } from '../src/http.js';

async function listen(
  t: test.TestContext,
  handler: http.RequestListener,
): Promise<{ server: http.Server; origin: string }> {
  const server = http.createServer(handler);
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    server,
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
}

async function runtimeConfig(origin: string) {
  const base = await loadConfig(undefined, {
    docsRoot: `${origin}/docs/`,
    apiBaseUrl: `${origin}/`,
    dryRun: false,
  });
  return {
    ...base,
    allowWriteMethods: true,
    request: {
      ...base.request,
      timeoutMs: 1000,
      retries: 0,
      concurrency: 1,
      minIntervalMsPerHost: 0,
    },
  };
}

test('runtime follows same-origin relative redirects', async (t) => {
  const requests: string[] = [];
  const { origin } = await listen(t, (request, response) => {
    requests.push(request.url ?? '');
    if (request.url === '/start')
      response.writeHead(302, { location: '/target' }).end();
    else
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end('{"ok":true}');
  });

  const execution = await createHttpExecutor(
    await runtimeConfig(origin),
  ).execute({ method: 'GET', url: `${origin}/start`, headers: {} });

  assert.deepEqual(requests, ['/start', '/target']);
  assert.equal(execution.response.status, 200);
  assert.equal(execution.response.finalUrl, `${origin}/target`);
});

test('runtime refuses a cross-origin redirect before credentials reach its target', async (t) => {
  let foreignRequests = 0;
  const foreign = await listen(t, (_request, response) => {
    foreignRequests += 1;
    response.end('unexpected');
  });
  const source = await listen(t, (_request, response) =>
    response
      .writeHead(302, {
        location: `${foreign.origin}/stolen?api_key=redirect-secret`,
      })
      .end(),
  );
  const config = await runtimeConfig(source.origin);
  config.runtimeSecrets = new Set(['plugin-secret']);

  const execution = await createHttpExecutor(config).execute({
    method: 'GET',
    url: `${source.origin}/start`,
    headers: {
      authorization: 'Bearer auth-secret',
      cookie: 'session=cookie-secret',
      'x-api-key': 'plugin-secret',
    },
  });

  assert.equal(foreignRequests, 0);
  assert.equal(execution.response.status, 302);
  assert.match(String(execution.response.error), /redirect boundary/i);
  assert.doesNotMatch(
    JSON.stringify(execution),
    /auth-secret|cookie-secret|plugin-secret|redirect-secret/,
  );
});

test('runtime applies explicit method and body rules for every redirect status', async (t) => {
  const received = new Map<
    string,
    { method?: string; body: string; contentType?: string }
  >();
  const { origin } = await listen(t, (request, response) => {
    if (request.url?.startsWith('/start/')) {
      const status = Number(request.url.split('/').at(-1));
      response.writeHead(status, { location: `/target/${status}` }).end();
      return;
    }
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      received.set(request.url ?? '', {
        method: request.method,
        body,
        contentType: request.headers['content-type'],
      });
      response.writeHead(200).end('ok');
    });
  });
  const executor = createHttpExecutor(await runtimeConfig(origin));
  const cases = [
    { status: 301, method: 'POST', expectedMethod: 'GET', expectedBody: '' },
    {
      status: 301,
      method: 'PUT',
      expectedMethod: 'PUT',
      expectedBody: '{"value":1}',
    },
    { status: 302, method: 'POST', expectedMethod: 'GET', expectedBody: '' },
    {
      status: 302,
      method: 'PATCH',
      expectedMethod: 'PATCH',
      expectedBody: '{"value":1}',
    },
    { status: 303, method: 'PUT', expectedMethod: 'GET', expectedBody: '' },
    {
      status: 303,
      method: 'GET',
      expectedMethod: 'GET',
      expectedBody: '',
      keepContentType: true,
    },
    {
      status: 303,
      method: 'HEAD',
      expectedMethod: 'HEAD',
      expectedBody: '',
      keepContentType: true,
    },
    {
      status: 307,
      method: 'PUT',
      expectedMethod: 'PUT',
      expectedBody: '{"value":1}',
    },
    {
      status: 307,
      method: 'POST',
      expectedMethod: 'POST',
      expectedBody: '{"value":1}',
    },
    {
      status: 308,
      method: 'PUT',
      expectedMethod: 'PUT',
      expectedBody: '{"value":1}',
    },
    {
      status: 308,
      method: 'POST',
      expectedMethod: 'POST',
      expectedBody: '{"value":1}',
    },
  ];

  for (const entry of cases) {
    await executor.execute({
      method: entry.method,
      url: `${origin}/start/${entry.status}`,
      headers: { 'content-type': 'application/json', 'content-length': '11' },
      body: '{"value":1}',
    });
    const target = received.get(`/target/${entry.status}`);
    assert.deepEqual(
      target,
      {
        method: entry.expectedMethod,
        body: entry.expectedBody,
        contentType:
          entry.expectedBody || entry.keepContentType
            ? 'application/json'
            : undefined,
      },
      String(entry.status),
    );
  }
});

test('runtime does not treat unrelated 3xx statuses as redirects', async (t) => {
  const requests: string[] = [];
  const { origin } = await listen(t, (request, response) => {
    requests.push(request.url ?? '');
    response
      .writeHead(300, { location: '/must-not-run' })
      .end('multiple choices');
  });

  const execution = await createHttpExecutor(
    await runtimeConfig(origin),
  ).execute({ method: 'GET', url: `${origin}/start`, headers: {} });

  assert.deepEqual(requests, ['/start']);
  assert.equal(execution.response.status, 300);
  assert.equal(execution.response.error, undefined);
  assert.equal(execution.response.networkError, false);
});

test('runtime omits bodies on GET and HEAD requests before and after redirects', async (t) => {
  const bodies: string[] = [];
  const { origin } = await listen(t, (request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      bodies.push(body);
      if (request.url === '/start')
        response.writeHead(303, { location: '/target' }).end();
      else response.writeHead(200).end();
    });
  });
  const executor = createHttpExecutor(await runtimeConfig(origin));

  await executor.execute({
    method: 'GET',
    url: `${origin}/start`,
    headers: { 'content-type': 'text/plain' },
    body: 'must-not-send',
  });
  await executor.execute({
    method: 'HEAD',
    url: `${origin}/head`,
    headers: { 'content-type': 'text/plain' },
    body: 'must-not-send',
  });

  assert.deepEqual(bodies, ['', '', '']);
});

test('runtime derives the redirect boundary from the initial request when apiBaseUrl is absent', async (t) => {
  const requests: string[] = [];
  const { origin } = await listen(t, (request, response) => {
    requests.push(request.url ?? '');
    if (request.url === '/start')
      response.writeHead(302, { location: '/target' }).end();
    else response.writeHead(200).end('ok');
  });
  const config = await runtimeConfig(origin);
  config.apiBaseUrl = null;

  const execution = await createHttpExecutor(config).execute({
    method: 'GET',
    url: `${origin}/start`,
    headers: {},
  });

  assert.equal(execution.response.status, 200);
  assert.deepEqual(requests, ['/start', '/target']);
});

test('runtime accepts a bounded same-origin chain and rejects loops at the deterministic limit', async (t) => {
  const requests: string[] = [];
  const { origin } = await listen(t, (request, response) => {
    requests.push(request.url ?? '');
    const match = request.url?.match(/^\/chain\/(\d+)$/);
    const step = Number(match?.[1] ?? 0);
    if (step < 5)
      response.writeHead(302, { location: `/chain/${step + 1}` }).end();
    else response.writeHead(200).end('done');
  });
  const executor = createHttpExecutor(await runtimeConfig(origin));

  const bounded = await executor.execute({
    method: 'GET',
    url: `${origin}/chain/0`,
    headers: {},
  });
  assert.equal(bounded.response.status, 200);
  assert.deepEqual(requests, [
    '/chain/0',
    '/chain/1',
    '/chain/2',
    '/chain/3',
    '/chain/4',
    '/chain/5',
  ]);

  requests.length = 0;
  const loopServer = await listen(t, (_request, response) =>
    response.writeHead(302, { location: '/loop' }).end(),
  );
  const loop = await createHttpExecutor(
    await runtimeConfig(loopServer.origin),
  ).execute({ method: 'GET', url: `${loopServer.origin}/loop`, headers: {} });
  assert.equal(loop.response.status, 302);
  assert.match(String(loop.response.error), /5-redirect limit/);
});

test('runtime reports missing and invalid redirect locations without another request', async (t) => {
  const requests: string[] = [];
  const { origin } = await listen(t, (request, response) => {
    requests.push(request.url ?? '');
    if (request.url === '/missing') response.writeHead(302).end();
    else response.writeHead(302, { location: 'http://[::1' }).end();
  });
  const executor = createHttpExecutor(await runtimeConfig(origin));

  const missing = await executor.execute({
    method: 'GET',
    url: `${origin}/missing`,
    headers: {},
  });
  const invalid = await executor.execute({
    method: 'GET',
    url: `${origin}/invalid`,
    headers: {},
  });

  assert.match(String(missing.response.error), /no Location/i);
  assert.match(String(invalid.response.error), /invalid Location/i);
  assert.deepEqual(requests, ['/missing', '/invalid']);
});

test('runtime re-applies placeholder safety before each redirected hop', async (t) => {
  const requests: string[] = [];
  const { origin } = await listen(t, (request, response) => {
    requests.push(request.url ?? '');
    response.writeHead(302, { location: '/target/{{API_TOKEN}}' }).end();
  });

  const execution = await createHttpExecutor(
    await runtimeConfig(origin),
  ).execute({ method: 'GET', url: `${origin}/start`, headers: {} });

  assert.deepEqual(requests, ['/start']);
  assert.match(
    String(execution.response.error),
    /unresolved credential or environment placeholder/,
  );
});

test('runtime re-applies write-method safety before a redirected hop', async (t) => {
  const requests: string[] = [];
  const { origin } = await listen(t, (request, response) => {
    requests.push(request.url ?? '');
    if (request.url === '/start')
      response.writeHead(307, { location: '/target' }).end();
    else response.writeHead(200).end('unexpected');
  });
  const config = await runtimeConfig(origin);
  config.allowWriteMethods = false;

  const execution = await createHttpExecutor(config).execute({
    method: 'PUT',
    url: `${origin}/start`,
    headers: {},
    body: 'value',
  });

  assert.deepEqual(requests, ['/start']);
  assert.match(
    String(execution.response.error),
    /write-oriented method blocked/i,
  );
});
