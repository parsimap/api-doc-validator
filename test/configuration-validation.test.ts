import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { executionSafety } from '../src/execution-safety.js';
import { ConfigurationError } from '../src/configuration/model.js';
import { validateConfigurationShape } from '../src/configuration/schema.js';
import { MANUAL_CONTRACT_SCHEMA_PATH } from '../src/output/artifact-schemas.js';
import { validateArtifact } from '../src/output/artifact-validation.js';

async function writeConfig(
  t: { after: (fn: () => Promise<void>) => void },
  value: unknown,
): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'doc-validator-config-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'validator.config.json');
  await fs.writeFile(
    file,
    typeof value === 'string' ? value : JSON.stringify(value),
  );
  return file;
}

test('the published example configuration is valid', async () => {
  const example = JSON.parse(
    await fs.readFile('validator.config.example.json', 'utf8'),
  );
  assert.deepEqual(validateConfigurationShape(example), []);
});

test('unknown fields fail with a closest-name suggestion', () => {
  const issues = validateConfigurationShape({
    docsRoot: 'https://docs.example.test/',
    dryrun: true,
    request: { timeoutMS: 10 },
  });
  assert.deepEqual(issues.map((issue) => issue.path).sort(), [
    'dryrun',
    'request.timeoutMS',
  ]);
  assert.match(
    issues.find((issue) => issue.path === 'dryrun')?.suggestion ?? '',
    /dryRun/,
  );
  assert.match(
    issues.find((issue) => issue.path === 'request.timeoutMS')?.suggestion ??
      '',
    /timeoutMs/,
  );
});

test('renamed fields fail with migration guidance instead of being ignored', () => {
  const issues = validateConfigurationShape({
    docsRoot: 'https://docs.example.test/',
    postman: './collection.json',
    overrides: {},
  });
  const postman = issues.find((issue) => issue.path === 'postman');
  assert.match(postman?.message ?? '', /renamed to "postmanCollection"/);
  assert.equal(postman?.suggestion, 'Rename "postman" to "postmanCollection"');
  assert.match(
    issues.find((issue) => issue.path === 'overrides')?.message ?? '',
    /manualOverrides/,
  );
});

test('a plugin timeout above the setTimeout limit is rejected instead of firing at once', () => {
  const paths = (timeoutMs: number) =>
    validateConfigurationShape({
      plugins: [{ module: './plugin.mjs', timeoutMs }],
    }).map((issue) => issue.path);
  assert.deepEqual(paths(2_147_483_647), []);
  assert.deepEqual(paths(2_147_483_648), ['plugins.0.timeoutMs']);
});

test('type errors identify the offending configuration path', () => {
  const issues = validateConfigurationShape({
    maxPages: 0,
    probe: { testEnums: 'yes' },
    auth: { query: { key: 5 } },
    plugins: [{ module: './plugin.mjs', timeoutMs: 0 }],
  });
  assert.deepEqual(issues.map((issue) => issue.path).sort(), [
    'auth.query.key',
    'maxPages',
    'plugins.0.timeoutMs',
    'probe.testEnums',
  ]);
});

test('security-scheme credential mappings are schema-validated', () => {
  assert.deepEqual(
    validateConfigurationShape({
      probe: { unauthenticatedNegatives: true },
      auth: {
        securitySchemes: {
          configuredAuth: 'configured',
          bearerAuth: { type: 'bearer', token: '${TOKEN}' },
          oauth: { plugin: 'acme-oauth' },
        },
      },
    }),
    [],
  );
  const invalidPaths = validateConfigurationShape({
    auth: {
      securitySchemes: {
        unknown: 'magic',
        missingProvider: { plugin: '' },
      },
    },
  }).map((issue) => issue.path);
  assert.ok(invalidPaths.includes('auth.securitySchemes.unknown'));
  assert.ok(
    invalidPaths.includes('auth.securitySchemes.missingProvider.plugin'),
  );
});

test('loadConfig rejects invalid files before any acquisition with every issue listed', async (t) => {
  const file = await writeConfig(t, {
    docsRoot: 'https://docs.example.test/',
    dryRun: true,
    postman: 'x.json',
    maxPage: 3,
  });
  await assert.rejects(
    loadConfig(file, { envFile: os.devNull }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.deepEqual(error.issues.map((issue) => issue.path).sort(), [
        'maxPage',
        'postman',
      ]);
      assert.match(error.message, /Did you mean "maxPages"\?/);
      return true;
    },
  );
});

test('loadConfig requires an explicitly named environment file to exist', async (t) => {
  const file = await writeConfig(t, { docsRoot: 'https://docs.example.test/' });
  const missing = path.join(path.dirname(file), 'missing.env');
  await assert.rejects(
    loadConfig(file, { envFile: missing }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.deepEqual(
        error.issues.map((issue) => [issue.path, issue.message]),
        [['--env', `environment file not found: ${missing}`]],
      );
      return true;
    },
  );
});

