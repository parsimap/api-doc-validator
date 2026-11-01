import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { acquireDocumentation } from '../src/acquisition.js';
import { loadConfig } from '../src/config.js';
import { createHttpExecutor } from '../src/http.js';

test('documentation crawling stops at maxPages and reports queued pages as truncated', async (t) => {
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://fixture.invalid')
      .pathname;
    requests.push(pathname);
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(
      pathname === '/docs/'
        ? '<html><body><a href="one">One</a><a href="two">Two</a><a href="three">Three</a></body></html>'
        : `<html><body><h1>${pathname}</h1></body></html>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = await loadConfig(undefined, {
    docsRoot: `${origin}/docs/`,
    dryRun: true,
    maxPages: 2,
  });

  const [acquisition] = await acquireDocumentation(config);

  assert.deepEqual(requests, ['/docs/', '/docs/one']);
  assert.equal(acquisition.crawl.truncated, true);
  assert.deepEqual(acquisition.crawl.stats, {
    visited: 2,
    fetched: 2,
    failed: 0,
    remaining: 2,
  });
  assert.deepEqual(
    acquisition.crawl.pages.map((page) => new URL(page.url).pathname),
    ['/docs/', '/docs/one'],
  );
});

test('runtime responses are capped at maxResponseBytes and visibly marked truncated', async (t) => {
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    requests.push(request.url ?? '');
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('abcdefghijklmnop');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const base = await loadConfig(undefined, {
    docsRoot: `${origin}/docs/`,
    dryRun: true,
  });
  const config = {
    ...base,
    request: {
      ...base.request,
      retries: 0,
      minIntervalMsPerHost: 0,
      maxResponseBytes: 8,
    },
  };

  const execution = await createHttpExecutor(config).execute({
    method: 'GET',
    url: `${origin}/api/large`,
    headers: {},
  });

  assert.deepEqual(requests, ['/api/large']);
  assert.equal(execution.response.status, 200);
  assert.equal(execution.response.bodyText, 'abcdefgh');
  assert.equal(execution.response.bodyBytes, 8);
  assert.equal(execution.response.bodyTruncated, true);
});

test('limits reached exactly are not reported as truncated', async (t) => {
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://fixture.invalid')
      .pathname;
    requests.push(pathname);
    response.writeHead(200, {
      'content-type': pathname.startsWith('/api/') ? 'text/plain' : 'text/html',
    });
    if (pathname === '/api/exact') response.end('abcdefgh');
    else
      response.end(
        pathname === '/docs/'
          ? '<html><body><a href="one">One</a></body></html>'
          : '<html><body><h1>One</h1></body></html>',
      );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = await loadConfig(undefined, {
    docsRoot: `${origin}/docs/`,
    dryRun: true,
    maxPages: 2,
  });

  const [acquisition] = await acquireDocumentation(config);
  assert.equal(acquisition.crawl.truncated, false);
  assert.deepEqual(acquisition.crawl.stats, {
    visited: 2,
    fetched: 2,
    failed: 0,
    remaining: 0,
  });

  const execution = await createHttpExecutor({
    ...config,
    request: {
      ...config.request,
      retries: 0,
      minIntervalMsPerHost: 0,
      maxResponseBytes: 8,
    },
  }).execute({ method: 'GET', url: `${origin}/api/exact`, headers: {} });
  assert.equal(execution.response.bodyText, 'abcdefgh');
  assert.equal(execution.response.bodyBytes, 8);
  assert.equal(execution.response.bodyTruncated, false);
  assert.deepEqual(requests, ['/docs/', '/docs/one', '/api/exact']);
});

test('a redirected documentation root is not fetched twice against the maxPages budget', async (t) => {
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://fixture.invalid')
      .pathname;
    requests.push(pathname);
    if (pathname === '/docs') {
      response.writeHead(301, { location: '/docs/' });
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(
      pathname === '/docs/'
        ? '<html><body><a href="/docs/">Home</a><a href="one">One</a></body></html>'
        : '<html><body><a href="/docs/">Home</a></body></html>',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = await loadConfig(undefined, {
    docsRoot: `${origin}/docs`,
    dryRun: true,
    maxPages: 2,
  });

  const [acquisition] = await acquireDocumentation(config);

  assert.deepEqual(requests, ['/docs', '/docs/', '/docs/one']);
  assert.deepEqual(
    acquisition.crawl.pages.map((page) => new URL(page.url).pathname),
    ['/docs/', '/docs/one'],
  );
  assert.equal(acquisition.crawl.truncated, false);
});

test('an alias queued before its redirect target does not leave a false truncation', async (t) => {
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://fixture.invalid')
      .pathname;
    requests.push(pathname);
    if (pathname === '/docs/alias') {
      response.writeHead(301, { location: '/docs/target' });
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(
      pathname === '/docs/'
        ? '<html><body><a href="alias">Alias</a><a href="target">Target</a></body></html>'
        : '<html><body><h1>Target</h1></body></html>',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = await loadConfig(undefined, {
    docsRoot: `${origin}/docs/`,
    dryRun: true,
    maxPages: 2,
  });

  const [acquisition] = await acquireDocumentation(config);

  assert.deepEqual(requests, ['/docs/', '/docs/alias', '/docs/target']);
  assert.deepEqual(
    acquisition.crawl.pages.map((page) => new URL(page.url).pathname),
    ['/docs/', '/docs/target'],
  );
  assert.equal(acquisition.crawl.truncated, false);
  assert.equal(acquisition.crawl.stats.remaining, 0);
});

test('a byte cap inside a multi-byte character drops the partial character', async (t) => {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    // `€` is three UTF-8 bytes; a 5-byte cap ends two bytes into it.
    response.end(request.url === '/api/split' ? 'abc€def' : 'abc€');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const base = await loadConfig(undefined, {
    docsRoot: `${origin}/docs/`,
    dryRun: true,
  });
  const executor = (maxResponseBytes: number) =>
    createHttpExecutor({
      ...base,
      request: {
        ...base.request,
        retries: 0,
        minIntervalMsPerHost: 0,
        maxResponseBytes,
      },
    });

  const split = await executor(5).execute({
    method: 'GET',
    url: `${origin}/api/split`,
    headers: {},
  });
  assert.equal(split.response.bodyText, 'abc');
  assert.equal(split.response.bodyBytes, 5);
  assert.equal(split.response.bodyTruncated, true);

  const whole = await executor(6).execute({
    method: 'GET',
    url: `${origin}/api/whole`,
    headers: {},
  });
  assert.equal(whole.response.bodyText, 'abc€');
  assert.equal(whole.response.bodyTruncated, false);
});
