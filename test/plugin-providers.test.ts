import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createSourceDescriptor,
  declaredContractEvidence,
  defineDocumentationAdapter,
  defineEvidenceProvider,
  type DocumentationAdapterDefinition,
  type EvidenceProviderDefinition,
  type Endpoint,
  type ExtractionResult,
  type PluginContributions,
} from '../src/index.js';
import { registerConfiguredSources } from '../src/acquisition.js';
import { loadConfig } from '../src/config.js';
import { collectEvidence } from '../src/run/collect-evidence.js';
import { planOperations } from '../src/run/plan-operations.js';
import type { ResolvedSourceConfig } from '../src/configuration/model.js';
import { EvidenceLedger } from '../src/evidence/ledger.js';
import { PluginDiagnostics } from '../src/plugins/diagnostics.js';
import type { LoadedPlugin } from '../src/plugins/load.js';
import { createExtensionRegistry } from '../src/plugins/registry.js';
import { extractPluginSource } from '../src/plugins/sources.js';
import { createDefaultProviderRegistry } from '../src/sources/default-registry.js';
import type { TextFetcher } from '../src/openapi/references.js';

const capturedAt = '2026-02-01T00:00:00.000Z';
const noFetch: TextFetcher = async () => {
  throw new Error('no network in this test');
};

function loadedPlugin(
  name: string,
  contributions: PluginContributions,
  timeoutMs = 30_000,
): LoadedPlugin {
  return {
    name,
    version: '3.1.4',
    apiVersion: '1.0',
    module: `./${name}.mjs`,
    configIndex: 0,
    provides: [],
    requires: { network: false, secrets: [] },
    contributions: {
      documentationAdapters: [],
      evidenceProviders: [],
      requestBuilders: [],
      authenticationProviders: [],
      acceptanceClassifiers: [],
      probeProviders: [],
      ...contributions,
    },
    secretValues: [],
    timeoutMs,
  };
}

function registryWith(
  contributions: PluginContributions,
  diagnostics = new PluginDiagnostics(),
  timeoutMs = 30_000,
) {
  const { registry: extensions, issues } = createExtensionRegistry([
    loadedPlugin('acme-plugin', contributions, timeoutMs),
  ]);
  assert.deepEqual(issues, []);
  return {
    registry: createDefaultProviderRegistry(extensions, diagnostics),
    diagnostics,
    extensions,
  };
}

function selectedAdapter(result: ExtractionResult): unknown {
  return result.diagnostics.find(
    (diagnostic) =>
      diagnostic.code === 'HANDLER_SELECTED' &&
      diagnostic.details?.handlerKind === 'documentation adapter',
  )?.details?.handler;
}

const acmePage = {
  url: 'https://docs.example.test/acme/items',
  html: '<html><body><div class="acme-endpoint" data-verb="GET" data-route="/items"><h1>List items</h1></div></body></html>',
  contentType: 'text/html',
};

/** Reads the proprietary `acme-endpoint` markup that the semantic adapter does not understand. */
function acmeAdapter(
  overrides: Partial<DocumentationAdapterDefinition> = {},
): DocumentationAdapterDefinition {
  return defineDocumentationAdapter({
    name: 'acme-docs',
    version: '1.0.0',
    canHandle: (page) =>
      page.html.includes('acme-endpoint')
        ? { score: 1, reason: 'acme markup' }
        : false,
    async extract(page, context) {
      const source = createSourceDescriptor({
        kind: 'documentation/html',
        locator: page.url,
        revision: { text: page.html },
        capturedAt: context.capturedAt,
        provider: context.provider,
        configuredSource: context.configuredSource,
      });
      const [, method, route] =
        /data-verb="(\w+)" data-route="([^"]+)"/.exec(page.html) ?? [];
      const { candidate, evidence } = declaredContractEvidence({
        source,
        contract: {
          documentationUrl: page.url,
          endpoint: { method, path: route },
        },
        adapter: 'acme-docs',
      });
      return {
        source,
        operationCandidates: [candidate],
        evidence,
        diagnostics: [],
        completeness: 'partial',
      };
    },
    ...overrides,
  });
}

