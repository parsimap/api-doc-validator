import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../src/config.js';
import { ConfigurationError } from '../src/configuration/model.js';
import { loadPlugins, pluginModuleIssue } from '../src/plugins/load.js';
import { createExtensionRegistry } from '../src/plugins/registry.js';
import { collectSecrets } from '../src/redact.js';
import { EXTENSION_API_VERSION } from '../src/index.js';

const apiVersion = EXTENSION_API_VERSION.split('.').slice(0, 2).join('.');

/** Writes a plugin module that needs no imports, as an external package would after bundling. */
async function pluginModule(
  dir: string,
  name: string,
  body: string,
): Promise<string> {
  const file = path.join(dir, `${name}.mjs`);
  await fs.writeFile(file, body);
  return file;
}

function manifest(
  fields: Record<string, unknown>,
  setup = 'setup: () => ({ acceptanceClassifiers: [classifier] })',
): string {
  return `const classifier = { name: 'always-unknown', version: '1.0.0', classify: () => ({ result: 'unknown', classification: 'test', reason: 'test' }) };
export default { name: 'test-plugin', version: '1.0.0', apiVersion: '${apiVersion}', provides: ['acceptance-classifier'], ...${JSON.stringify(fields)}, ${setup} };`;
}

async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'plugin-loading-'));
}

async function configFile(
  dir: string,
  config: Record<string, unknown>,
): Promise<string> {
  const file = path.join(dir, 'validator.config.json');
  await fs.writeFile(
    file,
    JSON.stringify({
      docsRoot: 'https://docs.example.test/',
      outputDir: path.join(dir, 'out'),
      ...config,
    }),
  );
  return file;
}

async function configurationIssues(file: string): Promise<string> {
  try {
    await loadConfig(file, {
      dryRun: true,
      envFile: path.join(path.dirname(file), 'missing.env'),
    });
  } catch (error) {
    assert.ok(error instanceof ConfigurationError, String(error));
    return error.message;
  }
  assert.fail('expected a configuration error');
}

test('only explicit local files are accepted as plugin modules', () => {
  for (const specifier of [
    'https://cdn.example.test/plugin.js',
    'data:text/javascript,export default {}',
    'file:///tmp/plugin.js',
    'acme-validator-plugin',
    '@acme/plugin',
  ]) {
    assert.ok(pluginModuleIssue(specifier), specifier);
  }
  for (const specifier of [
    './plugin.mjs',
    '../plugins/acme/index.js',
    path.resolve('plugin.mjs'),
  ]) {
    assert.equal(pluginModuleIssue(specifier), undefined, specifier);
  }
});

test('a compatible plugin receives validated, frozen options and only its declared secrets', async () => {
  const dir = await tempDir();
  const module = await pluginModule(
    dir,
    'capturing',
    `export let received;
export default {
  name: 'capturing-plugin', version: '2.1.0', apiVersion: '${apiVersion}', provides: ['documentation-adapter', 'evidence-provider'],
  requires: { secrets: ['ACME_TOKEN'] },
  configSchema: { type: 'object', properties: { region: { type: 'string' } }, required: ['region'], additionalProperties: false },
  setup(context) {
    received = context;
    return {
      documentationAdapters: [{ name: 'acme-docs', version: '1.0.0', canHandle: () => false, extract: async () => { throw new Error('unused'); } }],
      evidenceProviders: [{ name: 'acme-catalog', version: '1.0.0', sourceKinds: ['acme/catalog'], canHandle: () => false, extract: async () => { throw new Error('unused'); } }],
    };
  },
};`,
  );
  const { plugins, issues } = await loadPlugins([
    {
      module,
      options: { region: 'eu' },
      secrets: { ACME_TOKEN: 'token-value-123' },
      timeoutMs: 25,
    },
  ]);
  assert.deepEqual(issues, []);
  assert.equal(plugins.length, 1);
  assert.deepEqual(plugins[0].requires, {
    network: false,
    secrets: ['ACME_TOKEN'],
  });
  assert.deepEqual(plugins[0].secretValues, ['token-value-123']);
  assert.equal(plugins[0].timeoutMs, 25);
  const { received } = await import(pathToFileURL(module).href);
  assert.equal(received.apiVersion, EXTENSION_API_VERSION);
  assert.deepEqual(received.options, { region: 'eu' });
  assert.ok(Object.isFrozen(received.options));
  assert.deepEqual({ ...received.secrets }, { ACME_TOKEN: 'token-value-123' });

  const { registry } = createExtensionRegistry(plugins);
  assert.equal(registry.sourceKindProviders()['acme/catalog'], 'acme-catalog');
  assert.ok(registry.documentationAdapterNames().includes('acme-docs'));
  assert.deepEqual(registry.providerPlugin('acme-catalog'), {
    name: 'capturing-plugin',
    version: '2.1.0',
    apiVersion,
  });
});

