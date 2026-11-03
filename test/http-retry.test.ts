import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '../src/config.js';
import { createHttpExecutor } from '../src/http.js';

async function listen(
  t: test.TestContext,
  handler: http.RequestListener,
): Promise<{ origin: string }> {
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
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
}

async function retryConfig(origin: string, retries = 2, timeoutMs = 500) {
  const base = await loadConfig(undefined, {
    docsRoot: `${origin}/docs/`,
    apiBaseUrl: `${origin}/`,
    dryRun: false,
  });
  return {
    ...base,
    allowWriteMethods: true,
    auth: {
      ...base.auth,
      headers: { ...base.auth.headers, authorization: 'Bearer retry-secret' },
    },
    request: { ...base.request, retries, timeoutMs, minIntervalMsPerHost: 0 },
  };
}

function scriptedFetch(steps: Array<'timeout' | Response>): {
  fetch: typeof globalThis.fetch;
  calls: () => number;
} {
  let callCount = 0;
  return {
    calls: () => callCount,
    fetch: async (_input, init) => {
      const step = steps[callCount++] ?? steps.at(-1);
      if (step !== 'timeout') return step;
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const rejectAbort = () =>
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        if (signal?.aborted) rejectAbort();
        else signal?.addEventListener('abort', rejectAbort, { once: true });
      });
    },
  };
}

test('runtime retry policy records exact attempts and selects the final response', async (t) => {
  const counts = new Map<string, number>();
  const { origin } = await listen(t, (request, response) => {
    const path = request.url ?? '/';
    const count = (counts.get(path) ?? 0) + 1;
    counts.set(path, count);
    const statuses: Record<string, number[]> = {
      '/500-then-200': [500, 200],
      '/429-then-200': [429, 200],
      '/always-503': [503, 503, 503],
      '/400': [400],
      '/404': [404],
      '/success': [200],
    };
    const status = statuses[path]?.[count - 1] ?? statuses[path]?.at(-1) ?? 500;
    response
      .writeHead(status, { 'content-type': 'text/plain' })
      .end(status >= 500 ? 'retry-secret' : `status-${status}`);
  });
  const executor = createHttpExecutor(await retryConfig(origin));
  const cases = [
    { path: '/500-then-200', requests: 2, statuses: [500, 200], final: 200 },
    { path: '/429-then-200', requests: 2, statuses: [429, 200], final: 200 },
    { path: '/always-503', requests: 3, statuses: [503, 503, 503], final: 503 },
    { path: '/400', requests: 1, statuses: [400], final: 400 },
    { path: '/404', requests: 1, statuses: [404], final: 404 },
    { path: '/success', requests: 1, statuses: [200], final: 200 },
  ];

  for (const entry of cases) {
    const execution = await executor.execute({
      method: 'GET',
      url: `${origin}${entry.path}`,
      headers: { authorization: 'Bearer retry-secret' },
    });
    assert.equal(counts.get(entry.path), entry.requests, entry.path);
    assert.deepEqual(
      execution.attempts?.map((attempt) => attempt.status),
      entry.statuses,
      entry.path,
    );
    assert.deepEqual(
      execution.attempts?.map((attempt) => attempt.attempt),
      entry.statuses.map((_, index) => index + 1),
      entry.path,
    );
    assert.equal(execution.response.status, entry.final, entry.path);
    assert.deepEqual(
      execution.response,
      execution.attempts?.at(-1),
      entry.path,
    );
    if (entry.final === 400) {
      assert.equal(execution.response.error, undefined);
      assert.equal(execution.response.networkError, false);
    }
    assert.doesNotMatch(JSON.stringify(execution), /retry-secret/, entry.path);
  }
});

test('runtime retries connection resets up to the configured limit', async (t) => {
  let requests = 0;
  const { origin } = await listen(t, (request, response) => {
    requests += 1;
    if (requests === 1) request.socket.destroy();
    else response.writeHead(200).end('ok');
  });

  const execution = await createHttpExecutor(
    await retryConfig(origin, 2),
  ).execute({ method: 'GET', url: `${origin}/reset`, headers: {} });

  assert.equal(requests, 2);
  assert.deepEqual(
    execution.attempts?.map((attempt) => attempt.networkError),
    [true, false],
  );
  assert.equal(execution.response.status, 200);
});

