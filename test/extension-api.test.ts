import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '@parsi_map/api-doc-validator';
import {
  EXTENSION_API_VERSION,
  ExtensionDefinitionError,
  checkApiCompatibility,
  createEvidenceItem,
  createSourceDescriptor,
  declaredContractEvidence,
  defineAcceptanceClassifier,
  defineDocumentationAdapter,
  defineEvidenceProvider,
  definePlugin,
  defineProbeProvider,
  plainDataIssues,
  subjects,
  validateProviderResult,
  type ExtractionResult,
} from '../src/index.js';
import { contractFacts } from '../src/evidence/manual-overrides.js';

const capturedAt = '2026-01-01T00:00:00.000Z';
const provider = { name: 'vendor-catalog', version: '1.0.0' };

test('the package root resolves through package exports', () => {
  assert.equal(api.EXTENSION_API_VERSION, EXTENSION_API_VERSION);
  assert.equal(typeof api.definePlugin, 'function');
});

test('API compatibility accepts the same major and an older or equal minor version', () => {
  const [major, minor] = EXTENSION_API_VERSION.split('.').map(Number);
  assert.deepEqual(checkApiCompatibility(`${major}.0`), { compatible: true });
  assert.deepEqual(checkApiCompatibility(`${major}.${minor}`), {
    compatible: true,
  });
  assert.deepEqual(checkApiCompatibility(`${major}.${minor}.7`), {
    compatible: true,
  });

  const newerMinor = checkApiCompatibility(`${major}.${minor + 1}`);
  assert.equal(newerMinor.compatible, false);
  assert.match(
    newerMinor.compatible === false ? newerMinor.reason : '',
    /newer/,
  );
  assert.equal(
    newerMinor.compatible === false && newerMinor.suggestion,
    'Upgrade the validator',
  );

  const newerMajor = checkApiCompatibility(`${major + 1}.0`);
  assert.equal(
    newerMajor.compatible === false && newerMajor.suggestion,
    'Upgrade the validator',
  );
  const olderMajor = checkApiCompatibility(`${major - 1}.4`);
  assert.equal(olderMajor.compatible, false);
  assert.match(
    olderMajor.compatible === false ? olderMajor.suggestion : '',
    new RegExp(`${major}\\.x`),
  );

  for (const invalid of ['latest', '', '^1.0', 1, undefined])
    assert.equal(checkApiCompatibility(invalid).compatible, false);
});

test('API compatibility is evaluated against the provided version, not only the current one', () => {
  assert.equal(checkApiCompatibility('1.2', '1.3.0').compatible, true);
  assert.equal(checkApiCompatibility('1.4', '1.3.0').compatible, false);
  assert.equal(checkApiCompatibility('2.0', '2.1.0').compatible, true);
  assert.equal(checkApiCompatibility('1.9', '2.1.0').compatible, false);
});

test('define helpers validate structure and freeze the definition', () => {
  const adapter = defineDocumentationAdapter({
    name: 'acme-docs',
    version: '1.0.0',
    canHandle: () => false,
    extract: async () => {
      throw new Error('unused');
    },
  });
  assert.ok(Object.isFrozen(adapter));
  assert.throws(
    () =>
      defineDocumentationAdapter({
        name: 'Acme Docs',
        version: '1',
        canHandle: () => false,
      } as never),
    (error: unknown) => {
      assert.ok(error instanceof ExtensionDefinitionError);
      assert.match(error.message, /name must be a lowercase identifier/);
      assert.match(error.message, /version must be a semantic version/);
      assert.match(error.message, /extract must be a function/);
      return true;
    },
  );
  assert.throws(
    () =>
      defineEvidenceProvider({
        ...provider,
        sourceKinds: ['catalog'],
        canHandle: () => false,
        extract: async () => {
          throw new Error('unused');
        },
      }),
    /vendor\/catalog/,
  );
  assert.throws(
    () =>
      defineProbeProvider({
        name: 'p',
        version: '1.0.0',
        maxProbes: 0,
        generate: () => [],
      }),
    /maxProbes/,
  );
  assert.throws(
    () => defineAcceptanceClassifier({ name: 'c', version: '1.0.0' } as never),
    /classify must be a function/,
  );
});