test('plugin extraction timeout defaults to thirty seconds', async () => {
  const dir = await tempDir();
  const module = await pluginModule(dir, 'default-timeout', manifest({}));
  const { plugins, issues } = await loadPlugins([{ module }]);
  assert.deepEqual(issues, []);
  assert.equal(plugins[0].timeoutMs, 30_000);
});

test('plugin source kinds and adapters resolve in configuration only when the plugin is configured', async () => {
  const dir = await tempDir();
  const module = await pluginModule(
    dir,
    'catalog',
    `export default {
  name: 'catalog-plugin', version: '1.0.0', apiVersion: '${apiVersion}', provides: ['documentation-adapter', 'evidence-provider'],
  setup: () => ({
    documentationAdapters: [{ name: 'acme-docs', version: '1.0.0', canHandle: () => false, extract: async () => { throw new Error('unused'); } }],
    evidenceProviders: [{ name: 'acme-catalog', version: '1.0.0', sourceKinds: ['acme/catalog'], canHandle: () => false, extract: async () => { throw new Error('unused'); } }],
  }),
};`,
  );
  const catalog = path.join(dir, 'catalog.txt');
  await fs.writeFile(catalog, 'GET /items');
  const sources = [
    {
      id: 'docs',
      kind: 'documentation/html',
      location: 'https://docs.example.test/',
      adapter: 'acme-docs',
    },
    { id: 'catalog', kind: 'acme/catalog', location: catalog },
    {
      id: 'remote-catalog',
      kind: 'acme/catalog',
      location: 'https://catalog.example.test/catalog.txt',
    },
  ];
  const withoutPlugin = await configurationIssues(
    await configFile(dir, { docsRoot: null, sources }),
  );
  assert.match(
    withoutPlugin,
    /sources\.0\.adapter: Unknown documentation adapter "acme-docs"/,
  );
  assert.match(
    withoutPlugin,
    /sources\.1\.kind: No provider is registered for source kind "acme\/catalog"[\s\S]*configured in "plugins"/,
  );

  const config = await loadConfig(
    await configFile(dir, { docsRoot: null, sources, plugins: [{ module }] }),
    { dryRun: true },
  );
  assert.deepEqual(
    config.sources.map((source) => [source.id, source.provider]),
    [
      ['docs', 'html-documentation'],
      ['catalog', 'acme-catalog'],
      ['remote-catalog', 'acme-catalog'],
    ],
  );
  assert.equal(config.sources[1].location, catalog);
  assert.equal(
    config.sources[2].location,
    'https://catalog.example.test/catalog.txt',
  );
  assert.equal(config.extensions?.plugins[0].name, 'catalog-plugin');
});

