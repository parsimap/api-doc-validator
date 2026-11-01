import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { Validator } from '@seriousme/openapi-schema-validator';
import { extractSpecification } from '../src/openapi/acquire.js';
import type { TextFetcher } from '../src/openapi/references.js';
import {
  createDefaultProviderRegistry,
  htmlDocumentationSource,
} from '../src/sources/default-registry.js';
import { buildClaimGroups } from '../src/evidence/claim-groups.js';
import { mergeDuplicateCandidates } from '../src/evidence/manual-contracts.js';
import { projectResolvedContract } from '../src/reconciliation/resolved.js';
import {
  buildOpenApiCandidate,
  PROJECTION_RULES,
  writeOpenApiCandidate,
  type OpenApiCandidatePackage,
} from '../src/output/openapi-candidate.js';
import {
  buildResponseCatalog,
  type ResponseCatalogArtifact,
} from '../src/output/response-catalog.js';
import {
  OPENAPI_PROVENANCE_SCHEMA_PATH,
  OPENAPI_UNRESOLVED_SCHEMA_PATH,
} from '../src/output/artifact-schemas.js';
import { validateArtifact } from '../src/output/artifact-validation.js';
import type { ExtractionResult } from '../src/evidence/model.js';
import type { ResolvedValidatorConfig } from '../src/types.js';

const fixtures = fileURLToPath(
  new URL('../../test/fixtures/openapi/', import.meta.url),
);
const capturedAt = '2026-10-25T10:00:00.000Z';
const noNetwork: TextFetcher = async (url) => ({
  ok: false,
  status: 0,
  finalUrl: url,
  error: 'network disabled in tests',
});
const registry = createDefaultProviderRegistry();

async function specification(
  file = 'catalog-3.0.yaml',
  location = path.join(fixtures, file),
): Promise<ExtractionResult> {
  return extractSpecification(
    { location, locator: file },
    registry,
    noNetwork,
    capturedAt,
  );
}

function resolved(results: readonly ExtractionResult[]) {
  const evidence = results.flatMap((result) => result.evidence);
  const groups = buildClaimGroups(evidence);
  const { candidates } = mergeDuplicateCandidates(
    results.flatMap((result) => result.operationCandidates),
  );
  return candidates.map((candidate) =>
    projectResolvedContract(candidate, groups, evidence),
  );
}

async function independentlyValid(document: unknown): Promise<void> {
  const result = await new Validator().validate(
    structuredClone(document) as Record<string, unknown>,
  );
  assert.equal(result.valid, true, JSON.stringify(result.errors, null, 2));
}

function generate(
  results: readonly ExtractionResult[],
  catalogs = new Map<string, ResponseCatalogArtifact>(),
): OpenApiCandidatePackage {
  return buildOpenApiCandidate({
    contracts: resolved(results),
    catalogs,
    claimGroups: buildClaimGroups(results.flatMap((result) => result.evidence)),
    runId: 'run-1',
  });
}

test('generates a candidate OpenAPI 3.1 document that an independent validator accepts', async () => {
  const candidate = generate([await specification()]);
  await independentlyValid(candidate.document);
  assert.deepEqual(
    validateArtifact(OPENAPI_PROVENANCE_SCHEMA_PATH, candidate.provenance),
    [],
  );
  assert.deepEqual(
    validateArtifact(OPENAPI_UNRESOLVED_SCHEMA_PATH, candidate.unresolved),
    [],
  );
  const info = candidate.document.info as Record<string, any>;
  assert.equal(info['x-api-doc-validator'].candidate, true);
  assert.match(info.description, /not authoritative/);
  assert.deepEqual(candidate.document.servers, [
    { url: 'https://eu.api.example.test' },
  ]);
  const paths = candidate.document.paths as Record<string, any>;
  assert.deepEqual(Object.keys(paths).sort(), [
    '/v1/items',
    '/v1/items/{itemId}',
    '/v1/items/{itemId}/image',
  ]);
  const list = paths['/v1/items'].get;
  assert.equal(list.operationId, 'listItems');
  assert.deepEqual(
    list.parameters.find((parameter: any) => parameter.name === 'limit').schema,
    { type: 'integer', format: 'int32', default: 20, minimum: 1, maximum: 100 },
  );
  assert.deepEqual(
    list.parameters.find((parameter: any) => parameter.name === 'cursor')
      .schema,
    { type: ['string', 'null'] },
  );
  assert.deepEqual(Object.keys(list.responses), ['200', '400']);
  assert.deepEqual(paths['/v1/items'].post.security, [
    { bearer: [] },
    { apiKey: [] },
  ]);
  assert.deepEqual((candidate.document.components as any).securitySchemes, {
    apiKey: { type: 'apiKey', in: 'query', name: 'key' },
    bearer: { type: 'http', scheme: 'bearer' },
  });
  assert.equal(paths['/v1/items/{itemId}'].get.deprecated, true);
  assert.deepEqual(paths['/v1/items/{itemId}'].get.security, []);
});

