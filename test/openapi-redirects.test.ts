import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { extractSpecification } from '../src/openapi/acquire.js';
import {
  discoverSpecifications,
  discoveryBoundary,
} from '../src/openapi/discovery.js';
import { createTextFetcher } from '../src/openapi/fetch.js';
import { createDefaultProviderRegistry } from '../src/sources/default-registry.js';

const capturedAt = '2026-10-26T10:00:00.000Z';
const fetcher = createTextFetcher({
  timeoutMs: 3000,
  userAgent: 'redirect-test',
});

function specification(reference: string): string {
  return JSON.stringify({
    openapi: '3.1.0',
    info: { title: 'Redirects', version: '1' },
    paths: {
      '/items': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: { 'application/json': { schema: { $ref: reference } } },
            },
          },
        },
      },
    },
  });
}

/**
 * One server reachable as two origins: `127.0.0.1` is the trusted origin, `localhost` stands in for
 * another host. Every request path is recorded, so a refused redirect can be shown never to be sent.
 */
async function startServer(t: { after: (fn: () => Promise<void>) => void }) {
  const requests: string[] = [];
  let port = 0;
  const other = () => `http://localhost:${port}`;
  const routes: Record<string, (response: http.ServerResponse) => void> = {
    '/cross-origin.json': (response) => {
      response.writeHead(302, { location: `${other()}/evil.json` });
      response.end();
    },
    '/moved.json': (response) => {
      response.writeHead(301, { location: '/v2/openapi.json' });
      response.end();
    },
    '/v2/openapi.json': (response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(specification('schemas/item.json'));
    },
    '/v2/schemas/item.json': (response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          type: 'object',
          properties: { id: { type: 'integer' } },
        }),
      );
    },
    '/ref-redirect.json': (response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(specification('schemas/hop.json'));
    },
    '/schemas/hop.json': (response) => {
      response.writeHead(302, { location: `${other()}/schemas/evil.json` });
      response.end();
    },
    '/evil.json': (response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(specification('#/x'));
    },
    '/ext-root.json': (response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(specification('schemas/item.json'));
    },
    '/schemas/item.json': (response) => {
      response.writeHead(302, { location: '/v2/item.json' });
      response.end();
    },
    '/v2/item.json': (response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          type: 'object',
          properties: { id: { $ref: 'common.json' } },
        }),
      );
    },
    '/v2/common.json': (response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ type: 'integer' }));
    },
    '/docs/reference/swagger-initializer.js': (response) => {
      response.writeHead(302, {
        location: '/assets/v2/swagger-initializer.js',
      });
      response.end();
    },
    '/assets/v2/swagger-initializer.js': (response) => {
      response.writeHead(200, { 'content-type': 'application/javascript' });
      response.end('SwaggerUIBundle({ url: "./openapi.json" });');
    },
    '/config': (response) => {
      response.writeHead(302, { location: '/cfg/v2/swagger-config' });
      response.end();
    },
    '/cfg/v2/swagger-config': (response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          url: 'openapi.json',
          urls: [{ url: '../shared/openapi.json', name: 'shared' }],
        }),
      );
    },
    '/schemas/evil.json': (response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"type":"string"}');
    },
  };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fixture.invalid');
    requests.push(`${request.headers.host?.split(':')[0]}${url.pathname}`);
    (
      routes[url.pathname] ??
      ((res) => {
        res.writeHead(404);
        res.end();
      })
    )(response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { origin: `http://127.0.0.1:${port}`, requests };
}

test('a root document redirect outside the specification origin is refused before it is followed', async (t) => {
  const { origin, requests } = await startServer(t);
  const result = await extractSpecification(
    {
      location: `${origin}/cross-origin.json`,
      locator: `${origin}/cross-origin.json`,
    },
    createDefaultProviderRegistry(),
    fetcher,
    capturedAt,
  );
  assert.equal(result.completeness, 'unavailable');
  assert.equal(result.diagnostics[0].code, 'OPENAPI_DOCUMENT_UNAVAILABLE');
  assert.match(
    result.diagnostics[0].message,
    /redirect to http:\/\/localhost:\d+\/evil\.json was refused/,
  );
  assert.ok(
    !requests.some((request) => request.endsWith('/evil.json')),
    'the refused target is never requested',
  );
});

