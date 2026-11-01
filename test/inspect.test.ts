import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { INSPECTION_REPORT_SCHEMA_PATH } from '../src/output/artifact-schemas.js';
import { validateArtifact } from '../src/output/artifact-validation.js';
import { SUGGESTED_ACTIONS, sanitizeFixtureHtml } from '../src/inspect.js';

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const secret = 'inspect-secret-55aa77';
const snapshotPath = path.resolve(
  'test',
  'fixtures',
  'inspect',
  'expected-output.txt',
);

async function fixtureServer(): Promise<{
  origin: string;
  requests: string[];
  close: () => Promise<void>;
}> {
  const pages: Record<string, string> = {
    ...JSON.parse(
      await fs.readFile(
        path.resolve('test', 'fixtures', 'inspect', 'problem-pages.json'),
        'utf8',
      ),
    ),
    '/docs/widgets': await fs.readFile(
      path.resolve(
        'test',
        'fixtures',
        'profiles',
        'docusaurus',
        'list-widgets.html',
      ),
      'utf8',
    ),
    '/docs/reference': await fs.readFile(
      path.resolve('test', 'fixtures', 'discovery', 'swagger-inline.html'),
      'utf8',
    ),
    '/specs/openapi.yaml': await fs.readFile(
      path.resolve('test', 'fixtures', 'openapi', 'catalog-3.0.yaml'),
      'utf8',
    ),
  };
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    requests.push(request.url ?? '');
    const page =
      pages[new URL(request.url ?? '/', 'http://fixture.invalid').pathname];
    response.writeHead(page ? 200 : 404, { 'content-type': 'text/html' });
    response.end(page ?? '');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

async function writeConfig(
  dir: string,
  origin: string,
  sources?: unknown[],
): Promise<string> {
  const file = path.join(dir, 'config.json');
  await fs.writeFile(
    file,
    JSON.stringify({
      apiBaseUrl: `${origin}/api/`,
      outputDir: path.join(dir, 'out'),
      auth: { headers: {}, query: { key: secret } },
      sources: sources ?? [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: `${origin}/docs/`,
          pages: [
            'no-identity',
            'unparsed',
            'ambiguous',
            'client-rendered',
            'secret-link',
            'widgets',
            'missing',
          ],
        },
      ],
    }),
  );
  return file;
}

async function filesUnder(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, {
    withFileTypes: true,
    recursive: true,
  });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

