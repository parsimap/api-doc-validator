import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { documentationSourceInput } from '../src/acquisition.js';
import type { ResolvedSourceConfig } from '../src/configuration/model.js';
import { extractSpecification } from '../src/openapi/acquire.js';
import { parseDocumentText } from '../src/openapi/document.js';
import { extractDocumentationPage } from '../src/openapi/discovered-sources.js';
import { createTextFetcher } from '../src/openapi/fetch.js';
import type { TextFetcher } from '../src/openapi/references.js';
import { createDefaultProviderRegistry } from '../src/sources/default-registry.js';

const capturedAt = '2026-10-26T00:00:00.000Z';
const noNetwork: TextFetcher = async (url) => ({
  ok: false,
  status: 0,
  finalUrl: url,
  error: 'network disabled in tests',
});
const validSpecification = JSON.stringify({
  openapi: '3.1.0',
  info: { title: 'Boundary', version: '1' },
  paths: {},
});

test('local and remote specification reads enforce maxBytes without truncating documents', async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'openapi-byte-limit-'),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const local = path.join(directory, 'large.json');
  await fs.writeFile(local, validSpecification);
  const registry = createDefaultProviderRegistry();
  const localResult = await extractSpecification(
    {
      location: local,
      locator: 'large.json',
      settings: { references: { maxBytes: 10 } },
    },
    registry,
    noNetwork,
    capturedAt,
  );
  assert.equal(localResult.completeness, 'unavailable');
  assert.equal(localResult.diagnostics[0].code, 'OPENAPI_DOCUMENT_UNAVAILABLE');
  assert.match(localResult.diagnostics[0].message, /exceeds 10 bytes/);

  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    requests.push(request.url ?? '');
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(validSpecification);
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
  const remoteResult = await extractSpecification(
    {
      location: `${origin}/large.json`,
      locator: `${origin}/large.json`,
      settings: { references: { maxBytes: 10 } },
    },
    registry,
    createTextFetcher({ timeoutMs: 1000, userAgent: 'boundary-test' }),
    capturedAt,
  );
  assert.equal(remoteResult.completeness, 'unavailable');
  assert.match(remoteResult.diagnostics[0].message, /exceeds 10 bytes/);
  assert.deepEqual(requests, ['/large.json']);
});

test('a root document over the cumulative budget is unavailable with normalized limit details', async () => {
  const result = await extractSpecification(
    {
      location: 'https://docs.example.test/openapi.json',
      locator: 'https://docs.example.test/openapi.json',
      text: validSpecification,
      settings: { references: { maxTotalBytes: 10 } },
    },
    createDefaultProviderRegistry(),
    noNetwork,
    capturedAt,
  );
  assert.equal(result.completeness, 'unavailable');
  assert.deepEqual(result.diagnostics[0].details, {
    partial: false,
    limits: { maxDocuments: 0, maxTotalBytes: 1 },
    skipped: [
      {
        reference: 'https://docs.example.test/openapi.json',
        limit: 'maxTotalBytes',
        bytes: Buffer.byteLength(validSpecification),
      },
    ],
  });
});

test('remote specification fetches abort at the configured timeout', async (t) => {
  const requests: string[] = [];
  // Wide margins between timeout, wall-clock bound, and server delay keep this deterministic on
  // loaded CI runners and on hosts where loopback connections take tens of milliseconds.
  const server = http.createServer((request, response) => {
    requests.push(request.url ?? '');
    const timer = setTimeout(() => {
      if (!response.destroyed) response.end(validSpecification);
    }, 5000);
    response.on('close', () => clearTimeout(timer));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/slow.json`;
  const started = Date.now();
  const result = await createTextFetcher({
    timeoutMs: 500,
    userAgent: 'timeout-test',
  })(url, 1000);
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
  assert.match(result.error ?? '', /abort/i);
  assert.ok(
    Date.now() - started < 3000,
    'timeout aborts well before the server response',
  );
  assert.deepEqual(requests, ['/slow.json']);
});

test('discovery maxSpecifications stops before fetching excess specifications', async () => {
  const fetched: string[] = [];
  const fetcher: TextFetcher = async (url) => {
    fetched.push(url);
    return { ok: true, status: 200, finalUrl: url, text: validSpecification };
  };
  const page = {
    url: 'https://docs.example.test/reference/',
    contentType: 'text/html',
    html: `<div id="swagger-ui"></div><script>SwaggerUIBundle({ urls: [
      { url: "/specs/one.json", name: "one" },
      { url: "/specs/two.json", name: "two" },
      { url: "/specs/three.json", name: "three" }
    ] });</script>`,
  };
  const source: ResolvedSourceConfig = {
    id: 'docs',
    kind: 'documentation/html',
    location: 'https://docs.example.test/',
    configuredLocation: 'https://docs.example.test/',
    provider: 'html-documentation',
    openapiDiscovery: { maxSpecifications: 2 },
  };
  const result = await extractDocumentationPage(
    source,
    page,
    documentationSourceInput(source, page),
    createDefaultProviderRegistry(),
    fetcher,
    capturedAt,
  );
  assert.equal(result.specifications.length, 2);
  assert.deepEqual(fetched, [
    'https://docs.example.test/specs/one.json',
    'https://docs.example.test/specs/two.json',
  ]);
  assert.ok(
    result.page.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'OPENAPI_DISCOVERY_LIMIT_REACHED' &&
        /first 2 of 3/.test(diagnostic.message),
    ),
  );
});

test('a reference limit marks an otherwise complete root operation import as partial', async () => {
  const specification = JSON.stringify({
    openapi: '3.1.0',
    info: { title: 'Partial', version: '1' },
    paths: {
      '/root': {
        get: { responses: { '200': { description: 'OK' } } },
      },
      '/external': { $ref: 'paths.json' },
    },
  });
  const result = await extractSpecification(
    {
      location: 'https://docs.example.test/openapi.json',
      locator: 'https://docs.example.test/openapi.json',
      text: specification,
      settings: { references: { maxDocuments: 1 } },
    },
    createDefaultProviderRegistry(),
    noNetwork,
    capturedAt,
  );
  assert.equal(result.operationCandidates.length, 1);
  assert.equal(result.completeness, 'partial');
  assert.equal(
    result.diagnostics.filter(
      (diagnostic) => diagnostic.code === 'OPENAPI_REFERENCE_LIMIT_REACHED',
    ).length,
    1,
  );
});

test('YAML alias expansion is bounded', () => {
  const aliases = Array.from({ length: 101 }, () => '*value').join(', ');
  assert.throws(
    () =>
      parseDocumentText(
        `value: &value [1]\nexpanded: [${aliases}]\n`,
        'aliases.yaml',
      ),
    /could not be parsed.*alias count/i,
  );
});
