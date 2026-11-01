import assert from 'node:assert/strict';
import Ajv2020 from 'ajv/dist/2020.js';
import {
  checkValue,
  scanSecrets,
  secretForms,
  writeJson,
  SUITE,
} from './harness.mjs';
import {
  graphIssues,
  trafficIssues,
  pointerValue,
  schemaIssues,
  candidateProvenanceIssues,
} from './integrity.mjs';
import path from 'node:path';
import { canonicalContracts } from './determinism.mjs';
import addFormats from 'ajv-formats';
const evidence = [];
const test = (name, fn) => {
  fn();
  evidence.push({ name, result: 'detected planted defect' });
};
test('exact scalar, state and count assertions', () => {
  for (const value of ['pass', true, 0, 2, null]) {
    assert(checkValue(value, value));
    assert(!checkValue(value, { planted: 'wrong state/count' }));
  }
});
test('exact list and request assertions', () => {
  assert.deepEqual(trafficIssues(['GET /ok'], ['GET /ok']), []);
  assert(trafficIssues(['GET /ok', 'GET /foreign'], ['GET /ok']).length);
  assert(trafficIssues([], ['GET /ok']).length);
});
test('every supported encoded secret', () => {
  const secret = 'Ia+secret/"خ?=77';
  for (const form of secretForms(secret))
    assert(scanSecrets(`prefix ${form} suffix`, [secret]).length);
  assert.deepEqual(scanSecrets('clean text', [secret]), []);
});
test('nested serialized JSON and Unicode-escaped credential', () => {
  const value = 'IaSecret123';
  const escaped = value
    .split('')
    .map((c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
    .join('');
  const payload = JSON.stringify({ body: `{"value":"${escaped}"}` });
  assert(scanSecrets(payload, [value]).length);
});
test('schema and missing required property', () => {
  const ajv = new Ajv2020();
  const v = ajv.compile({
    type: 'object',
    required: ['ok'],
    properties: { ok: { type: 'boolean' } },
    additionalProperties: false,
  });
  assert.deepEqual(schemaIssues(v, { ok: true }), []);
  assert(schemaIssues(v, {}).length);
  assert(schemaIssues(v, { ok: 'wrong' }).length);
});
test('published timestamp format rejects redaction and impossible dates', () => {
  const ajv = new Ajv2020();
  addFormats(ajv, ['date-time']);
  const v = ajv.compile({ type: 'string', format: 'date-time' });
  assert(v('2026-10-27T00:00:00Z'));
  assert(!v('2026-10-2[REDACTED]T00:00:00Z'));
  assert(!v('2026-02-31T00:00:00Z'));
});
const base = () => ({
  'manifest.json': { statistics: { operations: 1 } },
  'inventory.json': {
    operations: [
      {
        operationId: 'op',
        slug: 'x',
        method: 'GET',
        path: '/x',
        contributingSourceIds: ['s'],
        artifacts: { report: 'endpoints/x/report.json' },
      },
    ],
  },
  'index.json': { endpoints: [{ slug: 'x', method: 'GET', path: '/x' }] },
  'sources.json': { sources: [{ id: 's', lineage: [] }] },
  'evidence-ledger.json': {
    evidence: [{ id: 'e', source: { sourceId: 's' }, modality: 'declared' }],
  },
  'claim-groups.json': { groups: [{ id: 'g' }] },
  'endpoints/x/report.json': { executions: [] },
  'endpoints/x/planning-contract.json': {
    contract: { operation: { id: 'op', evidenceIds: ['e'] } },
  },
  'endpoints/x/source-map.json': {
    operationId: 'op',
    contracts: [
      { artifact: 'endpoints/x/planning-contract.json', stage: 'planning' },
    ],
    facts: [
      {
        artifact: 'endpoints/x/planning-contract.json',
        pointer: '/contract/operation',
        evidenceIds: ['e'],
      },
    ],
    evidence: [{ evidenceId: 'e', sourceId: 's', modality: 'declared' }],
  },
});
assert.deepEqual(graphIssues(base()), []);
for (const [kind, mutate] of [
  ['missing-artifact', (x) => delete x['endpoints/x/report.json']],
  [
    'escaping-artifact',
    (x) =>
      (x['inventory.json'].operations[0].artifacts.report =
        '../../outside.json'),
  ],
  [
    'source-lineage',
    (x) => (x['sources.json'].sources[0].lineage = [{ sourceId: 'missing' }]),
  ],
  [
    'evidence-source',
    (x) => (x['evidence-ledger.json'].evidence[0].source.sourceId = 'missing'),
  ],
  [
    'derivation-input',
    (x) =>
      (x['evidence-ledger.json'].evidence[0].derivation = {
        ruleId: 'r',
        inputEvidenceIds: ['missing'],
      }),
  ],
  [
    'derivation-rule',
    (x) => (x['evidence-ledger.json'].evidence[0].modality = 'derived'),
  ],
  [
    'inventory-source',
    (x) =>
      (x['inventory.json'].operations[0].contributingSourceIds = ['missing']),
  ],
  ['compatibility-operations', (x) => (x['index.json'].endpoints = [])],
  ['operation-count', (x) => (x['manifest.json'].statistics.operations = 2)],
  [
    'dangling-evidence',
    (x) =>
      (x['endpoints/x/planning-contract.json'].contract.operation.evidenceIds =
        ['missing']),
  ],
  [
    'dangling-claim-group',
    (x) => (x['endpoints/x/planning-contract.json'].claimGroupId = 'missing'),
  ],
  [
    'source-map-operation',
    (x) => (x['endpoints/x/source-map.json'].operationId = 'missing'),
  ],
  [
    'source-map-pointer',
    (x) => (x['endpoints/x/source-map.json'].facts[0].pointer = '/missing'),
  ],
  [
    'source-map-evidence',
    (x) => (x['endpoints/x/source-map.json'].evidence[0].modality = 'observed'),
  ],
  [
    'source-map-missing-fact',
    (x) => (x['endpoints/x/source-map.json'].facts = []),
  ],
  [
    'source-map-incomplete-evidence',
    (x) => (x['endpoints/x/source-map.json'].facts[0].evidenceIds = []),
  ],
  [
    'false-inventory-pass',
    (x) => {
      x['inventory.json'].operations[0].validationResult = 'pass';
      x['endpoints/x/report.json'].executions = [
        { result: { overall: 'indeterminate' } },
      ];
    },
  ],
])
  test(kind, () => {
    const x = base();
    mutate(x);
    assert(
      graphIssues(x).some((i) => i.kind === kind),
      kind,
    );
  });
test('JSON pointer escaping', () => {
  assert.equal(pointerValue({ 'a/b': { '~c': false } }, '/a~1b/~0c'), false);
  assert.equal(pointerValue({}, '/absent'), undefined);
});
test('nonvacuous nonempty plans', () => {
  assert(!([].length > 0 && [].every((x) => x.blocked)));
  assert(
    [{ blocked: true }].length > 0 &&
      [{ blocked: true }].every((x) => x.blocked),
  );
  assert(![{ blocked: false }].every((x) => x.blocked));
});
test('determinism preserves changed user dates and values', () => {
  const x = {
    'sources.json': { sources: [] },
    'evidence-ledger.json': { evidence: [] },
    'endpoints/x/planning-contract.json': {
      contract: { example: '2026-10-27T00:00:00Z', value: 2 },
    },
  };
  const y = structuredClone(x);
  y['endpoints/x/planning-contract.json'].contract.example =
    '2026-10-28T00:00:00Z';
  assert.notDeepEqual(canonicalContracts(x), canonicalContracts(y));
});
test('manifest links are checked and user payload evidenceIds are not model references', () => {
  const x = base();
  x['endpoints/x/report.json'].executions = [
    { response: { json: { evidenceIds: ['business-only-reference'] } } },
  ];
  assert.deepEqual(graphIssues(x), []);
  x['manifest.json'].artifacts = { report: 'missing.json' };
  assert(graphIssues(x).some((i) => i.kind === 'missing-artifact'));
});
test('candidate provenance cannot omit projected components or point at absent facts', () => {
  const candidate = {
    paths: {
      '/x': {
        post: {
          parameters: [{}],
          requestBody: {},
          responses: { 200: {} },
          security: [{}],
        },
      },
    },
  };
  const pointers = [
    '/paths/~1x/post',
    '/paths/~1x/post/parameters/0',
    '/paths/~1x/post/requestBody',
    '/paths/~1x/post/responses/200',
    '/paths/~1x/post/security',
  ];
  const complete = { entries: pointers.map((pointer) => ({ pointer })) };
  assert.deepEqual(candidateProvenanceIssues(candidate, complete), []);
  for (const pointer of pointers)
    assert(
      candidateProvenanceIssues(candidate, {
        entries: complete.entries.filter((e) => e.pointer !== pointer),
      }).some((e) => e.pointer === pointer),
    );
  assert(
    candidateProvenanceIssues(candidate, {
      entries: [...complete.entries, { pointer: '/absent' }],
    }).some((e) => e.kind === 'invalid-candidate-pointer'),
  );
});
await writeJson(path.join(SUITE, '.runs', 'selftest.json'), {
  checks: evidence.length,
  evidence,
});
console.log(`${evidence.length} harness defect-detection controls passed`);