test('incompatible, invalid, and unloadable plugins are rejected with clear messages before acquisition', async () => {
  const dir = await tempDir();
  const [major] = EXTENSION_API_VERSION.split('.').map(Number);
  const incompatible = await pluginModule(
    dir,
    'incompatible',
    manifest({ apiVersion: `${major + 1}.0` }),
  );
  const newerMinor = await pluginModule(
    dir,
    'newer-minor',
    manifest({ name: 'newer-minor', apiVersion: `${major}.99` }),
  );
  const noExport = await pluginModule(
    dir,
    'no-export',
    'export const nothing = 1;',
  );
  const broken = await pluginModule(
    dir,
    'broken',
    'throw new Error("boom at import");',
  );
  const message = await configurationIssues(
    await configFile(dir, {
      plugins: [
        { module: incompatible },
        { module: newerMinor },
        { module: noExport },
        { module: broken },
        { module: path.join(dir, 'missing.mjs') },
        { module: 'https://plugins.example.test/acme.js' },
      ],
    }),
  );
  assert.match(
    message,
    new RegExp(
      `plugins\\.0\\.module: Plugin "test-plugin" 1\\.0\\.0 is incompatible: requires extension API ${major + 1}\\.0, but this validator provides ${EXTENSION_API_VERSION.replace(/\./g, '\\.')}\\. \\(Upgrade the validator\\)`,
    ),
  );
  assert.match(
    message,
    /plugins\.1\.module: Plugin "newer-minor" 1\.0\.0 is incompatible: requires extension API \d+\.99, which is newer/,
  );
  assert.match(
    message,
    /plugins\.2\.module: Module .* does not export a valid plugin[\s\S]*definePlugin/,
  );
  assert.match(
    message,
    /plugins\.3\.module: Plugin module .* could not be loaded: boom at import/,
  );
  assert.match(message, /plugins\.4\.module: Plugin module does not exist/);
  assert.match(
    message,
    /plugins\.5\.module: Plugins are loaded only from local files/,
  );
});

test('plugin module checks report permission errors distinctly', async (t) => {
  const dir = await tempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const blocked = path.join(dir, 'blocked.mjs');
  const stat = fs.stat.bind(fs);
  t.mock.method(fs, 'stat', async (file: Parameters<typeof fs.stat>[0]) => {
    if (String(file) === blocked) {
      throw Object.assign(new Error('operation not permitted'), {
        code: 'EPERM',
      });
    }
    return stat(file);
  });

  const message = await configurationIssues(
    await configFile(dir, { plugins: [{ module: blocked }] }),
  );
  assert.match(message, /Plugin module could not be read \(EPERM\)/);
  assert.doesNotMatch(message, /does not exist or is not a file/);
});

test('options, network access, and secrets must be granted explicitly', async () => {
  const dir = await tempDir();
  const schema = {
    type: 'object',
    properties: { region: { enum: ['eu', 'us'] } },
    required: ['region'],
    additionalProperties: false,
  };
  const optioned = await pluginModule(
    dir,
    'optioned',
    manifest({ name: 'optioned', configSchema: schema }),
  );
  const plain = await pluginModule(dir, 'plain', manifest({ name: 'plain' }));
  const networked = await pluginModule(
    dir,
    'networked',
    manifest({
      name: 'networked',
      requires: { network: true, secrets: ['ACME_TOKEN'] },
    }),
  );
  const message = await configurationIssues(
    await configFile(dir, {
      plugins: [
        { module: optioned, options: { region: 'mars' } },
        { module: plain, options: { anything: true } },
        { module: networked, secrets: { OTHER: 'x' } },
      ],
    }),
  );
  assert.match(
    message,
    /plugins\.0\.options: Plugin "optioned" options are invalid: \/region must be equal to one of the allowed values/,
  );
  assert.match(
    message,
    /plugins\.1\.options: Plugin "plain" does not accept options/,
  );
  assert.match(
    message,
    /plugins\.2\.allowNetwork: Plugin "networked" performs its own network requests[\s\S]*"allowNetwork": true/,
  );
  assert.match(
    message,
    /plugins\.2\.secrets\.ACME_TOKEN: Plugin "networked" requires secret "ACME_TOKEN", which is not set/,
  );
  assert.match(
    message,
    /plugins\.2\.secrets\.OTHER: Plugin "networked" does not declare secret "OTHER"/,
  );
});

