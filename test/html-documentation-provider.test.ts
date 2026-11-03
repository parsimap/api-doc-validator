import test from 'node:test';
import assert from 'node:assert/strict';
import { createHtmlDocumentationProvider } from '../src/sources/providers/html-documentation.js';
import { DeterministicHandlerRegistry } from '../src/sources/registry.js';
import type {
  DocumentationAdapter,
  SourceInput,
} from '../src/sources/contracts.js';
import type { ExtractionResult } from '../src/evidence/model.js';
import {
  PluginDiagnostics,
  PluginExtensionError,
} from '../src/plugins/diagnostics.js';

const page = { url: 'https://docs.example.test/items', html: '<main></main>' };
const context = { capturedAt: '2026-11-02T00:00:00.000Z' };

function adapter(
  name: string,
  extract: DocumentationAdapter['extract'],
): DocumentationAdapter {
  return { name, version: '1.0.0', canHandle: () => true, extract };
}

const extracted = (name: string) =>
  ({
    source: { id: `source:${name}` },
    evidence: [],
    diagnostics: [{ code: 'ADAPTER_NOTE', severity: 'info', message: name }],
  }) as unknown as ExtractionResult;

function pluginFailure(name: string) {
  return new PluginExtensionError({
    code: 'PLUGIN_EXTENSION_FAILED',
    severity: 'warning',
    plugin: { name: 'acme', version: '1.0.0' },
    extension: { kind: 'documentation-adapter', name },
    operation: 'extract',
    message: 'boom',
  });
}

function providerWith(
  adapters: Array<[DocumentationAdapter, 'registered' | 'fallback']>,
  diagnostics?: PluginDiagnostics,
) {
  const registry = new DeterministicHandlerRegistry<
    NonNullable<SourceInput['documentationPage']>,
    DocumentationAdapter
  >();
  for (const [entry, tier] of adapters) registry.register(entry, tier);
  return createHtmlDocumentationProvider(registry as never, diagnostics);
}

const input = (overrides: Partial<SourceInput> = {}) =>
  ({
    kind: 'documentation/html',
    documentationPage: page,
    ...overrides,
  }) as SourceInput;

test('the HTML provider claims documentation pages, preferring explicit HTML input', () => {
  const provider = providerWith([]);
  assert.equal(
    provider.canHandle(input({ documentationPage: undefined })),
    false,
  );
  assert.deepEqual(provider.canHandle(input()), {
    score: 1,
    reason: 'input is explicitly identified as HTML documentation',
  });
  assert.deepEqual(provider.canHandle(input({ kind: 'other' })), {
    score: 0.5,
    reason: 'input includes a documentation page',
  });
});

test('the HTML provider requires a page and a compatible adapter', async () => {
  const provider = providerWith([]);
  await assert.rejects(
    provider.extract(input({ documentationPage: undefined }), context as never),
    { message: 'HTML documentation provider requires a documentation page' },
  );
  await assert.rejects(provider.extract(input(), context as never), {
    message: 'No compatible documentation adapter was registered',
  });
});

test('the adapter context carries the API base URL only when one is configured', async () => {
  const contexts: unknown[] = [];
  const provider = providerWith([
    [
      adapter('built-in', async (_page, adapterContext) => {
        contexts.push(adapterContext);
        return extracted('built-in');
      }),
      'fallback',
    ],
  ]);
  await provider.extract(input(), context as never);
  await provider.extract(
    input({ apiBaseUrl: 'https://api.example.test' }),
    context as never,
  );
  assert.equal('apiBaseUrl' in (contexts[0] as object), false);
  assert.equal(
    (contexts[1] as { apiBaseUrl: string }).apiBaseUrl,
    'https://api.example.test',
  );
});

test('a failing plugin adapter falls back to the next adapter and is reported', async () => {
  const failing = adapter('plugin-adapter', async () => {
    throw pluginFailure('plugin-adapter');
  });
  const builtIn = adapter('built-in', async () => extracted('built-in'));
  const recorded = new PluginDiagnostics();
  const withRecorder = await providerWith(
    [
      [failing, 'registered'],
      [builtIn, 'fallback'],
    ],
    recorded,
  ).extract(
    input({ configuredSource: { id: 'docs' } } as Partial<SourceInput>),
    context as never,
  );
  assert.deepEqual(
    withRecorder.diagnostics.map((diagnostic) => diagnostic.code),
    ['PLUGIN_ADAPTER_FAILED', 'HANDLER_SELECTED', 'ADAPTER_NOTE'],
  );
  assert.deepEqual(withRecorder.diagnostics[0].details, {
    plugin: 'acme',
    adapter: 'plugin-adapter',
    code: 'PLUGIN_EXTENSION_FAILED',
  });
  assert.deepEqual(
    recorded.list().map((entry) => [entry.configuredSourceId, entry.locator]),
    [['docs', page.url]],
  );

  // Without a run-level recorder the diagnostic still names the plugin's own failure code.
  const failingOutput = adapter('plugin-adapter', async () => {
    throw new PluginExtensionError({
      ...pluginFailure('plugin-adapter').diagnostic,
      code: 'PLUGIN_OUTPUT_INVALID',
    });
  });
  const unrecorded = await providerWith([
    [failingOutput, 'registered'],
    [builtIn, 'fallback'],
  ]).extract(input(), context as never);
  assert.equal(
    (unrecorded.diagnostics[0].details as { code: string }).code,
    'PLUGIN_OUTPUT_INVALID',
  );
});

test('an adapter error that is not a plugin failure stops extraction', async () => {
  const provider = providerWith([
    [
      adapter('broken', async () => {
        throw new TypeError('bug');
      }),
      'registered',
    ],
    [adapter('built-in', async () => extracted('built-in')), 'fallback'],
  ]);
  await assert.rejects(provider.extract(input(), context as never), {
    name: 'TypeError',
    message: 'bug',
  });
});
