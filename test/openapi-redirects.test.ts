import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { extractSpecification } from '../src/openapi/acquire.js';
import { discoveryBoundary } from '../src/openapi/discovery.js';
import { createTextFetcher } from '../src/openapi/fetch.js';
import { createDefaultProviderRegistry } from '../src/sources/default-registry.js';

const capturedAt = '2026-10-26T10:00:00.000Z';
const fetcher = createTextFetcher({ timeoutMs: 3000, userAgent: 'redirect-test' });

function specification(reference: string): string {
  return JSON.stringify({
    openapi: '3.1.0',
    info: { title: 'Redirects', version: '1' },
    paths: { '/items': { get: { responses: { '200': { description: 'OK', content: { 'application/json': { schema: { $ref: reference } } } } } } } },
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
    '/cross-origin.json': (response) => { response.writeHead(302, { location: `${other()}/evil.json` }); response.end(); },
    '/moved.json': (response) => { response.writeHead(301, { location: '/v2/openapi.json' }); response.end(); },
    '/v2/openapi.json': (response) => { response.writeHead(200, { 'content-type': 'application/json' }); response.end(specification('schemas/item.json')); },
    '/v2/schemas/item.json': (response) => { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ type: 'object', properties: { id: { type: 'integer' } } })); },
    '/ref-redirect.json': (response) => { response.writeHead(200, { 'content-type': 'application/json' }); response.end(specification('schemas/hop.json')); },
    '/schemas/hop.json': (response) => { response.writeHead(302, { location: `${other()}/schemas/evil.json` }); response.end(); },
    '/evil.json': (response) => { response.writeHead(200, { 'content-type': 'application/json' }); response.end(specification('#/x')); },
    '/schemas/evil.json': (response) => { response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"type":"string"}'); },
  };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fixture.invalid');
    requests.push(`${request.headers.host?.split(':')[0]}${url.pathname}`);
    (routes[url.pathname] ?? ((res) => { res.writeHead(404); res.end(); }))(response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { origin: `http://127.0.0.1:${port}`, requests };
}

test('a root document redirect outside the specification origin is refused before it is followed', async (t) => {
  const { origin, requests } = await startServer(t);
  const result = await extractSpecification({ location: `${origin}/cross-origin.json`, locator: `${origin}/cross-origin.json` }, createDefaultProviderRegistry(), fetcher, capturedAt);
  assert.equal(result.completeness, 'unavailable');
  assert.equal(result.diagnostics[0].code, 'OPENAPI_DOCUMENT_UNAVAILABLE');
  assert.match(result.diagnostics[0].message, /redirect to http:\/\/localhost:\d+\/evil\.json was refused/);
  assert.ok(!requests.some((request) => request.endsWith('/evil.json')), 'the refused target is never requested');
});

test('a discovered specification may not redirect outside the discovery boundary', async (t) => {
  const { origin, requests } = await startServer(t);
  const pageUrl = `${origin}/docs/reference/`;
  const result = await extractSpecification({
    location: `${origin}/cross-origin.json`,
    locator: `${origin}/cross-origin.json`,
    boundary: discoveryBoundary(pageUrl, ['http://localhost.evil.test/']),
  }, createDefaultProviderRegistry(), fetcher, capturedAt);
  assert.match(result.diagnostics[0].message, /outside the page origin and openapiDiscovery\.allow/);
  assert.ok(!requests.some((request) => request.endsWith('/evil.json')));
});

test('references resolve against the location the root document was served from', async (t) => {
  const { origin } = await startServer(t);
  const result = await extractSpecification({ location: `${origin}/moved.json`, locator: `${origin}/moved.json` }, createDefaultProviderRegistry(), fetcher, capturedAt);
  assert.deepEqual(result.operationCandidates.map((candidate) => candidate.id), ['operation:get:/items']);
  assert.deepEqual(result.operationCandidates[0].contract.documentedResponseFields?.map((field) => [field.path, field.type]), [['id', 'integer']]);
  assert.ok(!result.diagnostics.some((diagnostic) => /REFERENCE/.test(diagnostic.code)), JSON.stringify(result.diagnostics));
  const redirected = result.diagnostics.find((diagnostic) => diagnostic.code === 'OPENAPI_DOCUMENT_REDIRECTED');
  assert.deepEqual(redirected?.details, { requested: `${origin}/moved.json`, served: `${origin}/v2/openapi.json` });
  assert.equal(result.source.locator, `${origin}/moved.json`, 'the source keeps its configured identity');
});

test('external reference redirects are checked hop by hop', async (t) => {
  const { origin, requests } = await startServer(t);
  const result = await extractSpecification({ location: `${origin}/ref-redirect.json`, locator: `${origin}/ref-redirect.json` }, createDefaultProviderRegistry(), fetcher, capturedAt);
  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === 'OPENAPI_EXTERNAL_REFERENCE_UNAVAILABLE' && /refused/.test(diagnostic.message)));
  assert.ok(!requests.some((request) => request.endsWith('/schemas/evil.json')), 'the refused hop is never requested');
});