test('contributions must match declared capabilities and must not shadow other extensions', async () => {
  const dir = await tempDir();
  const undeclared = await pluginModule(
    dir,
    'undeclared',
    manifest(
      { name: 'undeclared' },
      `setup: () => ({ acceptanceClassifiers: [classifier], probeProviders: [{ name: 'p', version: '1.0.0', generate: () => [] }] })`,
    ),
  );
  const empty = await pluginModule(
    dir,
    'empty',
    manifest({
      name: 'empty',
      provides: ['acceptance-classifier', 'request-builder'],
    }),
  );
  const shadowing = await pluginModule(
    dir,
    'shadowing',
    manifest(
      { name: 'shadowing' },
      `setup: () => ({ acceptanceClassifiers: [{ ...classifier, name: 'http-status' }] })`,
    ),
  );
  const contested = await pluginModule(
    dir,
    'contested',
    manifest(
      { name: 'contested', provides: ['evidence-provider'] },
      `setup: () => ({ evidenceProviders: [{ name: 'my-openapi', version: '1.0.0', sourceKinds: ['openapi/document'], canHandle: () => false, extract: async () => ({}) }] })`,
    ),
  );
  const failing = await pluginModule(
    dir,
    'failing',
    manifest(
      { name: 'failing' },
      `setup: () => { throw new Error('setup exploded'); }`,
    ),
  );
  const malformed = await pluginModule(
    dir,
    'malformed',
    manifest(
      { name: 'malformed' },
      `setup: () => ({ acceptanceClassifiers: [{ name: 'Bad Name', version: 'x' }], extra: [] })`,
    ),
  );
  const message = await configurationIssues(
    await configFile(dir, {
      plugins: [
        { module: undeclared },
        { module: empty },
        { module: shadowing },
        { module: contested },
        { module: failing },
        { module: malformed },
        { module: empty },
      ],
    }),
  );
  assert.match(
    message,
    /Plugin "undeclared" contributes probeProviders but does not declare the "probe-provider" capability/,
  );
  assert.match(
    message,
    /Plugin "empty" declares the "request-builder" capability but contributes no requestBuilders/,
  );
  assert.match(
    message,
    /plugins\.2: Plugin "shadowing" acceptance-classifier "http-status" collides with a built-in/,
  );
  assert.match(
    message,
    /plugins\.3: Plugin "contested" provider "my-openapi" claims source kind "openapi\/document", which "openapi-document" already provides/,
  );
  assert.match(message, /Plugin "failing" setup failed: setup exploded/);
  assert.match(
    message,
    /Plugin "malformed" returned unknown contribution fields: extra/,
  );
  assert.match(
    message,
    /Plugin "malformed" contributes an invalid acceptance-classifier: name must be a lowercase identifier/,
  );
  assert.match(
    message,
    /plugins\.6\.module: Plugin "empty" is configured more than once/,
  );
});

test('two plugins cannot register the same extension name', async () => {
  const dir = await tempDir();
  const first = await pluginModule(dir, 'first', manifest({ name: 'first' }));
  const second = await pluginModule(
    dir,
    'second',
    manifest({ name: 'second' }),
  );
  const message = await configurationIssues(
    await configFile(dir, { plugins: [{ module: first }, { module: second }] }),
  );
  assert.match(
    message,
    /plugins\.1: Plugin "second" acceptance-classifier "always-unknown" collides with plugin "first"/,
  );
});

test('plugin configuration entries reject unknown fields with migration hints', async () => {
  const dir = await tempDir();
  const message = await configurationIssues(
    await configFile(dir, { plugins: [{ path: './plugin.mjs' }] }),
  );
  assert.match(message, /plugins\.0: must have required property 'module'/);
  assert.match(
    message,
    /plugins\.0\.path: Field "path" is not supported; it was renamed to "module"/,
  );
});

test('plugin secrets and runtime credentials are redacted like configured credentials', () => {
  const secrets = collectSecrets({
    auth: { headers: { authorization: 'Bearer configured-token' }, query: {} },
    plugins: [
      {
        module: './plugin.mjs',
        secrets: { ACME_TOKEN: 'plugin-secret-value' },
      },
    ],
    runtimeSecrets: new Set(['acquired-credential-value']),
  });
  assert.ok(secrets.includes('plugin-secret-value'));
  assert.ok(secrets.includes('acquired-credential-value'));
  assert.ok(secrets.includes('Bearer configured-token'));
});