test('every generated operation, parameter, body, and response has provenance', async () => {
  const candidate = generate([await specification()]);
  const pointers = new Map(
    candidate.provenance.entries.map((entry) => [entry.pointer, entry]),
  );
  const encode = (value: string) =>
    value.replaceAll('~', '~0').replaceAll('/', '~1');
  const expected: string[] = ['/info', '/servers'];
  for (const [pathKey, item] of Object.entries(
    candidate.document.paths as Record<string, Record<string, any>>,
  )) {
    for (const [method, operation] of Object.entries(item)) {
      const base = `/paths/${encode(pathKey)}/${method}`;
      expected.push(base);
      (operation.parameters ?? []).forEach((_: unknown, index: number) =>
        expected.push(`${base}/parameters/${index}`),
      );
      if (operation.requestBody) expected.push(`${base}/requestBody`);
      for (const status of Object.keys(operation.responses))
        expected.push(`${base}/responses/${status}`);
      if (operation.security) expected.push(`${base}/security`);
    }
  }
  for (const pointer of expected) {
    const entry = pointers.get(pointer);
    assert.ok(entry, `no provenance for ${pointer}`);
    assert.ok(
      entry.evidenceIds.length || entry.projectionRules.length,
      `${pointer} has neither evidence nor a projection rule`,
    );
  }
  const ledger = new Set(
    (await specification()).evidence.map((item) => item.id),
  );
  assert.ok(
    candidate.provenance.entries
      .flatMap((entry) => entry.evidenceIds)
      .every((id) => ledger.has(id)),
    'provenance cites ledger evidence',
  );
  assert.ok(
    candidate.provenance.entries.some((entry) =>
      entry.resolutionRules.includes('core:exact-agreement'),
    ),
  );
});

test('unresolved conflicts stay in unresolved.json and are not silently selected', async () => {
  const page = await registry.extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/items',
      contentType: 'text/html',
      html: `<main><h1>List items</h1><pre>GET https://eu.api.example.test/v1/items?sort=name</pre>
      <table><tr><th>Parameter</th><th>Type</th><th>Allowed values</th></tr>
      <tr><td>sort</td><td>string</td><td><code>name</code>, <code>updated</code></td></tr></table></main>`,
    }),
    capturedAt,
  );
  const candidate = generate([await specification(), page]);
  await independentlyValid(candidate.document);
  const sort = (candidate.document.paths as any)[
    '/v1/items'
  ].get.parameters.find((parameter: any) => parameter.name === 'sort');
  assert.equal(
    sort.schema.enum,
    undefined,
    'the conflicting enum is not chosen',
  );
  const conflict = candidate.unresolved.entries.find(
    (entry) =>
      entry.kind === 'conflicting-evidence' &&
      entry.operationId === 'operation:get:/v1/items',
  );
  assert.ok(conflict);
  assert.equal(conflict.claimGroupIds.length, 1);
  assert.ok(conflict.evidenceIds.length >= 2);
  // The entry names its subject, and that subject belongs to the cited claim group.
  const group = buildClaimGroups([
    ...(await specification()).evidence,
    ...page.evidence,
  ]).find((entry) => entry.id === conflict.claimGroupIds[0]);
  assert.deepEqual(conflict.subjectIds, [group?.subject.id]);
  assert.equal(
    group?.subject.id,
    'operation:get:/v1/items#parameter:query:sort:enum',
  );
  // Entries with no claim group (for example a placeholder default response) keep an empty list.
  assert.ok(
    candidate.unresolved.entries
      .filter((entry) => !entry.claimGroupIds.length)
      .every((entry) => entry.subjectIds.length === 0),
  );
});

test('runtime-only observations do not become documented requirements', async () => {
  const contracts = resolved([await specification()]);
  // listItems documents 200 and 400 only; a "default" response would cover any other status.
  const list = contracts.find(
    (projection) => projection.operationId === 'operation:get:/v1/items',
  );
  const catalog = buildResponseCatalog(list.operationId, list.contract, [
    {
      id: 'documented-example-1',
      rule: 'documented-example',
      response: {
        status: 200,
        contentType: 'application/json',
        json: { items: [], extra: 'observed only' },
      },
      validation: { acceptance: { result: 'accepted' } },
    },
    {
      id: 'boundary',
      rule: 'documented-boundary',
      response: { status: 500, contentType: 'text/plain', bodyText: 'boom' },
      validation: { acceptance: { result: 'rejected' } },
    },
  ]);
  const candidate = buildOpenApiCandidate({
    contracts,
    catalogs: new Map([[list.operationId, catalog]]),
    runId: 'run-1',
  });
  const responses = (candidate.document.paths as any)['/v1/items'].get
    .responses;
  assert.deepEqual(
    Object.keys(responses),
    ['200', '400'],
    'the observed 500 is not added',
  );
  const schema = responses['200'].content['application/json'].schema;
  assert.deepEqual(schema.required, ['items']);
  assert.equal(
    schema.properties.extra,
    undefined,
    'observed-only fields are not added',
  );
  const observed = candidate.unresolved.entries.find(
    (entry) => entry.kind === 'observed-undocumented-status',
  );
  assert.ok(observed);
  assert.deepEqual(observed.executions, [
    { executionId: 'boundary', artifact: 'evidence/boundary.json' },
  ]);
});