test('a plugin documentation adapter outranks the semantic fallback and its snapshot carries plugin identity', async () => {
  const { registry } = registryWith({ documentationAdapters: [acmeAdapter()] });
  const result = await registry.extract(
    {
      kind: 'documentation/html',
      documentationPage: acmePage,
      configuredSource: { id: 'docs' },
    },
    capturedAt,
  );
  assert.deepEqual(result.source.plugin, {
    name: 'acme-plugin',
    version: '3.1.4',
    apiVersion: '1.0',
  });
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/items'],
  );
  assert.ok(
    result.evidence.every(
      (item) =>
        item.provenance.adapter === 'acme-docs' &&
        item.provenance.provider === 'html-documentation',
    ),
  );
  assert.equal(selectedAdapter(result), 'acme-docs');

  const ordinary = await registry.extract(
    {
      kind: 'documentation/html',
      documentationPage: {
        url: 'https://docs.example.test/other',
        html: '<main><h1>Other</h1></main>',
        contentType: 'text/html',
      },
    },
    capturedAt,
  );
  assert.equal(selectedAdapter(ordinary), 'html-semantic');
  assert.equal(ordinary.source.plugin, undefined);

  const ledger = new EvidenceLedger();
  ledger.addProviderResult(result);
  assert.equal(ledger.snapshot().sources[0].plugin?.name, 'acme-plugin');
});

test('concurrent hanging plugin adapters time out and fall back per page', async () => {
  const diagnostics = new PluginDiagnostics();
  const { registry } = registryWith(
    {
      documentationAdapters: [
        acmeAdapter({
          extract: () => new Promise<never>(() => {}),
        }),
      ],
    },
    diagnostics,
    10,
  );

  const results = await Promise.all(
    ['one', 'two'].map((id) =>
      registry.extract(
        {
          kind: 'documentation/html',
          documentationPage: {
            ...acmePage,
            url: `https://docs.example.test/acme/${id}`,
          },
          selectedAdapter: 'acme-docs',
          configuredSource: { id },
        },
        capturedAt,
      ),
    ),
  );

  assert.ok(
    results.every((result) => selectedAdapter(result) === 'html-semantic'),
  );
  assert.deepEqual(
    diagnostics
      .list()
      .map((entry) => [entry.code, entry.configuredSourceId, entry.message]),
    [
      ['PLUGIN_EXTENSION_FAILED', 'one', 'extract timed out after 10ms'],
      ['PLUGIN_EXTENSION_FAILED', 'two', 'extract timed out after 10ms'],
    ],
  );
});

test('a failing plugin adapter is recorded and the page falls back to built-in extraction', async () => {
  for (const [label, adapter, code] of [
    [
      'throws',
      acmeAdapter({
        extract: async () => {
          throw new Error('parser crashed');
        },
      }),
      'PLUGIN_EXTENSION_FAILED',
    ],
    [
      'emits decided evidence',
      acmeAdapter({
        extract: async (page, context) => {
          const result = await acmeAdapter().extract(page, context);
          return {
            ...result,
            evidence: result.evidence.map((item) => ({
              ...item,
              modality: 'decided' as const,
            })),
          };
        },
      }),
      'PLUGIN_OUTPUT_INVALID',
    ],
    [
      'returns parser nodes',
      acmeAdapter({
        extract: async (page, context) => {
          const result = await acmeAdapter().extract(page, context);
          class CheerioNode {
            tag = 'div';
          }
          return {
            ...result,
            evidence: result.evidence.map((item) => ({
              ...item,
              value: new CheerioNode() as never,
            })),
          };
        },
      }),
      'PLUGIN_OUTPUT_INVALID',
    ],
    [
      'omits configured-source lineage',
      acmeAdapter({
        extract: async (page, context) =>
          acmeAdapter().extract(page, {
            ...context,
            configuredSource: undefined,
          }),
      }),
      'PLUGIN_OUTPUT_INVALID',
    ],
    // Missing required strings are invalid output, not a TypeError that stops the run.
    [
      'drops the source ID',
      acmeAdapter({
        extract: async (page, context) => {
          const result = await acmeAdapter().extract(page, context);
          return {
            ...result,
            source: { ...result.source, id: undefined as never },
          };
        },
      }),
      'PLUGIN_OUTPUT_INVALID',
    ],
    [
      'returns an empty evidence item',
      acmeAdapter({
        extract: async (page, context) => {
          const result = await acmeAdapter().extract(page, context);
          return { ...result, evidence: [{} as never] };
        },
      }),
      'PLUGIN_OUTPUT_INVALID',
    ],
  ] as const) {
    const { registry, diagnostics } = registryWith({
      documentationAdapters: [adapter],
    });
    const result = await registry.extract(
      {
        kind: 'documentation/html',
        documentationPage: acmePage,
        selectedAdapter: 'acme-docs',
        configuredSource: { id: 'docs' },
      },
      capturedAt,
    );
    assert.equal(result.source.plugin, undefined, label);
    const failed = result.diagnostics.find(
      (diagnostic) => diagnostic.code === 'PLUGIN_ADAPTER_FAILED',
    );
    assert.equal(failed?.severity, 'warning', label);
    assert.equal(failed?.details?.code, code, label);
    assert.equal(selectedAdapter(result), 'html-semantic', label);
    const [recorded] = diagnostics.list();
    assert.equal(recorded.code, code, label);
    assert.deepEqual(recorded.plugin, {
      name: 'acme-plugin',
      version: '3.1.4',
    });
    assert.deepEqual(recorded.extension, {
      kind: 'documentation-adapter',
      name: 'acme-docs',
    });
    assert.equal(recorded.configuredSourceId, 'docs');
    assert.equal(recorded.locator, acmePage.url);
    assert.match(recorded.recovery, /next compatible documentation adapter/);
  }
});