test('runtime aborts and retries timed-out attempts only to the configured limit', async () => {
  const scripted = scriptedFetch(['timeout', 'timeout']);
  const origin = 'https://api.example.test';
  const execution = await createHttpExecutor(await retryConfig(origin, 1, 10), {
    fetch: scripted.fetch,
  }).execute({ method: 'GET', url: `${origin}/timeout`, headers: {} });

  assert.equal(scripted.calls(), 2);
  assert.equal(execution.attempts?.length, 2);
  assert.deepEqual(
    execution.attempts?.map((attempt) => attempt.networkError),
    [true, true],
  );
  assert.deepEqual(
    execution.attempts?.map((attempt) => attempt.error),
    ['Timeout after 10ms', 'Timeout after 10ms'],
  );
});

test('runtime can recover when a timed-out attempt is followed by a successful retry', async () => {
  const scripted = scriptedFetch([
    'timeout',
    new Response('recovered', { status: 200 }),
  ]);
  const origin = 'https://api.example.test';
  const execution = await createHttpExecutor(await retryConfig(origin, 1, 10), {
    fetch: scripted.fetch,
  }).execute({
    method: 'GET',
    url: `${origin}/timeout-then-success`,
    headers: {},
  });

  assert.equal(scripted.calls(), 2);
  assert.deepEqual(
    execution.attempts?.map((attempt) => attempt.networkError),
    [true, false],
  );
  assert.deepEqual(
    execution.attempts?.map((attempt) => attempt.status),
    [0, 200],
  );
  assert.equal(execution.response.status, 200);
});

test('runtime marks an origin unreachable after three consecutive transport failures', async () => {
  let calls = 0;
  const origin = 'https://api.example.test';
  const config = await retryConfig(origin, 0);
  const executor = createHttpExecutor(config, {
    fetch: async () => {
      calls += 1;
      throw new TypeError('connect ECONNREFUSED');
    },
  });

  for (let index = 0; index < 3; index += 1) {
    const execution = await executor.execute({
      method: 'GET',
      url: `${origin}/failure-${index}`,
      headers: {},
    });
    assert.equal(execution.response.networkError, true);
  }
  const skipped = await executor.execute({
    method: 'GET',
    url: `${origin}/not-run`,
    headers: {},
  });

  assert.equal(calls, 3);
  assert.equal(skipped.response.skipped, true);
  assert.equal(skipped.response.reason, 'origin-unreachable');
  assert.deepEqual(executor.unreachableOrigins(), [origin]);
});

test('timeouts never mark an origin unreachable', async () => {
  let calls = 0;
  const origin = 'https://api.example.test';
  const executor = createHttpExecutor(await retryConfig(origin, 0), {
    fetch: async () => {
      calls += 1;
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    },
  });

  for (let index = 0; index < 4; index += 1) {
    const execution = await executor.execute({
      method: 'GET',
      url: `${origin}/slow-${index}`,
      headers: {},
    });
    assert.match(String(execution.response.error), /^Timeout after/);
  }

  assert.equal(calls, 4);
  assert.deepEqual(executor.unreachableOrigins(), []);
});

test('a successful request resets the consecutive transport failure count', async () => {
  let calls = 0;
  const origin = 'https://api.example.test';
  const executor = createHttpExecutor(await retryConfig(origin, 0), {
    fetch: async () => {
      calls += 1;
      if (calls === 3) return new Response('ok');
      throw new TypeError('fetch failed');
    },
  });

  for (let index = 0; index < 5; index += 1)
    await executor.execute({
      method: 'GET',
      url: `${origin}/request-${index}`,
      headers: {},
    });

  assert.equal(calls, 5);
  assert.deepEqual(executor.unreachableOrigins(), []);
});

test('runtime does not retry an allowed non-idempotent request by default', async (t) => {
  let requests = 0;
  const { origin } = await listen(t, (_request, response) => {
    requests += 1;
    response.writeHead(500).end('failed');
  });

  const execution = await createHttpExecutor(
    await retryConfig(origin, 3),
  ).execute({
    method: 'POST',
    url: `${origin}/write`,
    headers: {},
    body: '{"write":true}',
  });

  assert.equal(requests, 1);
  assert.equal(execution.attempts?.length, 1);
  assert.equal(execution.response.status, 500);
});
