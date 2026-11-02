import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { extractSpecification } from '../src/openapi/acquire.js';
import { createDefaultProviderRegistry } from '../src/sources/default-registry.js';
import {
  aggregateDocumentedResponseShape,
  aggregateObservedShape,
} from '../src/observe.js';
import { compareEvidence } from '../src/compare.js';
import {
  evaluateExecution,
  resolveCanonicalValues,
} from '../src/contract-result.js';
import {
  buildClaimGroups,
  findSourceConflicts,
} from '../src/evidence/claim-groups.js';
import { projectPlanningContract } from '../src/reconciliation/planning.js';
import { normalizeRuntimeEvidence } from '../src/evidence/run-evidence.js';
import {
  arrayItemPath,
  pathSegments,
  serializePathSegments,
} from '../src/path-model.js';
import type {
  DocumentationContract,
  Execution,
  JsonValue,
  ResponseField,
} from '../src/types.js';

function compare(contract: DocumentationContract, body: JsonValue) {
  const execution: Execution = {
    id: 'baseline',
    rule: 'documented-example',
    response: { status: 200, json: body },
  };
  execution.validation = evaluateExecution(contract, execution);
  const observedShape = aggregateObservedShape([execution], contract);
  const documentedShape = aggregateDocumentedResponseShape(
    contract.sampleResponses ?? [],
    contract.documentedResponseFields,
    contract.sourceCompleteness,
  );
  return {
    observedShape,
    execution,
    ...compareEvidence({
      contract,
      executions: [execution],
      observedShape,
      documentedShape,
      postmanMatches: [],
      postmanAvailable: false,
    }),
  };
}
function contract(fields: ResponseField[]): DocumentationContract {
  return {
    endpoint: { method: 'GET', path: '/items' },
    parameters: [],
    sampleRequests: [{}],
    sampleResponses: [],
    documentedResponseFields: fields,
    sourceCompleteness: { responses: { status: 'complete' } },
  };
}

for (const [label, version, field] of [
  ['3.0 nullable', '3.0.3', { type: 'string', nullable: true }],
  ['3.1 type array', '3.1.0', { type: ['string', 'null'] }],
  [
    '3.1 nullable union',
    '3.1.0',
    { anyOf: [{ type: 'string' }, { type: 'null' }] },
  ],
  ['non-nullable control', '3.0.3', { type: 'string' }],
] as const) {
  test(
    'nullable response comparison and reconciliation: ' + label,
    async (t) => {
      const dir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'nullable-response-'),
      );
      t.after(() => fs.rm(dir, { recursive: true, force: true }));
      const location = path.join(dir, 'openapi.json');
      await fs.writeFile(
        location,
        JSON.stringify({
          openapi: version,
          info: { title: 'Test', version: '1' },
          paths: {
            '/items': {
              get: {
                responses: {
                  '200': {
                    description: 'ok',
                    content: {
                      'application/json': {
                        schema: { type: 'object', properties: { next: field } },
                        example: { next: null },
                      },
                    },
                  },
                },
              },
            },
          },
        }),
      );
      const extracted = await extractSpecification(
        { location, locator: location },
        createDefaultProviderRegistry(),
        async () => {
          throw new Error('unexpected network');
        },
        '2026-11-02T00:00:00Z',
      );
      assert.equal(extracted.operationCandidates.length, 1);
      const documented = extracted.operationCandidates[0].contract;
      const result = compare(documented, { next: null });
      const nullable = label !== 'non-nullable control';
      assert.equal(
        result.findings.some((f) => f.category === 'response-interface'),
        !nullable,
      );
      assert.equal(
        result.unknowns.some(
          (entry) =>
            typeof entry === 'object' &&
            entry.id === 'resolve-response-example-disagreement',
        ),
        !nullable,
      );
      const runtime = normalizeRuntimeEvidence(
        { runId: 'test', capturedAt: '2026-11-02T00:00:00Z' },
        [
          {
            contract: documented,
            observedShape: result.observedShape,
            executions: [result.execution],
            decisions: [],
          },
        ],
      );
      const groups = buildClaimGroups([
        ...extracted.evidence,
        ...runtime.evidence,
      ]);
      assert.equal(
        findSourceConflicts(groups).some((entry) =>
          entry.subjectId.endsWith('response-field:next:type'),
        ),
        !nullable,
      );
      const planning = projectPlanningContract(
        extracted.operationCandidates[0],
        groups,
        undefined,
        [...extracted.evidence, ...runtime.evidence],
      );
      assert.equal(
        planning.contract.response.fields[0].nullable,
        nullable ? true : undefined,
      );
      const typeGroup = groups.find((group) =>
        group.subject.id.endsWith('response-field:next:type'),
      );
      assert.ok(typeGroup);
      assert.equal(
        planning.unresolvedClaimGroupIds.includes(typeGroup.id),
        !nullable,
      );
      if (nullable) {
        const declaration = extracted.evidence.find((entry) =>
          entry.subject.id.endsWith('response-field:next:type'),
        );
        assert.ok(declaration);
        const conflicting = buildClaimGroups([
          ...extracted.evidence,
          ...runtime.evidence,
          {
            ...declaration,
            id: 'rival-type',
            source: { sourceId: 'non-nullable-source' },
          },
        ]);
        assert.ok(
          findSourceConflicts(conflicting).some(
            (entry) => entry.subjectId === declaration.subject.id,
          ),
        );
      }
      assert.ok(
        runtime.evidence.some((entry) => entry.value === 'null'),
        'raw null evidence is preserved',
      );
      assert.ok(
        compare(documented, { next: 42 }).findings.some(
          (f) => f.category === 'response-interface',
        ),
        'nullable does not admit unrelated types',
      );
    },
  );
}