test('definePlugin validates its manifest', () => {
  const plugin = definePlugin({
    name: '@acme/validator-plugin',
    version: '1.2.3',
    apiVersion: '1.0',
    provides: ['documentation-adapter'],
    setup: () => ({}),
  });
  assert.ok(Object.isFrozen(plugin));
  assert.ok(Object.isFrozen(plugin.provides));
  assert.throws(
    () =>
      definePlugin({
        name: 'acme',
        version: '1.0.0',
        apiVersion: '',
        provides: [
          'documentation-adapter',
          'documentation-adapter',
          'telemetry' as never,
        ],
        requires: {
          network: 'yes' as never,
          secrets: ['not a name'],
          files: true,
        } as never,
        configSchema: [] as never,
        setup: undefined as never,
      }),
    (error: unknown) => {
      const message = (error as Error).message;
      for (const expected of [
        /apiVersion/,
        /unknown capability "telemetry"/,
        /repeat a capability/,
        /requires\.network/,
        /requires\.secrets/,
        /unknown fields: files/,
        /configSchema/,
        /setup must be a function/,
      ])
        assert.match(message, expected);
      return true;
    },
  );
});

test('source descriptors are stable and keep configured-source lineage', () => {
  const input = {
    kind: 'vendor/catalog',
    locator: 'catalog.txt',
    revision: { text: 'GET /a' },
    capturedAt,
    provider,
  };
  const first = createSourceDescriptor({
    ...input,
    configuredSource: { id: 'catalog', environment: 'staging' },
  });
  const second = createSourceDescriptor({
    ...input,
    configuredSource: { id: 'catalog', environment: 'staging' },
  });
  const other = createSourceDescriptor({
    ...input,
    configuredSource: { id: 'other-catalog' },
  });
  assert.deepEqual(first, second);
  assert.notEqual(first.id, other.id);
  assert.equal(first.revision.kind, 'sha256');
  assert.deepEqual(first.lineage, [
    { relation: 'member-of', sourceId: 'catalog' },
  ]);
  assert.deepEqual(first.scope, { environment: 'staging' });
});

test('declared contract evidence uses the built-in subject identities', () => {
  const source = createSourceDescriptor({
    kind: 'vendor/catalog',
    locator: 'catalog.txt',
    revision: { kind: 'version', value: '7' },
    capturedAt,
    provider,
  });
  const contract = {
    endpoint: { method: 'get', path: '/items' },
    parameters: [
      {
        name: 'limit',
        location: 'query',
        type: 'integer',
        required: false,
        example: '2',
      },
    ],
  };
  const { candidate, evidence } = declaredContractEvidence({
    source,
    contract,
    adapter: 'catalog-lines',
  });
  assert.equal(candidate.id, 'operation:get:/items');
  assert.equal(candidate.contract.endpoint.method, 'GET');
  const builtInSubjects = [...contractFacts(candidate.contract).keys()].sort();
  assert.deepEqual(
    evidence.map((item) => item.subject.id).sort(),
    builtInSubjects,
  );
  assert.ok(
    evidence.some(
      (item) =>
        item.subject.id ===
          subjects.parameter('GET', '/items', 'query', 'limit', 'example').id &&
        item.value === 2,
    ),
  );
  assert.ok(
    evidence.every(
      (item) =>
        item.provenance.adapter === 'catalog-lines' &&
        item.provenance.provider === provider.name,
    ),
  );
  assert.deepEqual(
    validateProviderResult(
      {
        source,
        operationCandidates: [candidate],
        evidence,
        diagnostics: [],
        completeness: 'partial',
      },
      { provider, adapter: 'catalog-lines', kind: 'vendor/catalog' },
    ),
    [],
  );
});