test('a discovered specification may not redirect outside the discovery boundary', async (t) => {
  const { origin, requests } = await startServer(t);
  const pageUrl = `${origin}/docs/reference/`;
  const result = await extractSpecification(
    {
      location: `${origin}/cross-origin.json`,
      locator: `${origin}/cross-origin.json`,
      boundary: discoveryBoundary(pageUrl, ['http://localhost.evil.test/']),
    },
    createDefaultProviderRegistry(),
    fetcher,
    capturedAt,
  );
  assert.match(
    result.diagnostics[0].message,
    /outside the page origin and openapiDiscovery\.allow/,
  );
  assert.ok(!requests.some((request) => request.endsWith('/evil.json')));
});

test('references resolve against the location the root document was served from', async (t) => {
  const { origin } = await startServer(t);
  const result = await extractSpecification(
    { location: `${origin}/moved.json`, locator: `${origin}/moved.json` },
    createDefaultProviderRegistry(),
    fetcher,
    capturedAt,
  );
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/items'],
  );
  assert.deepEqual(
    result.operationCandidates[0].contract.documentedResponseFields?.map(
      (field) => [field.path, field.type],
    ),
    [['id', 'integer']],
  );
  assert.ok(
    !result.diagnostics.some((diagnostic) => /REFERENCE/.test(diagnostic.code)),
    JSON.stringify(result.diagnostics),
  );
  const redirected = result.diagnostics.find(
    (diagnostic) => diagnostic.code === 'OPENAPI_DOCUMENT_REDIRECTED',
  );
  assert.deepEqual(redirected?.details, {
    requested: `${origin}/moved.json`,
    served: `${origin}/v2/openapi.json`,
  });
  assert.equal(
    result.source.locator,
    `${origin}/moved.json`,
    'the source keeps its configured identity',
  );
});

test('external reference redirects are checked hop by hop', async (t) => {
  const { origin, requests } = await startServer(t);
  const result = await extractSpecification(
    {
      location: `${origin}/ref-redirect.json`,
      locator: `${origin}/ref-redirect.json`,
    },
    createDefaultProviderRegistry(),
    fetcher,
    capturedAt,
  );
  assert.ok(
    result.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'OPENAPI_EXTERNAL_REFERENCE_UNAVAILABLE' &&
        /refused/.test(diagnostic.message),
    ),
  );
  assert.ok(
    !requests.some((request) => request.endsWith('/schemas/evil.json')),
    'the refused hop is never requested',
  );
});

test('a redirected reference document resolves its own relative references against where it was served', async (t) => {
  const { origin, requests } = await startServer(t);
  const result = await extractSpecification(
    { location: `${origin}/ext-root.json`, locator: `${origin}/ext-root.json` },
    createDefaultProviderRegistry(),
    fetcher,
    capturedAt,
  );
  const problems = result.diagnostics.filter(
    (diagnostic) =>
      diagnostic.severity !== 'info' && /REFERENCE/.test(diagnostic.code),
  );
  assert.deepEqual(problems, []);
  assert.deepEqual(
    result.operationCandidates[0].contract.documentedResponseFields?.map(
      (field) => [field.path, field.type],
    ),
    [['id', 'integer']],
  );
  assert.ok(
    result.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'OPENAPI_EXTERNAL_REFERENCE_REDIRECTED' &&
        diagnostic.details?.served === `${origin}/v2/item.json`,
    ),
  );
  assert.ok(requests.includes('127.0.0.1/v2/common.json'));
  assert.ok(
    !requests.includes('127.0.0.1/schemas/common.json'),
    'nested references are not resolved against the pre-redirect location',
  );
});

test('redirected bootstrap scripts and configuration documents resolve relative values where they were served', async (t) => {
  const { origin } = await startServer(t);
  const script = await discoverSpecifications(
    {
      url: `${origin}/docs/reference/`,
      html: '<div id="swagger-ui"></div><script src="swagger-ui-bundle.js"></script><script src="swagger-initializer.js"></script>',
    },
    { fetcher },
  );
  assert.deepEqual(
    script.candidates.map((candidate) => [candidate.url, candidate.foundIn]),
    [
      [
        `${origin}/assets/v2/openapi.json`,
        `${origin}/assets/v2/swagger-initializer.js`,
      ],
    ],
  );

  const config = await discoverSpecifications(
    {
      url: `${origin}/docs/reference/`,
      html: '<div id="swagger-ui"></div><script>SwaggerUIBundle({ configUrl: "/config" });</script>',
    },
    { fetcher },
  );
  assert.deepEqual(
    config.candidates.map((candidate) => candidate.url),
    [`${origin}/cfg/v2/openapi.json`, `${origin}/cfg/shared/openapi.json`],
  );
});
