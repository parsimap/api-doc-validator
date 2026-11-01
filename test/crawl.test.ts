import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  crawlDocumentation,
  fetchSelectedDocumentation,
} from '../src/crawl.js';
import type { ResolvedValidatorConfig } from '../src/types.js';

type Route = (response: http.ServerResponse) => void;
interface TestContext {
  after: (fn: () => Promise<void>) => void;
}

const html =
  (body: string): Route =>
  (response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`<!doctype html><html><body>${body}</body></html>`);
  };
const redirect =
  (location: string): Route =>
  (response) => {
    response.writeHead(302, { location });
    response.end();
  };

/** One server answers as both 127.0.0.1 and localhost, which are different origins, and logs the host of every request. */
async function startServer(
  t: TestContext,
  routes: (origin: string, alias: string) => Record<string, Route>,
) {
  const requests: string[] = [];
  let table: Record<string, Route> = {};
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fixture.invalid');
    requests.push(`${request.headers.host?.split(':')[0]}${url.pathname}`);
    (
      table[url.pathname] ??
      ((res: http.ServerResponse) => {
        res.writeHead(404);
        res.end();
      })
    )(response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  table = routes(origin, `http://localhost:${port}`);
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { origin, requests };
}

function crawlConfig(
  docsRoot: string,
  pages: string[] = [],
): ResolvedValidatorConfig {
  return {
    docsRoot,
    pages,
    maxPages: 20,
    allow: [],
    deny: [],
    request: { timeoutMs: 3000, userAgent: 'crawl-test' },
  } as unknown as ResolvedValidatorConfig;
}

test('a documentation redirect may move within the documentation origin', async (t) => {
  const { origin } = await startServer(t, () => ({
    '/docs/': html('<a href="/docs/old">old</a>'),
    '/docs/old': redirect('/docs/new'),
    '/docs/new': html('<h1>New</h1>'),
  }));
  const result = await crawlDocumentation(crawlConfig(`${origin}/docs/`));
  assert.deepEqual(
    result.pages.map((page) => page.url),
    [`${origin}/docs/`, `${origin}/docs/new`],
  );
  assert.deepEqual(result.failures, []);
});

test('a documentation redirect to another origin is a failure and is never followed', async (t) => {
  const { origin, requests } = await startServer(t, (_origin, alias) => ({
    '/docs/': html('<a href="/docs/moved">moved</a>'),
    '/docs/moved': redirect(`${alias}/internal/metadata`),
    '/internal/metadata': html('<h1>Not documentation</h1>'),
  }));
  for (const result of [
    await crawlDocumentation(crawlConfig(`${origin}/docs/`)),
    await fetchSelectedDocumentation(
      crawlConfig(`${origin}/docs/`, ['/docs/moved']),
    ),
  ]) {
    assert.ok(
      !result.pages.some((page) => page.url.includes('/internal/')),
      result.mode,
    );
    const [failure] = result.failures;
    assert.equal(failure.status, 302, result.mode);
    assert.match(
      String(failure.error),
      /redirect to http:\/\/localhost:\d+\/internal\/metadata leaves the documentation origin/,
    );
  }
  assert.ok(
    !requests.some((request) => request.startsWith('localhost')),
    'the other origin is never contacted',
  );
});

test('non-HTML responses, missing pages, and unreachable hosts are recorded as failures', async (t) => {
  const { origin } = await startServer(t, () => ({
    '/docs/data': (response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"not":"html"}');
    },
  }));
  const result = await fetchSelectedDocumentation(
    crawlConfig(`${origin}/docs/`, ['/docs/data', '/docs/missing']),
  );
  assert.deepEqual(
    result.failures.map((failure) => [failure.status, failure.contentType]),
    [
      [200, 'application/json'],
      [404, ''],
    ],
  );
  assert.equal(result.stats.fetched, 0);

  // Nothing listens on port 9 (discard) on the loopback interface in test environments.
  const unreachable = await fetchSelectedDocumentation(
    crawlConfig('http://127.0.0.1:9/docs/', ['/docs/page']),
  );
  assert.equal(unreachable.failures[0].status, 0);
  assert.ok(String(unreachable.failures[0].error).length > 0);
});