test('prose-only operations become valid 2XX responses with documented requiredness only', async () => {
  const page = await registry.extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/status',
      contentType: 'text/html',
      html: `<main><h1>Status</h1><pre>GET https://api.example.test/status</pre><p>Authenticate with your key.</p>
      <h2>Response Structure</h2><ul><li><code>up</code><code>boolean</code></li><li><code>checks</code><code>array</code></li></ul></main>`,
    }),
    capturedAt,
  );
  const candidate = generate([page]);
  await independentlyValid(candidate.document);
  const responses = (candidate.document.paths as any)['/status'].get.responses;
  assert.deepEqual(Object.keys(responses), ['2XX']);
  assert.equal(
    responses['2XX'].content['application/json'].schema.required,
    undefined,
  );
  const entry = candidate.provenance.entries.find(
    (item) => item.pointer === '/paths/~1status/get/responses/2XX',
  );
  assert.ok(
    entry?.projectionRules.includes(
      'openapi:unspecified-success-status-as-2XX',
    ),
  );
});

test('imported and generated specifications preserve normalized operation identity', async () => {
  const imported = await specification('catalog-3.1.json');
  const candidate = generate([imported]);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'openapi-candidate-'));
  const config = {
    outputDir: dir,
    auth: { headers: {}, query: {} },
  } as unknown as ResolvedValidatorConfig;
  const written = await writeOpenApiCandidate(config, candidate);
  const yamlText = await fs.readFile(
    path.join(dir, ...written.specification.split('/')),
    'utf8',
  );
  assert.match(
    yamlText,
    /^# Candidate specification generated by api-doc-validator/,
  );
  assert.doesNotMatch(yamlText, /[&*]\w+\s*$/m, 'no YAML anchors or aliases');
  await independentlyValid(parseYaml(yamlText));

  const reimported = await specification(
    'generated.yaml',
    path.join(dir, 'openapi', 'generated.yaml'),
  );
  const operations = (result: ExtractionResult) =>
    result.operationCandidates.map((operation) => operation.id).sort();
  assert.deepEqual(operations(reimported), operations(imported));
  const parameters = (result: ExtractionResult) =>
    result.operationCandidates
      .flatMap((operation) =>
        (operation.contract.parameters ?? []).map(
          (parameter) =>
            `${operation.id} ${parameter.location}:${parameter.name}:${parameter.type ?? ''}:${parameter.required}`,
        ),
      )
      .sort();
  assert.deepEqual(parameters(reimported), parameters(imported));
});

async function enumPage(allowedValues: string): Promise<ExtractionResult> {
  return registry.extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/offsets',
      contentType: 'text/html',
      html: `<main><h1>List offsets</h1><pre>GET https://api.example.test/offsets?shift=0</pre>
      <table><tr><th>Parameter</th><th>Type</th><th>Allowed values</th></tr>
      <tr><td>shift</td><td>integer</td><td>${allowedValues}</td></tr></table></main>`,
    }),
    capturedAt,
  );
}

test('an enum with values its declared type cannot hold is omitted and listed as unresolved', async () => {
  const candidate = generate([
    await enumPage('<code>−۱</code>, <code>۰</code>'),
  ]);
  await independentlyValid(candidate.document);
  assert.deepEqual(
    validateArtifact(OPENAPI_UNRESOLVED_SCHEMA_PATH, candidate.unresolved),
    [],
  );
  const shift = (candidate.document.paths as any)[
    '/offsets'
  ].get.parameters.find((parameter: any) => parameter.name === 'shift');
  assert.deepEqual(
    shift.schema,
    { type: 'integer' },
    'no partial enum that would reject a documented value',
  );
  const entries = candidate.unresolved.entries.filter(
    (entry) => entry.kind === 'enum-type-mismatch',
  );
  assert.equal(entries.length, 1);
  assert.equal(entries[0].pointer, '/paths/~1offsets/get/parameters/0/schema');
  assert.match(
    entries[0].summary,
    /shift \(query\) is typed integer but documents \["−۱"\]/,
  );
  assert.match(entries[0].summary, /the enum \["−۱",0\] was omitted/);
  assert.ok(entries[0].evidenceIds.length > 0);
  const provenance = candidate.provenance.entries.find(
    (entry) => entry.pointer === '/paths/~1offsets/get/parameters/0',
  );
  assert.deepEqual(provenance?.projectionRules, [
    PROJECTION_RULES.incompatibleEnumOmitted,
  ]);
});

test('an enum whose values all match the declared type is emitted unchanged', async () => {
  const candidate = generate([
    await enumPage('<code>-1</code>, <code>۰</code>, <code>2</code>'),
  ]);
  const shift = (candidate.document.paths as any)[
    '/offsets'
  ].get.parameters.find((parameter: any) => parameter.name === 'shift');
  assert.deepEqual(shift.schema, { type: 'integer', enum: [-1, 0, 2] });
  assert.equal(
    candidate.unresolved.entries.some(
      (entry) => entry.kind === 'enum-type-mismatch',
    ),
    false,
  );
});