test('a throwing or malformed plugin compatibility check skips the adapter', async () => {
  for (const canHandle of [
    () => {
      throw new Error('bad selector');
    },
    () => ({ score: 7, reason: 'too sure' }),
  ]) {
    const { registry, diagnostics } = registryWith({
      documentationAdapters: [acmeAdapter({ canHandle: canHandle as never })],
    });
    const result = await registry.extract(
      { kind: 'documentation/html', documentationPage: acmePage },
      capturedAt,
    );
    assert.equal(selectedAdapter(result), 'html-semantic');
    assert.equal(diagnostics.list()[0].operation, 'canHandle');
  }
});

test('plugin adapters receive read-only inputs', async () => {
  let mutationError: unknown;
  const { registry } = registryWith({
    documentationAdapters: [
      acmeAdapter({
        extract: async (page, context) => {
          try {
            (page as { html: string }).html = 'mutated';
          } catch (error) {
            mutationError = error;
          }
          return acmeAdapter().extract(page, context);
        },
      }),
    ],
  });
  const page = { ...acmePage };
  await registry.extract(
    { kind: 'documentation/html', documentationPage: page },
    capturedAt,
  );
  assert.ok(mutationError instanceof TypeError);
  assert.equal(page.html, acmePage.html);
});

function catalogProvider(
  overrides: Partial<EvidenceProviderDefinition> = {},
): EvidenceProviderDefinition {
  return defineEvidenceProvider({
    name: 'acme-catalog',
    version: '2.0.0',
    sourceKinds: ['acme/catalog'],
    canHandle: (input) => Boolean(input.document?.text.trim()),
    async extract(input, context) {
      const source = createSourceDescriptor({
        kind: input.kind,
        locator: input.document.locator,
        revision: { kind: 'sha256', value: input.document.revision },
        capturedAt: context.capturedAt,
        provider: { name: 'acme-catalog', version: '2.0.0' },
        configuredSource: input.configuredSource,
      });
      const declared = input.document.text
        .trim()
        .split(/\r?\n/)
        .map((line) => {
          const [method, route] = line.trim().split(/\s+/);
          return declaredContractEvidence({
            source,
            contract: { endpoint: { method, path: route } },
          });
        });
      return {
        source,
        operationCandidates: declared.map((entry) => entry.candidate),
        evidence: declared.flatMap((entry) => entry.evidence),
        diagnostics: [
          {
            code: 'ACME_CATALOG_READ',
            severity: 'info',
            message: `Read ${declared.length} operations.`,
            sourceId: source.id,
          },
        ],
        completeness: 'partial',
      };
    },
    ...overrides,
  });
}

async function catalogSource(text: string): Promise<ResolvedSourceConfig> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-source-'));
  const location = path.join(dir, 'catalog.txt');
  await fs.writeFile(location, text);
  return {
    id: 'catalog',
    kind: 'acme/catalog',
    location,
    configuredLocation: 'catalog.txt',
    provider: 'acme-catalog',
  };
}

