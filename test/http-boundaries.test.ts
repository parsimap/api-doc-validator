import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { createHttpExecutor, materializeRequest } from '../src/http.js';
import type { MaterializeConfig, MaterializedRequest } from '../src/types.js';

const materializeConfig = (
  overrides: Partial<MaterializeConfig> = {},
): MaterializeConfig => ({
  docsRoot: 'https://docs.example.test/reference/',
  apiBaseUrl: 'https://api.example.test/v1/',
  auth: { headers: {}, query: {} },
  request: { userAgent: 'validator-test/1.0' },
  ...overrides,
});

async function executorConfig(
  overrides: {
    retries?: number;
    maxResponseBytes?: number;
    timeoutMs?: number;
    minIntervalMsPerHost?: number;
  } = {},
) {
  const base = await loadConfig(undefined, {
    docsRoot: 'https://docs.example.test/',
    apiBaseUrl: 'https://api.example.test/',
    dryRun: false,
  });
  return {
    ...base,
    allowWriteMethods: true,
    request: {
      ...base.request,
      retries: 0,
      timeoutMs: 1000,
      minIntervalMsPerHost: 0,
      ...overrides,
    },
  };
}

interface FetchCall {
  url: string;
  init: RequestInit;
}

function recordingFetch(
  respond: (call: FetchCall, index: number) => Response | Promise<Response>,
): { fetch: typeof globalThis.fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  return {
    calls,
    fetch: async (input, init) => {
      const call = { url: String(input), init: init ?? {} };
      calls.push(call);
      return respond(call, calls.length - 1);
    },
  };
}

function chunked(chunks: number[][], init: ResponseInit = {}): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
      controller.close();
    },
  });
  return new Response(stream, init);
}

test('materialization takes the method from the example, then the endpoint, then GET, upper-cased', () => {
  const config = materializeConfig();
  assert.equal(
    materializeRequest(
      { method: 'post', url: 'https://api.example.test/v1/a' },
      { method: 'GET', path: '/a' },
      config,
    ).method,
    'POST',
  );
  assert.equal(
    materializeRequest(
      { url: 'https://api.example.test/v1/a' },
      { method: 'delete', path: '/a' },
      config,
    ).method,
    'DELETE',
  );
  assert.equal(
    materializeRequest({ url: 'https://api.example.test/v1/a' }, null, config)
      .method,
    'GET',
  );
});

test('materialization moves every absolute example onto the configured API origin', () => {
  const config = materializeConfig();
  assert.equal(
    materializeRequest(
      { url: 'https://docs.example.test/widgets?limit=2' },
      null,
      config,
    ).url,
    'https://api.example.test/widgets?limit=2',
  );
  assert.equal(
    materializeRequest(
      { url: 'https://other.example.test/widgets?limit=2' },
      null,
      config,
    ).url,
    'https://api.example.test/widgets?limit=2',
  );
  assert.equal(
    materializeRequest(
      { url: 'https://api.example.test/v1/users/123' },
      null,
      materializeConfig({ apiBaseUrl: 'http://localhost:8080/v1/' }),
    ).url,
    'http://localhost:8080/v1/users/123',
  );
  assert.equal(
    materializeRequest(
      { url: 'https://docs.example.test/widgets' },
      null,
      materializeConfig({ apiBaseUrl: null }),
    ).url,
    'https://docs.example.test/widgets',
  );
  assert.equal(
    materializeRequest(
      { url: 'https://docs.example.test/widgets' },
      null,
      materializeConfig({ docsRoot: null }),
    ).url,
    'https://api.example.test/widgets',
  );
});

test('materialization does not hide failures after an absolute URL is parsed', (t) => {
  const NativeURL = globalThis.URL;
  class ThrowingRewriteURL extends NativeURL {
    constructor(input: string | URL, base?: string | URL) {
      if (
        String(input) === '/widgets?limit=2' &&
        String(base) === 'https://api.example.test/v1/'
      ) {
        throw new Error('origin rewrite failed');
      }
      super(input, base);
    }
  }
  globalThis.URL = ThrowingRewriteURL;
  t.after(() => {
    globalThis.URL = NativeURL;
  });

  assert.throws(
    () =>
      materializeRequest(
        { url: 'https://docs.example.test/widgets?limit=2' },
        null,
        materializeConfig(),
      ),
    /origin rewrite failed/,
  );
});

test('the runtime refuses an initial request outside the configured API origin', async () => {
  const { fetch, calls } = recordingFetch(() => new Response('unexpected'));
  const execution = await createHttpExecutor(await executorConfig(), {
    fetch,
  }).execute({
    method: 'GET',
    url: 'https://production.example.test/v1/users/123',
    headers: {},
  });

  assert.equal(calls.length, 0);
  assert.equal(execution.response?.networkError, true);
  assert.match(execution.response?.error ?? '', /configured API origin/);
});

