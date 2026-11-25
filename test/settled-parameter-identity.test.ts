import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));

// #187: settling a shared page parameter's location onto a row another source already states
// yields one parameter, in the resolved contract and in the generated OpenAPI.
test('a settled parameter location converges on one (location, name) row', async (t) => {
  let origin = '';
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fixture.invalid');
    if (url.pathname === '/docs/') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<html><body><main><h1>Items</h1>
        <pre>GET ${origin}/items?id=1</pre>
        <pre>curl -X POST ${origin}/items -H 'Content-Type: application/json' -d '{}'</pre>
        <h2>Parameters</h2>
        <table><tr><th>Name</th><th>Type</th><th>Required</th><th>Description</th></tr>
          <tr><td>id</td><td>string</td><td>yes</td><td>Item id</td></tr></table>
        <h2>Response</h2>
        <table><tr><th>Field</th><th>Type</th></tr><tr><td>ok</td><td>boolean</td></tr></table>
        </main></body></html>`);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'settled-identity-'));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const specification = path.join(dir, 'openapi.json');
  await fs.writeFile(
    specification,
    JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Items', version: '1' },
      servers: [{ url: origin }],
      paths: {
        '/items': {
          post: {
            parameters: [
              {
                name: 'id',
                in: 'query',
                required: true,
                schema: { type: 'string' },
                example: 'fixture',
              },
            ],
            responses: { '200': { description: 'ok' } },
          },
        },
      },
    }),
  );
  const outputDir = path.join(dir, 'out');
  const config = path.join(dir, 'config.json');
  await fs.writeFile(
    config,
    JSON.stringify({
      apiBaseUrl: `${origin}/`,
      outputDir,
      dryRun: true,
      maxPages: 2,
      sources: [
        { id: 'docs', kind: 'documentation/html', location: `${origin}/docs/` },
        { id: 'spec', kind: 'openapi/document', location: specification },
      ],
    }),
  );
  await promisify(execFile)(
    process.execPath,
    [cliPath, '--config', config, '--openapi-output'],
    { timeout: 60_000 },
  );
  const resolved = JSON.parse(
    await fs.readFile(
      path.join(outputDir, 'endpoints', 'post-items', 'resolved-contract.json'),
      'utf8',
    ),
  );
  const identities = (
    resolved.contract.parameters as Array<Record<string, string>>
  ).map((parameter) => `${parameter.location}:${parameter.name}`);
  assert.deepEqual(identities, ['query:id']);
  const generated = parseYaml(
    await fs.readFile(
      path.join(outputDir, 'openapi', 'generated.yaml'),
      'utf8',
    ),
  );
  const parameters = generated.paths['/items'].post.parameters as Array<
    Record<string, string>
  >;
  assert.deepEqual(
    parameters.map((parameter) => `${parameter.in}:${parameter.name}`),
    ['query:id'],
  );
});