test('root array paths resolve and round trip with either root spelling', () => {
  assert.equal(arrayItemPath('$'), '[]');
  for (const prefix of ['', '$']) {
    assert.deepEqual(
      resolveCanonicalValues(
        [{ status: 'OK' }, { status: 'OK' }],
        prefix + '[].status',
      ),
      ['OK', 'OK'],
    );
    assert.deepEqual(
      resolveCanonicalValues([[{ id: 1 }]], prefix + '[][].id'),
      [1],
    );
    assert.equal(
      serializePathSegments(pathSegments(prefix + '[][].id')),
      '[][].id',
    );
    assert.deepEqual(resolveCanonicalValues([], prefix + '[].status'), []);
  }
  const result = compare(
    contract([{ name: 'id', path: '[].id', type: 'integer' }]),
    [{ id: 1, extra: true }],
  );
  assert.deepEqual(
    result.observedShape.fields.map((field) => field.path).sort(),
    ['$', '[]', '[].extra', '[].id'],
  );
  assert.deepEqual(
    result.findings
      .filter((f) => f.category === 'undocumented-output')
      .map((f) => (f.details as { path: string }).path),
    ['[].extra'],
  );
});

test('array item types document items and retain mismatches and unknown item types', () => {
  for (const prefix of ['', '[].']) {
    const fields = [
      {
        name: 'tags',
        path: prefix + 'tags',
        type: 'array',
        itemsType: 'string',
      },
    ];
    const wrap = (tags: JsonValue[]) => (prefix ? [{ tags }] : { tags });
    const valid = compare(contract(fields), wrap(['a', 'b']));
    assert.deepEqual(valid.findings, []);
    const invalid = compare(contract(fields), wrap([1]));
    assert.ok(
      invalid.findings.some(
        (f) =>
          f.category === 'response-interface' &&
          (f.details as { path: string }).path === prefix + 'tags[]',
      ),
    );
    const unspecified = compare(
      contract([{ ...fields[0], itemsType: undefined }]),
      wrap(['a']),
    );
    assert.ok(
      unspecified.findings.some((f) => f.category === 'undocumented-output'),
    );
  }
  const nested = contract([
    { name: 'matrix', path: 'matrix', type: 'array', itemsType: 'array' },
    {
      name: 'item',
      path: 'matrix[]',
      type: 'array',
      itemsType: 'number',
      synthetic: true,
    },
  ]);
  assert.deepEqual(compare(nested, { matrix: [[1, 2]] }).findings, []);
  assert.ok(
    compare(nested, { matrix: [['bad']] }).findings.some(
      (f) => f.category === 'response-interface',
    ),
  );
  const objects = contract([
    { name: 'items', path: 'items', type: 'array', itemsType: 'object' },
    { name: 'id', path: 'items[].id', type: 'integer' },
  ]);
  assert.deepEqual(compare(objects, { items: [{ id: 1 }] }).findings, []);
});