test('provider results are validated for identity, provenance, references, and plain data', () => {
  const source = createSourceDescriptor({
    kind: 'vendor/catalog',
    locator: 'catalog.txt',
    revision: { kind: 'version', value: '1' },
    capturedAt,
    provider,
  });
  const item = createEvidenceItem({
    source,
    subject: subjects.operation('GET', '/a', 'method'),
    value: 'GET',
  });
  const valid: ExtractionResult = {
    source,
    operationCandidates: [
      {
        id: 'operation:get:/a',
        contract: { endpoint: { method: 'GET', path: '/a' } },
        sourceEvidenceIds: [item.id],
        confidence: 'high',
      },
    ],
    evidence: [item],
    diagnostics: [
      {
        code: 'CATALOG_READ',
        severity: 'info',
        message: 'Read one line.',
        sourceId: source.id,
      },
    ],
    completeness: 'partial',
  };
  assert.deepEqual(
    validateProviderResult(valid, { provider, kind: 'vendor/catalog' }),
    [],
  );

  const issues = (
    result: ExtractionResult,
    expected = { provider, kind: 'vendor/catalog' },
  ) =>
    validateProviderResult(result, expected)
      .map((issue) => `${issue.path}: ${issue.message}`)
      .join('\n');
  assert.match(
    issues(valid, {
      provider: { name: 'other', version: '1.0.0' },
      kind: 'vendor/catalog',
    }),
    /source\.provider/,
  );
  assert.match(
    issues(valid, { provider, kind: 'vendor/other' }),
    /source\.kind/,
  );
  assert.match(
    issues({ ...valid, source: { ...source, plugin: { name: 'x' } } as never }),
    /stamped by the core/,
  );
  assert.match(
    issues({ ...valid, evidence: [{ ...item, modality: 'decided' }] }),
    /cannot emit decided evidence/,
  );
  assert.match(
    issues({
      ...valid,
      evidence: [{ ...item, metadata: { 'validator:plugin': 'x' } }],
    }),
    /reserved/,
  );
  assert.match(
    issues({
      ...valid,
      evidence: [
        {
          ...item,
          provenance: { ...item.provenance, provider: 'someone-else' },
        },
      ],
    }),
    /provenance\.provider/,
  );
  assert.match(
    issues({ ...valid, evidence: [item, item] }),
    /Duplicate evidence ID/,
  );
  assert.match(
    issues({
      ...valid,
      operationCandidates: [
        { ...valid.operationCandidates[0], id: 'operation:get:/b' },
      ],
    }),
    /normalized operation ID/,
  );
  assert.match(
    issues({
      ...valid,
      operationCandidates: [
        {
          ...valid.operationCandidates[0],
          sourceEvidenceIds: ['evidence:missing'],
        },
      ],
    }),
    /Unknown evidence reference/,
  );
  assert.match(
    issues({
      ...valid,
      diagnostics: [{ code: 'lower', severity: 'fatal' as never, message: '' }],
    }),
    /UPPER_SNAKE_CASE[\s\S]*severity[\s\S]*message/,
  );
  assert.match(
    issues({ ...valid, completeness: 'mostly' as never }),
    /completeness/,
  );
  class Node {
    tag = 'div';
  }
  assert.match(
    issues({ ...valid, evidence: [{ ...item, value: new Node() as never }] }),
    /plain objects/,
  );
});

test('plain data checks reject functions, cycles, and non-finite numbers', () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  assert.match(plainDataIssues({ run: () => 1 })[0].message, /function/);
  assert.match(plainDataIssues(cycle)[0].message, /Circular/);
  assert.match(plainDataIssues({ value: Number.NaN })[0].message, /finite/);
  assert.match(plainDataIssues([1, undefined])[0].message, /undefined/);
  assert.deepEqual(
    plainDataIssues({
      nested: [{ ok: true }, null, 'x'],
      none: Object.create(null),
    }),
    [],
  );
});
