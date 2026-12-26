import * as api from '@parsi_map/api-doc-validator';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, stat, readdir } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const events = [];
const servers = [];
async function receiver(kind, handler) {
  const server = http.createServer((request, response) => {
    events.push({ kind, method: request.method, url: request.url });
    handler(request, response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}
try {
  const apiOrigin = await receiver('api', (req, res) => {
    res.writeHead(req.url === '/widgets' ? 200 : 404, {
      'content-type': 'application/json',
    });
    res.end(JSON.stringify({ ok: req.url === '/widgets' }));
  });
  const forbidden = await receiver('forbidden', (_, res) => {
    res.writeHead(500);
    res.end();
  });
  const docs = await receiver('docs', (_, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(
      `<html><main><section data-method="GET" data-path="/widgets"><h1>Widgets</h1><h2>Request</h2><pre>curl '${apiOrigin}/widgets'</pre><h2>Response schema</h2><table><tr><th>Path</th><th>Type</th></tr><tr><td>ok</td><td>boolean</td></tr></table></section><script>fetch('${forbidden}/never')</script></main></html>`,
    );
  });
  const output = path.resolve('validation-output');
  await writeFile(
    'config.json',
    JSON.stringify({
      apiBaseUrl: apiOrigin,
      outputDir: output,
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: docs,
          pages: ['/page'],
          html: { endpointSelector: 'section' },
        },
      ],
      request: { retries: 0, minIntervalMsPerHost: 0 },
      probe: { maxGeneratedPerEndpoint: 0 },
      acceptance: { classifier: 'http-status' },
    }),
  );
  const packageManifest = JSON.parse(
    await readFile(
      'node_modules/@parsi_map/api-doc-validator/package.json',
      'utf8',
    ),
  );
  const bin = path.resolve(
    'node_modules/@parsi_map/api-doc-validator',
    packageManifest.bin['api-doc-validator'],
  );
  await stat(bin);
  const result = await new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [bin, '--config', path.resolve('config.json')],
      {
        windowsHide: true,
        env: {
          SystemRoot: process.env.SystemRoot,
          PATH: process.env.PATH,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '',
      stderr = '',
      timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 30000);
    child.stdout.on('data', (s) => (stdout += s));
    child.stderr.on('data', (s) => (stderr += s));
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
  assert.equal(result.timedOut, false);
  assert.deepEqual(
    events.filter((e) => e.kind === 'docs').map((e) => e.url),
    ['/page'],
  );
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    events.filter((e) => e.kind === 'api').map((e) => e.url),
    ['/widgets'],
  );
  assert.equal(events.filter((e) => e.kind === 'forbidden').length, 0);
  const manifest = JSON.parse(
    await readFile(path.join(output, 'manifest.json'), 'utf8'),
  );
  const inventory = JSON.parse(
    await readFile(path.join(output, 'inventory.json'), 'utf8'),
  );
  assert.equal(inventory.operations.length, 1);
  for (const filename of Object.values(inventory.operations[0].artifacts))
    await stat(path.join(output, filename));
  assert.equal(api.EXTENSION_API_VERSION, '1.0.0');
  assert.equal(api.operationId('GET', '/widgets'), 'operation:get:/widgets');
  assert.equal(api.checkApiCompatibility('1.0').compatible, true);
  await stat(
    'node_modules/@parsi_map/api-doc-validator/examples/plugins/acme/plugin.mjs',
  );
  const packaged = await readdir('node_modules/@parsi_map/api-doc-validator');
  assert.deepEqual(
    packaged.filter((name) =>
      ['src', 'test', 'e2e', 'e2e-independent', '.github'].includes(name),
    ),
    [],
  );
  await writeFile(
    'consumer-evidence.json',
    JSON.stringify(
      {
        cwd: process.cwd(),
        runtime: process.version,
        events,
        manifestVersion: manifest.schemaVersion,
        publicExports: Object.keys(api),
        result,
      },
      null,
      2,
    ),
  );
  console.log(
    'IA-076 packed consumer passed with local documentation, API traffic, public imports and artifact links',
  );
} finally {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