test('materialization resolves relative examples, endpoint paths, and the root against the API base URL', () => {
  const config = materializeConfig();
  assert.equal(
    materializeRequest({ url: 'widgets?x=1' }, null, config).url,
    'https://api.example.test/v1/widgets?x=1',
  );
  assert.equal(
    materializeRequest({}, { method: 'GET', path: 'items' }, config).url,
    'https://api.example.test/v1/items',
  );
  assert.equal(
    materializeRequest({}, null, config).url,
    'https://api.example.test/',
  );
  assert.equal(
    materializeRequest(
      { url: 'https://api.example.test/v1/explicit' },
      { method: 'GET', path: '/ignored' },
      config,
    ).url,
    'https://api.example.test/v1/explicit',
    'an explicit example URL wins over the endpoint path',
  );
});

test('configured query credentials fill absent parameters and every placeholder form, never a concrete value', () => {
  const config = materializeConfig({
    auth: { headers: {}, query: { key: 'real-secret' } },
  });
  const keyOf = (url: string): string | null =>
    new URL(materializeRequest({ url }, null, config).url).searchParams.get(
      'key',
    );
  assert.equal(keyOf('https://api.example.test/v1/a'), 'real-secret');
  assert.equal(
    keyOf('https://api.example.test/v1/a?key=documented-concrete'),
    'documented-concrete',
  );
  for (const placeholder of [
    '{{apiKey}}',
    '${API_KEY}',
    'YOURKEY',
    'YOUR_API_KEY',
    'YOUR-TOKEN',
    'your key',
    '<your api token>',
    '<my key here>',
    '<credential>',
  ]) {
    assert.equal(
      keyOf(
        `https://api.example.test/v1/a?key=${encodeURIComponent(placeholder)}`,
      ),
      'real-secret',
      placeholder,
    );
  }
});

test('materialized headers default accept and user agent, then apply example and credential headers in order', () => {
  const plain = materializeRequest(
    { url: 'https://api.example.test/v1/a' },
    null,
    materializeConfig(),
  );
  assert.deepEqual(plain.headers, {
    accept: 'application/json',
    'user-agent': 'validator-test/1.0',
  });
  const layered = materializeRequest(
    {
      url: 'https://api.example.test/v1/a',
      headers: {
        accept: 'text/csv',
        'x-trace': 'doc',
        authorization: 'documented',
      },
    },
    null,
    materializeConfig({
      auth: { headers: { authorization: 'Bearer configured' }, query: {} },
    }),
  );
  assert.deepEqual(layered.headers, {
    accept: 'text/csv',
    'user-agent': 'validator-test/1.0',
    'x-trace': 'doc',
    authorization: 'Bearer configured',
  });
  assert.equal(layered.body, undefined);
});

test('an empty response body and an absent content type are recorded as empty', async () => {
  const { fetch } = recordingFetch(() => new Response(null, { status: 204 }));
  const execution = await createHttpExecutor(await executorConfig(), {
    fetch,
  }).execute({
    method: 'GET',
    url: 'https://api.example.test/empty',
    headers: {},
  });
  assert.equal(execution.response?.bodyText, '');
  assert.equal(execution.response?.bodyBytes, 0);
  assert.equal(execution.response?.bodyTruncated, false);
  assert.equal(execution.response?.contentType, '');
});

test('a body that fills the byte budget exactly and then continues is truncated', async () => {
  const { fetch } = recordingFetch(() =>
    chunked([[0x61, 0x62, 0x63, 0x64], [0x65]]),
  );
  const execution = await createHttpExecutor(
    await executorConfig({ maxResponseBytes: 4 }),
    { fetch },
  ).execute({
    method: 'GET',
    url: 'https://api.example.test/full',
    headers: {},
  });
  assert.equal(execution.response?.bodyText, 'abcd');
  assert.equal(execution.response?.bodyBytes, 4);
  assert.equal(execution.response?.bodyTruncated, true);
});

test('an untruncated body that ends inside a multi-byte character keeps the replacement character', async () => {
  const { fetch } = recordingFetch(() => chunked([[0x61], [0xc3]]));
  const execution = await createHttpExecutor(
    await executorConfig({ maxResponseBytes: 10 }),
    { fetch },
  ).execute({
    method: 'GET',
    url: 'https://api.example.test/partial',
    headers: {},
  });
  assert.equal(execution.response?.bodyText, 'a�');
  assert.equal(execution.response?.bodyTruncated, false);
});