test('loadConfig reports unreadable JSON and invalid command-line values clearly', async (t) => {
  const broken = await writeConfig(t, '{ "docsRoot": ');
  await assert.rejects(
    loadConfig(broken, { envFile: os.devNull }),
    /could not be read as JSON/,
  );
  await assert.rejects(
    loadConfig(undefined, {
      envFile: os.devNull,
      docsRoot: 'docs.example.test',
      dryRun: true,
      maxPages: Number('x'),
    }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.deepEqual(error.issues.map((issue) => issue.path).sort(), [
        '--docs',
        '--max-pages',
      ]);
      return true;
    },
  );
});

test('existing simple configuration files keep loading unchanged', async (t) => {
  const file = await writeConfig(t, {
    docsRoot: 'https://docs.example.test/',
    dryRun: true,
    pages: ['/a'],
    manualOverrides: { 'GET /a': { parameters: [] } },
  });
  const config = await loadConfig(file, { envFile: os.devNull });
  assert.equal(config.docsRoot, 'https://docs.example.test/');
  assert.deepEqual(config.pages, ['https://docs.example.test/a']);
});

test('the published multi-source example configuration and contract file are valid', async () => {
  const example = JSON.parse(
    await fs.readFile('validator.config.sources.example.json', 'utf8'),
  );
  assert.deepEqual(validateConfigurationShape(example), []);
  const contract = JSON.parse(
    await fs.readFile(
      path.join('examples', 'manual-contract.example.json'),
      'utf8',
    ),
  );
  assert.deepEqual(validateArtifact(MANUAL_CONTRACT_SCHEMA_PATH, contract), []);
});

test('an unset ${VAR} credential blocks execution while an explicitly empty one sends nothing', async (t) => {
  const name = 'DOC_VALIDATOR_TEST_UNSET_CREDENTIAL';
  const emptyName = 'DOC_VALIDATOR_TEST_EMPTY_CREDENTIAL';
  delete process.env[name];
  process.env[emptyName] = '';
  t.after(() => {
    delete process.env[emptyName];
  });
  const request = {
    method: 'GET',
    url: 'https://api.example.test/widgets',
    headers: {},
  };

  for (const auth of [
    { type: 'bearer', token: `\${${name}}` },
    { type: 'api-key', in: 'query', name: 'key', value: `\${${name}}` },
    { headers: { 'X-Api-Key': `prefix-\${${name}}` }, query: {} },
  ]) {
    const unset = await loadConfig(
      await writeConfig(t, {
        docsRoot: 'https://docs.example.test/',
        apiBaseUrl: 'https://api.example.test/',
        auth,
      }),
      { envFile: os.devNull },
    );
    assert.equal(unset.unresolvedCredentials?.length, 1, JSON.stringify(auth));
    assert.match(
      unset.unresolvedCredentials?.[0] ?? '',
      new RegExp(
        String.raw`^auth\.\S+ references unset environment variable ${name}$`,
      ),
    );
    const safety = executionSafety(request, unset);
    assert.equal(safety.executable, false);
    assert.equal(safety.code, 'unresolved-placeholder');
  }

  const empty = await loadConfig(
    await writeConfig(t, {
      docsRoot: 'https://docs.example.test/',
      apiBaseUrl: 'https://api.example.test/',
      auth: { type: 'bearer', token: `\${${emptyName}}` },
    }),
    { envFile: os.devNull },
  );
  assert.equal(empty.unresolvedCredentials, undefined);
  assert.deepEqual(empty.auth.headers, {});
  assert.equal(executionSafety(request, empty).executable, true);

  // Unset variables outside authentication are not credentials.
  const other = await loadConfig(
    await writeConfig(t, {
      docsRoot: 'https://docs.example.test/',
      apiBaseUrl: 'https://api.example.test/',
      request: { userAgent: `agent-\${${name}}` },
    }),
    { envFile: os.devNull },
  );
  assert.equal(other.unresolvedCredentials, undefined);
});

test('html.structuredFields accepts only built-in reader names (#180)', () => {
  assert.deepEqual(
    validateConfigurationShape({
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: 'https://docs.example.test/',
          html: { structuredFields: [] },
        },
      ],
    }),
    [],
  );
  const issues = validateConfigurationShape({
    sources: [
      {
        id: 'docs',
        kind: 'documentation/html',
        location: 'https://docs.example.test/',
        html: { structuredFields: ['redoc-html'] },
      },
    ],
  });
  assert.equal(issues.length, 1);
  assert.match(issues[0].path, /structuredFields/);
  assert.match(issues[0].message, /gitbook-openapi/);
});

test('sources may declare coverage as absolute path globs (#188)', () => {
  const source = (coverage: unknown) => ({
    sources: [
      {
        id: 'spec',
        kind: 'openapi/document',
        location: 'openapi.json',
        coverage,
      },
    ],
  });
  assert.deepEqual(
    validateConfigurationShape(source({ paths: ['/orders/*'] })),
    [],
  );
  for (const invalid of [{ paths: [] }, { paths: ['orders'] }, {}])
    assert.ok(
      validateConfigurationShape(source(invalid)).length > 0,
      JSON.stringify(invalid),
    );
});