test('a configured plugin consumes merged operation targets and returns secrets separately (#182)', async (t) => {
  const pluginSource = await catalogSource('request collection');
  const dir = path.dirname(pluginSource.location);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const manual = path.join(dir, 'manual.json');
  const configPath = path.join(dir, 'config.json');
  const outputDir = path.join(dir, 'out');
  await fs.writeFile(
    manual,
    JSON.stringify({
      schemaVersion: '1.0.0',
      operations: [{ endpoint: { method: 'GET', path: '/items/{id}' } }],
    }),
  );
  await fs.writeFile(
    configPath,
    JSON.stringify({
      sources: [{ id: 'manual', kind: 'manual/contract', location: manual }],
      apiBaseUrl: 'https://api.example.test',
      outputDir,
      dryRun: true,
    }),
  );
  const config = await loadConfig(configPath);
  config.sources.push(pluginSource);
  const calls: Endpoint[][] = [];
  const secret = 'fixture-collection-secret';
  const provider = catalogProvider({
    requiresOperationTargets: true,
    async extract(input, context) {
      assert.ok(input.document && input.operationTargets);
      calls.push(input.operationTargets);
      assert.equal(input.document.text, 'request collection');
      const { method, path } = input.operationTargets[0];
      const result = await catalogProvider().extract(
        {
          ...input,
          document: { ...input.document, text: `${method} ${path}` },
        },
        context,
      );
      return { ...result, operationCandidates: [], runtimeSecrets: [secret] };
    },
  });
  const { extensions } = registryWith({ evidenceProviders: [provider] });
  config.extensions = extensions;
  const collected = await collectEvidence(config, extensions, () => {});
  assert.equal(calls.length, 0);
  const planned = await planOperations(collected, () => {});
  assert.deepEqual(calls, [[{ method: 'GET', path: '/items/{id}' }]]);
  const entry = planned.providerResults.find(
    (result) => result.configuredSourceId === pluginSource.id,
  );
  assert.ok(entry?.result.evidence.length);
  assert.ok(
    entry.result.evidence.every(
      (item) => item.subject.operationId === 'operation:get:/items/{id}',
    ),
  );
  assert.equal(Object.hasOwn(entry.result, 'runtimeSecrets'), false);
  assert.ok(config.runtimeSecrets?.has(secret));
});

test('plugin evidence providers map core-read documents into attributed declared evidence', async () => {
  const { registry } = registryWith({ evidenceProviders: [catalogProvider()] });
  const source = await catalogSource('GET /items\nPOST /items\n');
  const { result, failure } = await extractPluginSource(
    source,
    registry,
    noFetch,
    capturedAt,
  );
  assert.equal(failure, undefined);
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/items', 'operation:post:/items'],
  );
  assert.deepEqual(result.source.plugin, {
    name: 'acme-plugin',
    version: '3.1.4',
    apiVersion: '1.0',
  });
  assert.equal(result.source.kind, 'acme/catalog');
  assert.deepEqual(result.source.lineage, [
    { relation: 'member-of', sourceId: 'catalog' },
  ]);

  const ledger = new EvidenceLedger();
  ledger.addProviderResult(result);
  registerConfiguredSources(ledger, [source], registry, capturedAt);
  const configured = ledger
    .snapshot()
    .sources.find((descriptor) => descriptor.id === 'catalog');
  assert.deepEqual(configured?.provider, {
    name: 'acme-catalog',
    version: '2.0.0',
  });
  assert.deepEqual(configured?.plugin, {
    name: 'acme-plugin',
    version: '3.1.4',
    apiVersion: '1.0',
  });
});

test('plugin providers never see inputs outside their declared source kinds', async () => {
  let calls = 0;
  const { registry } = registryWith({
    evidenceProviders: [
      catalogProvider({
        canHandle: () => {
          calls++;
          return true;
        },
      }),
    ],
  });
  const result = await registry.extract(
    { kind: 'documentation/html', documentationPage: acmePage },
    capturedAt,
  );
  assert.equal(result.source.provider.name, 'html-documentation');
  assert.equal(calls, 0);
});

test('a failing, invalid, or declining provider leaves its source unavailable without stopping the run', async () => {
  const cases: Array<
    [string, EvidenceProviderDefinition, string, string | undefined]
  > = [
    [
      'throws',
      catalogProvider({
        extract: async () => {
          throw new Error('catalog parser crashed');
        },
      }),
      'PLUGIN_PROVIDER_FAILED',
      'PLUGIN_EXTENSION_FAILED',
    ],
    [
      'claims another provider',
      catalogProvider({
        extract: async (input, context) => {
          const result = await catalogProvider().extract(input, context);
          return {
            ...result,
            source: {
              ...result.source,
              provider: { name: 'openapi-document', version: '1.0.0' },
            },
          };
        },
      }),
      'PLUGIN_PROVIDER_FAILED',
      'PLUGIN_OUTPUT_INVALID',
    ],
    [
      'declines',
      catalogProvider({ canHandle: () => false }),
      'PROVIDER_DECLINED_SOURCE',
      undefined,
    ],
  ];
  for (const [label, provider, resultCode, failureCode] of cases) {
    const diagnostics = new PluginDiagnostics();
    const { registry } = registryWith(
      { evidenceProviders: [provider] },
      diagnostics,
    );
    const source = await catalogSource('GET /items');
    const { result, failure } = await extractPluginSource(
      source,
      registry,
      noFetch,
      capturedAt,
      diagnostics,
    );
    assert.equal(result.completeness, 'unavailable', label);
    assert.equal(result.evidence.length, 0, label);
    assert.equal(result.diagnostics[0].code, resultCode, label);
    assert.equal(result.source.revision.kind, 'not-acquired', label);
    assert.equal(result.source.plugin?.name, 'acme-plugin', label);
    assert.equal(failure?.code, failureCode, label);
    assert.equal(diagnostics.list().length, failureCode ? 1 : 0, label);
    const ledger = new EvidenceLedger();
    ledger.addProviderResult(result);
    registerConfiguredSources(ledger, [source], registry, capturedAt);
    assert.equal(ledger.snapshot().sources.length, 2, label);
  }
});