test('only diagnostic response headers are recorded', async () => {
  const headers = {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    etag: '"v1"',
    'x-request-id': 'req-1',
    'x-correlation-id': 'corr-1',
    server: 'cloudflare',
    'cf-ray': 'trace-1',
    'x-unlisted': 'dropped',
  };
  const { fetch } = recordingFetch(
    () => new Response('{}', { status: 200, headers }),
  );
  const execution = await createHttpExecutor(await executorConfig(), {
    fetch,
  }).execute({
    method: 'GET',
    url: 'https://api.example.test/headers',
    headers: {},
  });
  assert.deepEqual(execution.response?.responseHeaders, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    etag: '"v1"',
    'x-request-id': 'req-1',
    'x-correlation-id': 'corr-1',
    server: 'cloudflare',
    'cf-ray': 'trace-1',
  });
  assert.equal(execution.response?.contentType, 'application/json');
});

test('retries cover idempotent methods on network errors, 429, and 5xx only', async () => {
  const config = await executorConfig({ retries: 1 });
  const attemptsFor = async (
    method: string,
    outcome: number | 'network',
  ): Promise<number> => {
    const { fetch, calls } = recordingFetch(() => {
      if (outcome === 'network') throw new TypeError('fetch failed');
      return new Response('x', { status: outcome });
    });
    await createHttpExecutor(config, { fetch }).execute({
      method,
      url: 'https://api.example.test/retry',
      headers: {},
    });
    return calls.length;
  };
  for (const method of ['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS', 'TRACE'])
    assert.equal(await attemptsFor(method, 503), 2, `${method} 503`);
  for (const method of ['POST', 'PATCH'])
    assert.equal(await attemptsFor(method, 503), 1, `${method} 503`);
  assert.equal(await attemptsFor('GET', 429), 2);
  assert.equal(await attemptsFor('GET', 500), 2);
  assert.equal(await attemptsFor('GET', 'network'), 2);
  assert.equal(await attemptsFor('GET', 499), 1);
  assert.equal(await attemptsFor('GET', 404), 1);
});

test('a request without a method is sent and recorded as GET with its full evidence', async () => {
  const { fetch, calls } = recordingFetch(
    () =>
      new Response('{"ok":true}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  );
  const execution = await createHttpExecutor(await executorConfig(), {
    fetch,
  }).execute({
    url: 'https://api.example.test/default',
    headers: { 'x-a': 'b' },
    body: '{"q":1}',
  } as unknown as MaterializedRequest);
  assert.equal(calls[0].init.method, 'GET');
  assert.deepEqual(execution.request, {
    method: 'GET',
    url: 'https://api.example.test/default',
    headers: { 'x-a': 'b' },
    body: '{"q":1}',
  });
});

test('a network failure is recorded as not ok', async () => {
  const { fetch } = recordingFetch(() => {
    throw new TypeError('fetch failed');
  });
  const execution = await createHttpExecutor(await executorConfig(), {
    fetch,
  }).execute({
    method: 'GET',
    url: 'https://api.example.test/down',
    headers: {},
  });
  assert.equal(execution.response?.ok, false);
  assert.equal(execution.response?.networkError, true);
  assert.equal(execution.response?.status, 0);
});

test('the attempt timeout is cleared once a response arrives', async () => {
  const { fetch } = recordingFetch(() => new Response('ok'));
  const timers = () =>
    process
      .getActiveResourcesInfo()
      .filter((resource) => resource === 'Timeout').length;
  const before = timers();
  await createHttpExecutor(await executorConfig({ timeoutMs: 60_000 }), {
    fetch,
  }).execute({
    method: 'GET',
    url: 'https://api.example.test/fast',
    headers: {},
  });
  assert.equal(timers(), before);
});

test('the first request to a host never waits for pacing', async () => {
  const sleeps: number[] = [];
  const { fetch } = recordingFetch(() => new Response('ok'));
  const executor = createHttpExecutor(
    await executorConfig({ minIntervalMsPerHost: 100 }),
    {
      fetch,
      nowMs: () => 1_000,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    },
  );
  await executor.execute({
    method: 'GET',
    url: 'https://api.example.test/first',
    headers: {},
  });
  assert.deepEqual(sleeps, []);
  await executor.execute({
    method: 'GET',
    url: 'https://api.example.test/second',
    headers: {},
  });
  assert.deepEqual(sleeps, [100]);
});

test('a 303 from POST drops every body header but keeps the rest', async () => {
  const { fetch, calls } = recordingFetch((_call, index) =>
    index === 0
      ? new Response(null, { status: 303, headers: { location: '/after' } })
      : new Response('ok'),
  );
  await createHttpExecutor(await executorConfig(), { fetch }).execute({
    method: 'POST',
    url: 'https://api.example.test/submit',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': '2',
      'Transfer-Encoding': 'chunked',
      'x-keep': 'yes',
    },
    body: '{}',
  });
  assert.equal(calls[1].init.method, 'GET');
  assert.deepEqual(calls[1].init.headers, { 'x-keep': 'yes' });
  assert.equal(calls[1].init.body, undefined);
});