test('inspect explains common extraction failures read-only, with a stable human-readable report', async (t) => {
  const server = await fixtureServer();
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-inspect-'),
  );
  t.after(async () => {
    await server.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const config = await writeConfig(dir, server.origin);
  const { stdout } = await execFileAsync(
    process.execPath,
    [cliPath, 'inspect', '--config', config],
    { timeout: 60_000 },
  );

  // Read-only: documentation pages only, no runtime API calls, and no validation package.
  assert.ok(
    server.requests.every((url) => url.startsWith('/docs/')),
    server.requests.join(', '),
  );
  await assert.rejects(fs.access(path.join(dir, 'out')));
  // The printed report passes the same redaction boundary as the files a run writes.
  assert.equal(stdout.includes(secret), false);

  const normalized = stdout.replaceAll(server.origin, 'ORIGIN');
  // Checkouts may convert the snapshot to CRLF; compare line content only.
  assert.equal(
    normalized,
    (await fs.readFile(snapshotPath, 'utf8')).replace(/\r\n/g, '\n'),
  );
});

test('inspect writes a schema-valid diagnostic report with actionable suggestions for each failure class', async (t) => {
  const server = await fixtureServer();
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-inspect-'),
  );
  t.after(async () => {
    await server.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const reportPath = path.join(dir, 'reports', 'inspection.json');
  await execFileAsync(
    process.execPath,
    [
      cliPath,
      'inspect',
      '--config',
      await writeConfig(dir, server.origin),
      '--report',
      reportPath,
    ],
    { timeout: 60_000 },
  );
  const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
  assert.deepEqual(validateArtifact(INSPECTION_REPORT_SCHEMA_PATH, report), []);
  assert.equal(report.runtimeRequests, 0);
  assert.equal(report.fixtures, undefined);
  assert.equal(report.failures.length, 1);

  const suggested = new Set(
    report.inputs.flatMap(
      (input: { suggestedActions: Array<{ code: string }> }) =>
        input.suggestedActions.map((action) => action.code),
    ),
  );
  for (const code of [
    'NO_ENDPOINT_IDENTITY',
    'REQUEST_EXAMPLE_UNPARSED',
    'UNSUPPORTED_PARAMETER_TABLE_HEADERS',
    'RESPONSE_HIERARCHY_UNAVAILABLE',
    'RESPONSE_SCHEMA_UNAVAILABLE',
    'MULTIPLE_ENDPOINT_CANDIDATES',
    'STATIC_HTML_LIKELY_INCOMPLETE',
    'PROFILE_AVAILABLE',
  ]) {
    assert.ok(suggested.has(code), `no suggestion for ${code}`);
    assert.ok(SUGGESTED_ACTIONS[code], `no catalogued action for ${code}`);
  }
  const widgets = report.inputs.find((input: { locator: string }) =>
    input.locator.endsWith('/docs/widgets'),
  );
  assert.equal(widgets.likelyProfiles[0].profile, 'docusaurus');
  assert.equal(JSON.stringify(report).includes(secret), false);
});

test('inspect saves sanitized fixtures only when asked, and a configured profile clears its suggestions', async (t) => {
  const server = await fixtureServer();
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-inspect-'),
  );
  t.after(async () => {
    await server.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const fixtures = path.join(dir, 'fixtures');
  const reportPath = path.join(dir, 'inspection.json');
  await execFileAsync(
    process.execPath,
    [
      cliPath,
      'inspect',
      '--config',
      await writeConfig(dir, server.origin),
      '--save-fixtures',
      fixtures,
      '--report',
      reportPath,
    ],
    { timeout: 60_000 },
  );
  const files = await filesUnder(fixtures);
  assert.equal(files.filter((file) => file.endsWith('.html')).length, 6);
  for (const file of files) {
    const text = await fs.readFile(file, 'utf8');
    assert.equal(
      text.includes(secret),
      false,
      `${path.basename(file)} leaks a secret`,
    );
    assert.doesNotMatch(
      text,
      /<script\b|\sonclick=/i,
      `${path.basename(file)} keeps executable content`,
    );
  }
  const index = JSON.parse(
    await fs.readFile(path.join(fixtures, 'fixtures.json'), 'utf8'),
  );
  assert.equal(index.stability, 'unstable-debug');
  const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
  assert.equal(report.fixtures.stability, 'unstable-debug');
  assert.ok(
    report.inputs.every(
      (input: { fixture?: string }) =>
        input.fixture && index.files.includes(input.fixture),
    ),
  );

  const profiled = await writeConfig(dir, server.origin, [
    {
      id: 'docs',
      kind: 'documentation/html',
      location: `${server.origin}/docs/`,
      pages: ['widgets'],
      profile: 'docusaurus',
    },
  ]);
  const { stdout } = await execFileAsync(
    process.execPath,
    [cliPath, 'inspect', '--config', profiled],
    { timeout: 60_000 },
  );
  assert.match(stdout, /Configured profile: docusaurus/);
  assert.match(stdout, /Parameters: 3 detected \(complete\)/);
  assert.match(
    stdout,
    /Response schema: complete \(4 fields, 0 unresolved paths\)/,
  );
  assert.doesNotMatch(stdout, /PROFILE_AVAILABLE|RESPONSE_SCHEMA_UNAVAILABLE/);
});

test('fixture sanitization strips executable content before redaction', () => {
  const html = sanitizeFixtureHtml(
    '<html><body><script>alert(1)</script><a href="/x" onclick="steal()">x</a><form><input type="hidden" name="csrf" value="v"></form><iframe src="https://ads.example.test"></iframe><p data-token-id="t">ok</p></body></html>',
  );
  assert.doesNotMatch(html, /script|onclick|<form|<iframe|data-token-id/);
  assert.match(html, /<p>ok<\/p>/);
});

test('inspect-only flags are rejected for validation runs', async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [cliPath, '--report', 'x.json']),
    /only available with the inspect command/,
  );
});

test('inspect explains a Swagger UI page through its discovered specification without calling the API', async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-inspect-openapi-'),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const config = await writeConfig(dir, server.origin, [
    {
      id: 'docs',
      kind: 'documentation/html',
      location: `${server.origin}/docs/`,
      pages: ['reference'],
    },
  ]);
  const reportPath = path.join(dir, 'inspection.json');
  const { stdout } = await execFileAsync(
    process.execPath,
    [cliPath, 'inspect', '--config', config, '--report', reportPath],
    { timeout: 60_000 },
  );
  const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
  assert.deepEqual(validateArtifact(INSPECTION_REPORT_SCHEMA_PATH, report), []);
  const [page, specification] = report.inputs;
  assert.equal(page.locator, `${server.origin}/docs/reference`);
  assert.ok(
    page.diagnostics.some(
      (diagnostic: { code: string }) =>
        diagnostic.code === 'OPENAPI_SPECIFICATION_DISCOVERED',
    ),
  );
  assert.equal(specification.kind, 'openapi/document');
  assert.equal(specification.locator, `${server.origin}/specs/openapi.yaml`);
  assert.equal(specification.operations.length, 4);
  assert.ok(
    specification.operations.every(
      (operation: { endpointIdentity: string }) =>
        operation.endpointIdentity === 'specification',
    ),
  );
  assert.deepEqual(server.requests.sort(), [
    '/docs/reference',
    '/specs/openapi.yaml',
  ]);
  assert.match(stdout, /openapi\/document/);
});
