import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PLUGINS_SCHEMA_PATH } from '../src/output/artifact-schemas.js';
import { validateArtifact } from '../src/output/artifact-validation.js';
import { validateOutputPackageReferences } from '../src/output/package-integrity.js';
import {
  buildPluginsArtifact,
  pluginFailureDecisions,
} from '../src/output/plugins-artifact.js';
import type { PluginDiagnostic } from '../src/plugins/diagnostics.js';
import type { LoadedPlugin } from '../src/plugins/load.js';
import { createExtensionRegistry } from '../src/plugins/registry.js';
import { redactDeep } from '../src/redact.js';

function plugin(): LoadedPlugin {
  return {
    name: 'acme-plugin',
    version: '1.2.0',
    apiVersion: '1.0',
    module: './plugins/acme.mjs',
    configIndex: 0,
    provides: ['evidence-provider', 'acceptance-classifier'],
    requires: { network: true, secrets: ['ACME_TOKEN'] },
    contributions: {
      documentationAdapters: [],
      evidenceProviders: [
        {
          name: 'acme-catalog',
          version: '1.0.0',
          sourceKinds: ['acme/catalog'],
          canHandle: () => false,
          extract: async () => {
            throw new Error('unused');
          },
        },
      ],
      requestBuilders: [],
      authenticationProviders: [],
      acceptanceClassifiers: [
        {
          name: 'acme-result-code',
          version: '1.1.0',
          classify: () => ({
            result: 'unknown',
            classification: 'x',
            reason: 'x',
            evidence: { a: 1 },
          }),
        },
      ],
      probeProviders: [],
    },
    secretValues: ['granted-secret-value'],
    timeoutMs: 30_000,
  };
}

const failure: PluginDiagnostic = {
  code: 'PLUGIN_EXTENSION_FAILED',
  severity: 'warning',
  plugin: { name: 'acme-plugin', version: '1.2.0' },
  extension: { kind: 'acceptance-classifier', name: 'acme-result-code' },
  operation: 'classify',
  message: 'schema mismatch',
  recovery: 'Affected responses were classified as unknown.',
  operationId: 'operation:get:/orders',
};

test('the plugin registry artifact lists plugins, their extensions, and secret names but never secret values', () => {
  const { registry } = createExtensionRegistry([plugin()]);
  const artifact = buildPluginsArtifact(
    registry,
    [failure],
    new Map([['operation:get:/orders', 'endpoints/orders/report.json']]),
  );
  assert.deepEqual(validateArtifact(PLUGINS_SCHEMA_PATH, artifact), []);
  // The persisted form passes through final redaction; it must stay schema-valid.
  assert.deepEqual(
    validateArtifact(
      PLUGINS_SCHEMA_PATH,
      redactDeep(artifact, ['granted-secret-value']),
    ),
    [],
  );
  assert.deepEqual(artifact.plugins[0].extensions, [
    {
      kind: 'evidence-provider',
      name: 'acme-catalog',
      version: '1.0.0',
      sourceKinds: ['acme/catalog'],
    },
    {
      kind: 'acceptance-classifier',
      name: 'acme-result-code',
      version: '1.1.0',
    },
  ]);
  assert.deepEqual(artifact.plugins[0].requires, {
    network: true,
    credentials: ['ACME_TOKEN'],
  });
  assert.equal(
    artifact.diagnostics[0].endpointReport,
    'endpoints/orders/report.json',
  );
  assert.doesNotMatch(JSON.stringify(artifact), /granted-secret-value/);
});

test('plugin failures become one stable pending decision per extension and affected operation', () => {
  const pageFailure: PluginDiagnostic = {
    ...failure,
    extension: { kind: 'documentation-adapter', name: 'acme-docs' },
    operation: 'extract',
    operationId: undefined,
    locator: 'https://docs.example.test/orders',
  };
  const decisions = pluginFailureDecisions(
    'operation:get:/orders',
    'https://docs.example.test/orders',
    [
      failure,
      { ...failure, code: 'PLUGIN_OUTPUT_INVALID' },
      pageFailure,
      { ...failure, operationId: 'operation:get:/other' },
    ],
  );
  assert.deepEqual(
    decisions.map((decision) => decision.id),
    [
      'plugin-failure-acme-plugin-acceptance-classifier-acme-result-code',
      'plugin-failure-acme-plugin-documentation-adapter-acme-docs',
    ],
  );
  assert.deepEqual(decisions[0].codes, [
    'PLUGIN_EXTENSION_FAILED',
    'PLUGIN_OUTPUT_INVALID',
  ]);
  assert.match(
    String(decisions[0].question),
    /acme-result-code failed for this operation \(classify\): schema mismatch/,
  );
  assert.deepEqual(
    pluginFailureDecisions(
      'operation:get:/unrelated',
      'https://docs.example.test/unrelated',
      [failure, pageFailure],
    ),
    [],
  );
});

test('package integrity rejects plugin attributions that plugins.json does not describe', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-integrity-'));
  const write = (name: string, value: unknown) =>
    fs.writeFile(path.join(dir, name), JSON.stringify(value));
  await write('sources.json', {
    sources: [
      {
        id: 'source:1',
        plugin: { name: 'ghost-plugin', version: '1.0.0', apiVersion: '1.0' },
      },
    ],
  });
  await write('inventory.json', { operations: [] });
  await write('release-readiness.json', { operations: [] });
  await write('plugins.json', {
    plugins: [{ name: 'acme-plugin', version: '1.2.0' }],
    diagnostics: [
      { ...failure, plugin: { name: 'other-plugin', version: '1.0.0' } },
    ],
  });
  await write('manifest.json', {
    plugins: [{ name: 'acme-plugin', version: '9.9.9' }],
    artifacts: { plugins: 'plugins.json' },
  });
  const issues = (await validateOutputPackageReferences(dir)).map(
    (issue) => `${issue.artifact}: ${issue.message} (${issue.reference})`,
  );
  assert.ok(
    issues.includes(
      'manifest.json: Manifest plugin is not described by plugins.json (acme-plugin)',
    ),
    issues.join('\n'),
  );
  assert.ok(
    issues.includes(
      'plugins.json: Plugin diagnostic names a plugin that was not loaded (other-plugin)',
    ),
    issues.join('\n'),
  );
  assert.ok(
    issues.includes(
      'plugins.json: Plugin diagnostic references an unknown operation (operation:get:/orders)',
    ),
    issues.join('\n'),
  );
  assert.ok(
    issues.includes(
      'sources.json: Source is attributed to plugin ghost-plugin, which plugins.json does not describe (source:1)',
    ),
    issues.join('\n'),
  );
});
