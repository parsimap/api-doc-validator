import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { createHttpExecutor } from '../src/http.js';

async function limiterConfig() {
  const base = await loadConfig(undefined, {
    docsRoot: 'https://docs.example.test/',
    apiBaseUrl: 'https://api.example.test/',
    dryRun: false,
  });
  return {
    ...base,
    request: {
      ...base.request,
      retries: 0,
      timeoutMs: 1000,
      minIntervalMsPerHost: 100,
    },
  };
}

function virtualTime() {
  let current = 0;
  return {
    now: () => current,
    sleep: async (milliseconds: number) => {
      current += milliseconds;
    },
  };
}

test('same-host requests start at the configured virtual-time interval', async () => {
  const time = virtualTime();
  const starts: number[] = [];
  const executor = createHttpExecutor(await limiterConfig(), {
    nowMs: time.now,
    sleep: time.sleep,
    fetch: async () => {
      starts.push(time.now());
      return new Response('ok', { status: 200 });
    },
  });

  await Promise.all([
    executor.execute({
      method: 'GET',
      url: 'https://api.example.test/one',
      headers: {},
    }),
    executor.execute({
      method: 'GET',
      url: 'https://api.example.test/two',
      headers: {},
    }),
    executor.execute({
      method: 'GET',
      url: 'https://api.example.test/three',
      headers: {},
    }),
  ]);

  assert.deepEqual(starts, [0, 100, 200]);
});

test('different hosts do not share a throttle queue', async () => {
  const time = virtualTime();
  const starts: Array<{ host: string; at: number }> = [];
  const config = await limiterConfig();
  config.apiBaseUrl = null;
  const executor = createHttpExecutor(config, {
    nowMs: time.now,
    sleep: time.sleep,
    fetch: async (input) => {
      starts.push({ host: new URL(String(input)).host, at: time.now() });
      return new Response('ok', { status: 200 });
    },
  });

  await Promise.all([
    executor.execute({
      method: 'GET',
      url: 'https://api.example.test/one',
      headers: {},
    }),
    executor.execute({
      method: 'GET',
      url: 'https://other.example.test/two',
      headers: {},
    }),
  ]);

  assert.deepEqual(starts, [
    { host: 'api.example.test', at: 0 },
    { host: 'other.example.test', at: 0 },
  ]);
});

test('every redirect hop enters the same host throttle queue', async () => {
  const time = virtualTime();
  const starts: Array<{ path: string; at: number }> = [];
  const executor = createHttpExecutor(await limiterConfig(), {
    nowMs: time.now,
    sleep: time.sleep,
    fetch: async (input) => {
      const url = new URL(String(input));
      starts.push({ path: url.pathname, at: time.now() });
      return url.pathname === '/one'
        ? new Response(null, { status: 302, headers: { location: '/two' } })
        : url.pathname === '/two'
          ? new Response(null, { status: 302, headers: { location: '/three' } })
          : new Response('ok', { status: 200 });
    },
  });

  await executor.execute({
    method: 'GET',
    url: 'https://api.example.test/one',
    headers: {},
  });

  assert.deepEqual(starts, [
    { path: '/one', at: 0 },
    { path: '/two', at: 100 },
    { path: '/three', at: 200 },
  ]);
});

test('initial throttle wait is outside the attempt timeout and latency window', async () => {
  const time = virtualTime();
  const signals: boolean[] = [];
  const config = await limiterConfig();
  config.request.timeoutMs = 50;
  const executor = createHttpExecutor(config, {
    nowMs: time.now,
    monotonicNowMs: time.now,
    sleep: time.sleep,
    fetch: async (_input, init) => {
      signals.push(init?.signal?.aborted ?? false);
      return new Response('ok', { status: 200 });
    },
  });

  const first = await executor.execute({
    method: 'GET',
    url: 'https://api.example.test/one',
    headers: {},
  });
  const second = await executor.execute({
    method: 'GET',
    url: 'https://api.example.test/two',
    headers: {},
  });

  assert.deepEqual(signals, [false, false]);
  assert.equal(first.response.status, 200);
  assert.equal(second.response.status, 200);
  assert.equal(second.response.networkError, false);
  assert.equal(second.response.latencyMs, 0);
});

test('a failed request does not retain the host queue', async () => {
  const time = virtualTime();
  const starts: number[] = [];
  let call = 0;
  const executor = createHttpExecutor(await limiterConfig(), {
    nowMs: time.now,
    sleep: time.sleep,
    fetch: async () => {
      starts.push(time.now());
      call += 1;
      if (call === 1) throw new Error('connection failed');
      return new Response('ok', { status: 200 });
    },
  });

  const [failed, succeeded] = await Promise.all([
    executor.execute({
      method: 'GET',
      url: 'https://api.example.test/one',
      headers: {},
    }),
    executor.execute({
      method: 'GET',
      url: 'https://api.example.test/two',
      headers: {},
    }),
  ]);

  assert.deepEqual(starts, [0, 100]);
  assert.equal(failed.response.networkError, true);
  assert.equal(succeeded.response.status, 200);
});

test('an injected dispatcher is passed only when explicitly configured', async () => {
  const dispatcher = { close: async () => {} };
  const seen: unknown[] = [];
  const config = await limiterConfig();
  config.request.minIntervalMsPerHost = 0;
  const executor = createHttpExecutor(config, {
    dispatcher,
    fetch: async (_input, init) => {
      seen.push((init as RequestInit & { dispatcher?: unknown }).dispatcher);
      return new Response('ok', { status: 200 });
    },
  });
  await executor.execute({
    method: 'GET',
    url: 'https://api.example.test/one',
    headers: {},
  });
  assert.deepEqual(seen, [dispatcher]);
});