test('concurrent hanging evidence providers time out once per source', async () => {
  const diagnostics = new PluginDiagnostics();
  const { registry } = registryWith(
    {
      evidenceProviders: [
        catalogProvider({
          extract: () => new Promise<never>(() => {}),
        }),
      ],
    },
    diagnostics,
    10,
  );
  const sources = await Promise.all([
    catalogSource('GET /one'),
    catalogSource('GET /two'),
  ]);

  const results = await Promise.all(
    sources.map((source) =>
      extractPluginSource(source, registry, noFetch, capturedAt, diagnostics),
    ),
  );

  assert.ok(
    results.every(
      ({ result, failure }) =>
        result.completeness === 'unavailable' &&
        failure?.code === 'PLUGIN_EXTENSION_FAILED',
    ),
  );
  assert.deepEqual(
    diagnostics
      .list()
      .map((entry) => [entry.configuredSourceId, entry.message]),
    [
      ['catalog', 'extract timed out after 10ms'],
      ['catalog', 'extract timed out after 10ms'],
    ],
  );
});

test('a plugin rejection after timeout is handled by the guard', async (t) => {
  const unhandled: unknown[] = [];
  const listener = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', listener);
  t.after(() => process.off('unhandledRejection', listener));
  const { registry } = registryWith(
    {
      documentationAdapters: [
        acmeAdapter({
          extract: () =>
            new Promise<never>((_resolve, reject) => {
              setTimeout(() => reject(new Error('late plugin failure')), 25);
            }),
        }),
      ],
    },
    new PluginDiagnostics(),
    5,
  );

  await registry.extract(
    {
      kind: 'documentation/html',
      documentationPage: acmePage,
      selectedAdapter: 'acme-docs',
    },
    capturedAt,
  );
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(unhandled, []);
});

test('remote plugin sources are fetched by the core with a same-origin redirect boundary', async () => {
  const { registry } = registryWith({ evidenceProviders: [catalogProvider()] });
  const calls: Array<{ url: string; maxBytes: number; crossOrigin?: string }> =
    [];
  const fetchText: TextFetcher = async (url, maxBytes, admit) => {
    calls.push({
      url,
      maxBytes,
      crossOrigin: admit?.('https://elsewhere.example.test/catalog.txt'),
    });
    return { ok: true, status: 200, finalUrl: url, text: 'GET /remote' };
  };
  const source: ResolvedSourceConfig = {
    id: 'catalog',
    kind: 'acme/catalog',
    location: 'https://catalog.example.test/catalog.txt',
    configuredLocation: 'https://catalog.example.test/catalog.txt',
    provider: 'acme-catalog',
  };
  const { result } = await extractPluginSource(
    source,
    registry,
    fetchText,
    capturedAt,
  );
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/remote'],
  );
  assert.equal(calls[0].crossOrigin, 'cross-origin redirect');

  const unreachable: TextFetcher = async (url) => ({
    ok: false,
    status: 503,
    finalUrl: url,
    error: 'HTTP 503',
  });
  const failed = await extractPluginSource(
    source,
    registry,
    unreachable,
    capturedAt,
  );
  assert.equal(failed.result.diagnostics[0].code, 'SOURCE_UNAVAILABLE');
});

test('provider results stay deterministic for a fixed input', async () => {
  const { registry } = registryWith({ evidenceProviders: [catalogProvider()] });
  const source = await catalogSource('GET /items');
  const first: ExtractionResult = (
    await extractPluginSource(source, registry, noFetch, capturedAt)
  ).result;
  const second: ExtractionResult = (
    await extractPluginSource(source, registry, noFetch, capturedAt)
  ).result;
  assert.deepEqual(first, second);
});