test('name-based status discovery stays top-level; explicit paths resolve arrays conservatively', () => {
  const policy = {
    successValues: ['OK'],
    failureValues: ['ERROR'],
    fieldNames: ['status'],
  };
  const named = { successCriteria: { applicationStatus: policy } };
  assert.equal(
    evaluateExecution(named, {
      response: { status: 200, json: { nested: { status: 'OK' } } },
    }).acceptance?.result,
    'unknown',
  );
  assert.equal(
    evaluateExecution(named, {
      response: { status: 200, json: { status: 'OK' } },
    }).acceptance?.result,
    'accepted',
  );
  const explicit = {
    successCriteria: {
      applicationStatus: { ...policy, fieldPaths: ['[].status'] },
    },
  };
  for (const [body, expected] of [
    [[{ status: 'OK' }, { status: 'OK' }], 'accepted'],
    [[{ status: 'ERROR' }], 'rejected'],
    [[{ status: 'OK' }, { status: 'ERROR' }], 'unknown'],
    [[], 'unknown'],
  ] as const) {
    assert.equal(
      evaluateExecution(explicit, {
        response: { status: 200, json: body as unknown as JsonValue },
      }).acceptance?.result,
      expected,
    );
  }
});

test('CLI defaults ignore array/domain status fields and fieldPaths explicitly enables them', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'array-status-cli-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify([{ status: 'ERROR', tags: ['a'] }]));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const specification = path.join(dir, 'openapi.json');
  await fs.writeFile(
    specification,
    JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Array', version: '1' },
      servers: [{ url: origin }],
      paths: {
        '/items': {
          get: {
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          status: { type: 'string' },
                          tags: { type: 'array', items: { type: 'string' } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    }),
  );
  for (const explicit of [false, true]) {
    const outputDir = path.join(dir, explicit ? 'explicit' : 'default');
    const configPath = path.join(
      dir,
      explicit ? 'explicit.json' : 'default.json',
    );
    await fs.writeFile(
      configPath,
      JSON.stringify({
        apiBaseUrl: origin,
        outputDir,
        sources: [
          { id: 'api', kind: 'openapi/document', location: specification },
        ],
        acceptance: {
          applicationStatus: {
            fieldNames: ['status'],
            ...(explicit ? { fieldPaths: ['$[].status'] } : {}),
            successValues: ['OK'],
            failureValues: ['ERROR'],
          },
        },
        probe: { maxGeneratedPerEndpoint: 1 },
        request: { retries: 0, minIntervalMsPerHost: 0 },
      }),
    );
    await promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../src/cli.js', import.meta.url)),
        '--config',
        configPath,
      ],
      { timeout: 30000 },
    );
    const endpointDir = path.join(outputDir, 'endpoints', 'get-items');
    const evidenceDir = path.join(endpointDir, 'evidence');
    const files = await fs.readdir(evidenceDir);
    const executions = await Promise.all(
      files
        .filter((file) => file.endsWith('.json'))
        .map(async (file) =>
          JSON.parse(await fs.readFile(path.join(evidenceDir, file), 'utf8')),
        ),
    );
    const serialized = JSON.stringify(executions);
    assert.match(
      serialized,
      explicit ? /known-failure/ : /http-success-no-application-status/,
    );
  }
});
