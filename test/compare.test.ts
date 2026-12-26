import test from 'node:test';
import assert from 'node:assert/strict';
import { compareEvidence } from '../src/compare.js';
import {
  aggregateDocumentedResponseShape,
  aggregateObservedShape,
} from '../src/observe.js';
import { evaluateExecution } from '../src/contract-result.js';
import { extractPreparedDocumentationPage } from '../src/extract.js';
import type {
  DocumentationContract,
  Execution,
  JsonValue,
  ResponseField,
  ResponseShape,
  StructuralComparison,
} from '../src/types.js';

function withValidation(
  contract: DocumentationContract,
  execution: Execution,
): Execution {
  return { ...execution, validation: evaluateExecution(contract, execution) };
}

test('flags optional parameter that runtime requires', () => {
  const contract: DocumentationContract = {
    endpoint: { method: 'GET', path: '/x' },
    parameters: [{ name: 'foo', required: false, location: 'query' }],
    sampleRequests: [{}],
    sampleResponses: [],
    source: {},
  };
  const executions = [
    withValidation(contract, {
      id: 'documented-example-1',
      rule: 'documented-example',
      expectedAcceptance: 'accepted',
      response: { status: 200, ok: true },
    }),
    withValidation(contract, {
      id: 'omit-foo',
      rule: 'optional-omission',
      expectedAcceptance: 'accepted',
      expectation: { parameter: 'foo' },
      response: { status: 400, ok: false },
    }),
  ];
  const result = compareEvidence({
    contract,
    postmanMatches: [],
    postmanAvailable: false,
    executions,
    observedShape: {
      successfulJsonExecutions: 0,
      fields: [],
      perExecution: {},
    },
    documentedShape: {
      sampleCount: 0,
      fields: [],
      completeness: 'unavailable',
    },
  });
  const finding = result.findings.find(
    (f) => f.category === 'required-optional',
  );
  assert.equal(finding?.id, 'optional-conflict-foo');
  assert.equal(finding?.severity, 'high');
  assert.equal(
    finding?.summary,
    'foo is documented optional, but omission was not accepted.',
  );
});

test('suppresses undocumented-output when documented response extraction is partial', () => {
  const contract: DocumentationContract = {
    endpoint: { method: 'GET', path: '/x' },
    parameters: [],
    sampleRequests: [{}],
    sampleResponses: [],
    source: {},
  };
  const executions = [
    withValidation(contract, {
      id: 'documented-example-1',
      rule: 'documented-example',
      expectedAcceptance: 'accepted',
      response: { status: 200, json: { known: 1, extra: 2 } },
    }),
  ];
  const result = compareEvidence({
    contract,
    postmanMatches: [],
    postmanAvailable: false,
    executions,
    observedShape: {
      successfulJsonExecutions: 1,
      fields: [
        { path: '$', types: ['object'], observedIn: 1, totalExecutions: 1 },
        {
          path: 'known',
          types: ['integer'],
          observedIn: 1,
          totalExecutions: 1,
        },
        {
          path: 'extra',
          types: ['integer'],
          observedIn: 1,
          totalExecutions: 1,
        },
      ],
      perExecution: {},
    },
    documentedShape: {
      fields: [{ path: 'known', types: ['integer'] }],
      completeness: 'partial',
    },
  });
  assert.ok(!result.findings.some((f) => f.category === 'undocumented-output'));
  assert.ok(
    result.unknowns.some((x) => typeof x === 'string' && /suppressed/i.test(x)),
  );
});

test('does not report array container/item type conflicts when canonical paths are normalized', () => {
  const contract: DocumentationContract = {
    endpoint: { method: 'GET', path: '/x' },
    parameters: [],
    sampleRequests: [{}],
    sampleResponses: [],
    source: {},
  };
  const executions = [
    withValidation(contract, {
      id: 'documented-example-1',
      rule: 'documented-example',
      expectedAcceptance: 'accepted',
      response: {
        status: 200,
        json: { items: [{ groups: [{ details: [{}] }] }] },
      },
    }),
  ];
  const documentedShape = {
    completeness: 'complete',
    fields: [
      { path: 'items', types: ['array'] },
      { path: 'items[]', types: ['object'] },
      { path: 'items[].groups', types: ['array'] },
      { path: 'items[].groups[]', types: ['object'] },
      { path: 'items[].groups[].details', types: ['array'] },
      { path: 'items[].groups[].details[]', types: ['object'] },
    ],
  };
  const observedShape = {
    successfulJsonExecutions: 1,
    perExecution: {},
    fields: documentedShape.fields.map((f) => ({
      ...f,
      observedIn: 1,
      totalExecutions: 1,
    })),
  };
  const result = compareEvidence({
    contract,
    postmanMatches: [],
    postmanAvailable: false,
    executions,
    observedShape,
    documentedShape,
  });
  assert.ok(!result.findings.some((f) => f.category === 'response-interface'));
});

test('treats observed integers as compatible with documented numbers', () => {
  const contract: DocumentationContract = {
    endpoint: { method: 'GET', path: '/x' },
    parameters: [],
    sampleRequests: [{}],
    sampleResponses: [],
    source: {},
  };
  const executions = [
    withValidation(contract, {
      id: 'documented-example-1',
      rule: 'documented-example',
      expectedAcceptance: 'accepted',
      response: { status: 200, json: { score: 12 } },
    }),
  ];
  const result = compareEvidence({
    contract,
    postmanMatches: [],
    postmanAvailable: false,
    executions,
    observedShape: {
      successfulJsonExecutions: 1,
      fields: [
        {
          path: 'score',
          types: ['integer'],
          observedIn: 1,
          totalExecutions: 1,
        },
      ],
      perExecution: {},
    },
    documentedShape: {
      fields: [{ path: 'score', types: ['number'] }],
      completeness: 'complete',
    },
  });
  assert.ok(!result.findings.some((f) => f.category === 'response-interface'));
});

test('still rejects observed decimals for documented integers', () => {
  const contract: DocumentationContract = {
    endpoint: { method: 'GET', path: '/x' },
    parameters: [],
    sampleRequests: [{}],
    sampleResponses: [],
    source: {},
  };
  const executions = [
    withValidation(contract, {
      id: 'documented-example-1',
      rule: 'documented-example',
      expectedAcceptance: 'accepted',
      response: { status: 200, json: { count: 1.5 } },
    }),
  ];
  const result = compareEvidence({
    contract,
    postmanMatches: [],
    postmanAvailable: false,
    executions,
    observedShape: {
      successfulJsonExecutions: 1,
      fields: [
        { path: 'count', types: ['number'], observedIn: 1, totalExecutions: 1 },
      ],
      perExecution: {},
    },
    documentedShape: {
      fields: [{ path: 'count', types: ['integer'] }],
      completeness: 'complete',
    },
  });
  const finding = result.findings.find(
    (f) => f.category === 'response-interface',
  );
  assert.ok(finding);
  assert.equal(finding.id, 'response-type-count');
  assert.equal(finding.severity, 'medium');
  assert.equal((finding.details as { path: string }).path, 'count');
});

test('describes an accepted invalid enum request without claiming the value was honored', () => {
  const contract: DocumentationContract = {
    endpoint: { method: 'GET', path: '/x' },
    parameters: [{ name: 'mode', location: 'query', allowedValues: ['basic'] }],
    sampleRequests: [{}],
    sampleResponses: [],
    source: {},
  };
  const executions = [
    withValidation(contract, {
      id: 'documented-example-1',
      rule: 'documented-example',
      expectedAcceptance: 'accepted',
      response: { status: 200, json: { result: 1 } },
    }),
    withValidation(contract, {
      id: 'invalid-enum-mode',
      rule: 'invalid-enum',
      expectedAcceptance: 'rejected',
      expectation: {
        parameter: 'mode',
        value: '__DOC_VALIDATOR_INVALID_ENUM__',
      },
      response: { status: 200, json: { result: 1 } },
      structuralComparison: {
        completed: true,
        sameStructure: true,
        addedPaths: [],
        removedPaths: [],
        typeChanges: [],
        arrayLengthChanges: [],
        changedValuePaths: [],
      },
    }),
  ];
  const result = compareEvidence({
    contract,
    postmanMatches: [],
    postmanAvailable: false,
    executions,
    observedShape: {
      successfulJsonExecutions: 2,
      fields: [],
      perExecution: {},
    },
    documentedShape: { fields: [], completeness: 'unavailable' },
  });
  const finding = result.findings.find((f) => f.category === 'enum-validation');
  assert.equal(
    finding.summary,
    'Request containing a value outside the documented enum was not rejected.',
  );
  assert.deepEqual(finding.details, {
    parameter: 'mode',
    probeValue: '__DOC_VALIDATOR_INVALID_ENUM__',
    requestAccepted: true,
    behaviorRelativeToBaseline: 'identical',
    interpretation: 'unknown',
  });
});

test('turns Postman enum disagreement into a structured human decision', () => {
  const contract: DocumentationContract = {
    endpoint: { method: 'GET', path: '/x' },
    parameters: [
      {
        name: 'format',
        location: 'query',
        allowedValues: ['json', 'csv', '0', '1'],
      },
    ],
    sampleRequests: [{}],
    sampleResponses: [],
    source: {},
  };
  const result = compareEvidence({
    contract,
    postmanMatches: [
      {
        parameters: [
          {
            name: 'format',
            example: 'json',
            allowedValues: ['json', 'csv', 'xml', 'yaml', 'text'],
          },
        ],
      },
    ],
    postmanAvailable: true,
    executions: [],
    observedShape: {
      successfulJsonExecutions: 0,
      fields: [],
      perExecution: {},
    },
    documentedShape: { fields: [], completeness: 'unavailable' },
  });
  assert.ok(
    result.unknowns.some(
      (item) =>
        typeof item !== 'string' &&
        item.question ===
          'Which format values belong to the public contract?' &&
        item.resolution === null &&
        !Array.isArray(item.evidence) &&
        item.evidence?.documentation instanceof Array &&
        item.evidence.documentation.includes('0') &&
        item.evidence.postman instanceof Array &&
        item.evidence.postman.includes('xml'),
    ),
  );
});

test('compares comma-serialized Postman array enums item by item', () => {
  const contract: DocumentationContract = {
    endpoint: { method: 'GET', path: '/x' },
    parameters: [
      {
        name: 'category_ids',
        location: 'query',
        type: 'array',
        allowedValues: ['121', '120'],
      },
    ],
    sampleRequests: [{}],
    sampleResponses: [],
    source: {},
  };
  const result = compareEvidence({
    contract,
    postmanMatches: [
      { parameters: [{ name: 'category_ids', example: '121, 120' }] },
    ],
    postmanAvailable: true,
    executions: [],
    observedShape: {
      successfulJsonExecutions: 0,
      fields: [],
      perExecution: {},
    },
    documentedShape: { fields: [], completeness: 'unavailable' },
  });
  assert.ok(
    !result.findings.some(
      (finding) => finding.id === 'postman-enum-difference-category_ids',
    ),
  );
  assert.ok(
    !result.unknowns.some(
      (item) =>
        typeof item !== 'string' &&
        item.id === 'resolve-postman-enum-category_ids',
    ),
  );
});

test('does not report nested matrix array type mismatches', () => {
  const contract: DocumentationContract = {
    endpoint: { method: 'GET', path: '/matrix' },
    parameters: [],
    sampleRequests: [{}],
    sampleResponses: [],
    source: {},
  };
  const fields = [
    { path: 'scores', types: ['array'] },
    { path: 'scores[]', types: ['array'] },
    { path: 'scores[][]', types: ['number'] },
  ];
  const result = compareEvidence({
    contract,
    postmanMatches: [],
    postmanAvailable: false,
    executions: [],
    documentedShape: { completeness: 'complete', fields },
    observedShape: {
      successfulJsonExecutions: 1,
      fields: fields.map((field) => ({
        ...field,
        observedIn: 1,
        totalExecutions: 1,
      })),
      perExecution: {},
    },
  });
  assert.ok(
    !result.findings.some(
      (finding) => finding.category === 'response-interface',
    ),
  );
  assert.ok(
    !result.findings.some(
      (finding) => finding.category === 'undocumented-output',
    ),
  );
});

const completeFields: ResponseField[] = [
  { name: 'status', path: 'status', type: 'string' },
  { name: 'items', path: 'items', type: 'array' },
  { name: 'id', path: 'items[].id', type: 'integer' },
  { name: 'name', path: 'items[].name', type: 'string' },
];
const completeResponses = {
  responses: { status: 'complete' },
} as DocumentationContract['sourceCompleteness'];

function compareResponse(
  sampleResponses: Array<{ value: JsonValue }>,
  observed: JsonValue,
  fields = completeFields,
  sourceCompleteness = completeResponses,
) {
  const contract: DocumentationContract = {
    endpoint: { method: 'GET', path: '/x' },
    parameters: [],
    sampleRequests: [{}],
    sampleResponses:
      sampleResponses as DocumentationContract['sampleResponses'],
    documentedResponseFields: fields,
    sourceCompleteness,
    source: {},
  };
  const executions = [
    withValidation(contract, {
      id: 'documented-example-1',
      rule: 'documented-example',
      expectedAcceptance: 'accepted',
      response: { status: 200, json: observed },
    }),
  ];
  const documentedShape = aggregateDocumentedResponseShape(
    contract.sampleResponses,
    fields,
    sourceCompleteness,
  );
  return {
    documentedShape,
    ...compareEvidence({
      contract,
      postmanMatches: [],
      postmanAvailable: false,
      executions,
      observedShape: aggregateObservedShape(executions, contract),
      documentedShape,
    }),
  };
}

const exampleBody = { status: 'OK', items: [{ id: 1, name: 'alpha' }] };
const undocumentedIds = (result: {
  findings: Array<{ category: string; details?: unknown }>;
}) =>
  result.findings
    .filter((f) => f.category === 'undocumented-output')
    .map((f) => (f.details as { path: string }).path)
    .sort();

test('a JSON example never weakens comparison against complete response-field definitions', () => {
  const observed = { ...exampleBody, extra: 'surprise' };
  const without = compareResponse([], observed);
  const withExample = compareResponse([{ value: exampleBody }], observed);
  assert.deepEqual(undocumentedIds(without), ['extra']);
  assert.deepEqual(undocumentedIds(withExample), ['extra']);
  assert.equal(withExample.documentedShape.completeness, 'complete');
  assert.equal(
    withExample.documentedShape.source,
    'documented-response-fields',
  );
  assert.ok(
    !withExample.unknowns.some(
      (x) => typeof x === 'string' && /suppressed/i.test(x),
    ),
  );
  assert.ok(
    !withExample.unknowns.some(
      (x) =>
        typeof x === 'object' &&
        x.id === 'resolve-response-example-disagreement',
    ),
  );
});

test('documented contents imply their containers, so items[] is not undocumented output', () => {
  const result = compareResponse([], exampleBody);
  assert.deepEqual(undocumentedIds(result), []);
});

test('a missing documented field is still a type-check gap, not hidden by an example', () => {
  const result = compareResponse([{ value: exampleBody }], {
    status: 1,
    items: [{ id: 1, name: 'alpha' }],
  });
  assert.ok(
    result.findings.some(
      (f) =>
        f.category === 'response-interface' &&
        (f.details as { path: string }).path === 'status',
    ),
  );
});

test('an example that disagrees with complete field definitions becomes a decision, not a schema change', () => {
  const result = compareResponse(
    [
      {
        value: {
          status: 'OK',
          items: [{ id: 'one', name: 'alpha' }],
          hint: 'x',
        },
      },
    ],
    exampleBody,
  );
  const decision = result.unknowns.find(
    (x) =>
      typeof x === 'object' && x.id === 'resolve-response-example-disagreement',
  ) as unknown as {
    evidence: {
      exampleOnlyPaths: string[];
      typeDisagreements: Array<{ path: string }>;
    };
  };
  assert.ok(decision);
  assert.deepEqual(decision.evidence.exampleOnlyPaths, ['hint']);
  assert.deepEqual(
    decision.evidence.typeDisagreements.map((d) => d.path),
    ['items[].id'],
  );
  assert.ok(!result.documentedShape.fields.some((f) => f.path === 'hint'));
});

test('incomplete field definitions with an example keep undocumented-output suppressed', () => {
  const partial = {
    responses: { status: 'partial' },
  } as DocumentationContract['sourceCompleteness'];
  const result = compareResponse(
    [{ value: exampleBody }],
    { ...exampleBody, extra: 1 },
    completeFields,
    partial,
  );
  assert.deepEqual(undocumentedIds(result), []);
  assert.ok(
    result.unknowns.some((x) => typeof x === 'string' && /suppressed/i.test(x)),
  );
});

const bareContract: DocumentationContract = {
  endpoint: { method: 'GET', path: '/x' },
  parameters: [],
  sampleRequests: [{}],
  sampleResponses: [],
  source: {},
};
const noObservedShape: ResponseShape = {
  successfulJsonExecutions: 0,
  fields: [],
  perExecution: {},
};
const noDocumentedShape: ResponseShape = {
  fields: [],
  completeness: 'unavailable',
};

// compareEvidence reads only the verdicts, so these tests set them directly.
function judged(
  id: string,
  rule: string | undefined,
  acceptance: string,
  extra: Partial<Execution> = {},
  expectation = 'confirmed',
  reason?: string,
): Execution {
  return {
    id,
    rule,
    response: { status: 200 },
    validation: {
      acceptance: { result: acceptance, reason },
      expectation: { result: expectation },
    },
    ...extra,
  };
}

function compareRuns(
  executions: Execution[],
  overrides: Partial<Parameters<typeof compareEvidence>[0]> = {},
) {
  return compareEvidence({
    contract: bareContract,
    postmanMatches: [],
    postmanAvailable: false,
    executions,
    observedShape: noObservedShape,
    documentedShape: noDocumentedShape,
    ...overrides,
  });
}

const acceptedBaseline = judged(
  'documented-example-1',
  'documented-example',
  'accepted',
);

test('a baseline answering 404 or 405 reports the documented path and method as unreachable', () => {
  for (const status of [404, 405]) {
    const result = compareRuns([
      judged('documented-example-1', 'documented-example', 'rejected', {
        response: { status },
      }),
    ]);
    assert.deepEqual(result.findings, [
      {
        id: 'path-method-unreachable',
        severity: 'high',
        category: 'path-method',
        summary: `The documented GET /x returned HTTP ${status}.`,
        evidenceClass: 'observed',
        evidence: ['documented-example-1'],
        details: undefined,
      },
    ]);
  }
});

test('a rejected baseline reports the published example and suppresses probe conflicts', () => {
  const probe = judged(
    'omit-foo',
    'optional-omission',
    'rejected',
    { expectation: { parameter: 'foo' } },
    'contradicted',
  );
  const withReason = compareRuns([
    judged(
      'documented-example-1',
      'documented-example',
      'rejected',
      { response: { status: 400 } },
      'contradicted',
      'HTTP 400 is a client error.',
    ),
    probe,
  ]);
  assert.deepEqual(withReason.findings, [
    {
      id: 'published-example-failed',
      severity: 'high',
      category: 'example-validity',
      summary: 'HTTP 400 is a client error.',
      evidenceClass: 'observed',
      evidence: ['documented-example-1'],
      details: undefined,
    },
  ]);
  const withoutReason = compareRuns([
    judged('documented-example-1', 'documented-example', 'rejected', {
      response: { status: 400 },
    }),
  ]);
  assert.equal(
    withoutReason.findings[0].summary,
    'The published example was rejected according to the documented generic success contract.',
  );
});

test('an indeterminate baseline becomes an unknown, not a finding', () => {
  const withReason = compareRuns([
    judged(
      'documented-example-1',
      'documented-example',
      'unknown',
      {},
      'not-tested',
      'No status field.',
    ),
  ]);
  assert.deepEqual(withReason.findings, []);
  assert.deepEqual(withReason.unknowns, [
    'Published example acceptance was indeterminate: No status field.',
    'No documented response shape was parsed from the documentation page.',
    'No Postman collection was supplied, so source comparison against Postman was not performed.',
  ]);
  const withoutReason = compareRuns([
    judged('documented-example-1', 'documented-example', 'unknown'),
  ]);
  assert.equal(
    withoutReason.unknowns[0],
    'Published example acceptance was indeterminate: application acceptance could not be classified.',
  );
});

test('a reproducible gateway failure tied to one documented value remains actionable', () => {
  const failed = judged(
    'documented-example-1',
    'documented-example',
    'unknown',
    {
      request: {
        method: 'GET',
        url: 'https://api.example.test/x?country=us',
      },
      response: { status: 502 },
      attempts: [{ status: 502 }, { status: 502 }],
    },
    'not-tested',
    'HTTP 502 indicates an upstream gateway or infrastructure failure.',
  );
  failed.validation!.acceptance!.classification = 'upstream-unavailable';
  const accepted = judged('enum-country-us', 'documented-enum', 'accepted', {
    request: {
      method: 'GET',
      url: 'https://api.example.test/x?country=US',
    },
    expectation: { parameter: 'country', value: 'US' },
  });

  const result = compareRuns([failed, accepted]);

  assert.deepEqual(result.findings[0], {
    id: 'published-example-upstream-failed-country',
    severity: 'high',
    category: 'example-validity',
    summary:
      'The published value country=us repeatedly returned HTTP 502 while country=US succeeded.',
    evidenceClass: 'observed',
    evidence: ['documented-example-1', 'enum-country-us'],
    details: {
      classification: 'upstream-unavailable',
      parameter: 'country',
      documentedValue: 'us',
      acceptedValue: 'US',
      httpStatus: 502,
    },
  });
});

test('skipped executions produce no findings and count as no runtime evidence', () => {
  const skipped = { response: { status: 0, skipped: true } };
  const result = compareRuns([
    judged('documented-example-1', 'documented-example', 'rejected', skipped),
    judged(
      'omit-foo',
      'optional-omission',
      'rejected',
      {
        ...skipped,
        expectation: { parameter: 'foo' },
        semanticValidation: {
          assertions: [{ id: 'a1', result: 'contradicted' }],
        },
      },
      'contradicted',
    ),
  ]);
  assert.deepEqual(result.findings, []);
  assert.ok(result.unknowns.includes('No runtime evidence was collected.'));
  const live = compareRuns([acceptedBaseline]);
  assert.ok(!live.unknowns.includes('No runtime evidence was collected.'));
});

test('each contradicted probe rule reports its own finding after an accepted baseline', () => {
  const probes = [
    judged(
      'omit-key',
      'required-omission',
      'accepted',
      { expectedAcceptance: 'rejected', expectation: { parameter: 'key' } },
      'contradicted',
      'HTTP 200',
    ),
    judged(
      'enum-mode-fast',
      'documented-enum',
      'rejected',
      {
        expectedAcceptance: 'accepted',
        expectation: { parameter: 'mode', value: 'fast' },
      },
      'contradicted',
    ),
    judged(
      'limit-max',
      'documented-boundary',
      'rejected',
      {
        expectedAcceptance: 'accepted',
        expectation: { parameter: 'limit', value: 100, bound: 'maximum' },
      },
      'contradicted',
    ),
    judged(
      'verbose-true',
      'boolean-toggle',
      'rejected',
      {
        expectedAcceptance: 'accepted',
        expectation: { parameter: 'verbose', value: true },
      },
      'contradicted',
    ),
    judged(
      'custom',
      'custom-rule',
      'rejected',
      { expectation: { parameter: 'x' } },
      'contradicted',
    ),
    judged('omit-other', 'required-omission', 'rejected', {
      expectation: { parameter: 'other' },
    }),
  ];
  const result = compareRuns([acceptedBaseline, ...probes]);
  const observed = (
    id: string,
    parameter: string,
    value: JsonValue | undefined,
    expectedAcceptance: string,
    observedAcceptance: string,
    reason?: string,
  ) => ({
    evidenceClass: 'observed',
    evidence: [id],
    details: {
      parameter,
      value,
      expectedAcceptance,
      observedAcceptance,
      reason,
    },
  });
  assert.deepEqual(result.findings, [
    {
      id: 'required-conflict-key',
      severity: 'medium',
      category: 'required-optional',
      summary: 'key is documented required, but omission was accepted.',
      ...observed(
        'omit-key',
        'key',
        undefined,
        'rejected',
        'accepted',
        'HTTP 200',
      ),
    },
    {
      id: 'enum-conflict-mode-fast',
      severity: 'high',
      category: 'enum-default',
      summary: 'Documented enum value mode=fast was not accepted.',
      ...observed('enum-mode-fast', 'mode', 'fast', 'accepted', 'rejected'),
    },
    {
      id: 'bound-conflict-limit-maximum',
      severity: 'medium',
      category: 'limits',
      summary: 'Documented maximum value 100 for limit was not accepted.',
      ...observed('limit-max', 'limit', 100, 'accepted', 'rejected'),
    },
    {
      id: 'boolean-conflict-verbose-true',
      severity: 'medium',
      category: 'parameter-acceptance',
      summary: 'Documented boolean value verbose=true was not accepted.',
      ...observed('verbose-true', 'verbose', true, 'accepted', 'rejected'),
    },
  ]);
});

test('an accepted invalid enum probe compares its response with the baseline', () => {
  const probe = (
    id: string,
    acceptance: string,
    structuralComparison?: Execution['structuralComparison'],
  ) =>
    judged(
      id,
      'invalid-enum',
      acceptance,
      {
        expectation: { parameter: 'mode', value: 'bogus' },
        structuralComparison,
      },
      'contradicted',
    );
  const same: StructuralComparison = {
    completed: true,
    sameStructure: true,
    arrayLengthChanges: [],
    changedValuePaths: [],
  };
  const result = compareRuns([
    acceptedBaseline,
    probe('p-none', 'unknown'),
    probe('p-incomplete', 'accepted', { ...same, completed: false }),
    probe('p-shape', 'accepted', { ...same, sameStructure: false }),
    probe('p-length', 'accepted', {
      ...same,
      arrayLengthChanges: [{ path: 'items' }],
    }),
    probe('p-value', 'accepted', {
      ...same,
      changedValuePaths: [{ path: 'a', baseline: [1], probe: [2] }],
    }),
    probe('p-same', 'accepted', same),
  ]);
  assert.deepEqual(result.findings[0], {
    id: 'invalid-enum-accepted-mode-p-none',
    severity: 'info',
    category: 'enum-validation',
    summary:
      'Request containing a value outside the documented enum was not rejected.',
    evidenceClass: 'observed',
    evidence: ['p-none'],
    details: {
      parameter: 'mode',
      probeValue: 'bogus',
      requestAccepted: false,
      behaviorRelativeToBaseline: 'unavailable',
      interpretation: 'unknown',
    },
  });
  assert.deepEqual(
    result.findings.map((f) => {
      const details = f.details as {
        requestAccepted: boolean;
        behaviorRelativeToBaseline: string;
      };
      return [details.requestAccepted, details.behaviorRelativeToBaseline];
    }),
    [
      [false, 'unavailable'],
      [true, 'unavailable'],
      [true, 'different'],
      [true, 'different'],
      [true, 'different'],
      [true, 'identical'],
    ],
  );
});

test('only contradicted semantic assertions become findings', () => {
  const contradicted = {
    id: 'a1',
    operation: 'equals',
    result: 'contradicted',
  };
  const unnamed = { operation: 'exists', result: 'contradicted' };
  const result = compareRuns([
    judged('documented-example-1', 'documented-example', 'accepted', {
      semanticValidation: {
        assertions: [
          contradicted,
          unnamed,
          { id: 'a3', operation: 'exists', result: 'confirmed' },
        ],
      },
    }),
  ]);
  const summary =
    'An explicit machine-readable documented assertion was contradicted by documented-example-1.';
  assert.deepEqual(result.findings, [
    {
      id: 'semantic-a1-documented-example-1',
      severity: 'medium',
      category: 'documented-semantic-assertion',
      summary,
      evidenceClass: 'observed',
      evidence: ['documented-example-1', 'a1'],
      details: contradicted,
    },
    {
      id: 'semantic-exists-documented-example-1',
      severity: 'medium',
      category: 'documented-semantic-assertion',
      summary,
      evidenceClass: 'observed',
      evidence: ['documented-example-1'],
      details: unnamed,
    },
  ]);
});

test('a response type conflict cites up to three accepted JSON executions', () => {
  const json = { response: { status: 200, json: {} } };
  const executions = [
    judged('rejected-json', undefined, 'rejected', json),
    judged('accepted-no-json', undefined, 'accepted'),
    judged('e1', undefined, 'accepted', json),
    judged('e2', undefined, 'accepted', json),
    judged('e3', undefined, 'accepted', json),
    judged('e4', undefined, 'accepted', json),
  ];
  const observed = (path: string, types: string[]) => ({
    path,
    types,
    observedIn: 1,
    totalExecutions: 1,
  });
  const shapes = {
    documentedShape: {
      completeness: 'partial',
      fields: [
        { path: 'items[].id', types: ['integer'] },
        { path: 'untyped', types: [] },
        { path: 'absent', types: ['string'] },
      ],
    },
    observedShape: {
      successfulJsonExecutions: 4,
      perExecution: {},
      fields: [
        observed('items[].id', ['string', 'integer']),
        observed('untyped', ['integer']),
      ],
    },
  };
  const result = compareRuns(executions, shapes);
  assert.deepEqual(result.findings, [
    {
      id: 'response-type-items-id',
      severity: 'medium',
      category: 'response-interface',
      summary:
        'Documented and observed primitive types disagree at canonical path items[].id.',
      evidenceClass: 'observed',
      evidence: ['documented-response-structure', 'e1', 'e2', 'e3'],
      details: {
        path: 'items[].id',
        documentedTypes: ['integer'],
        observedTypes: ['string', 'integer'],
      },
    },
  ]);
  const noJson = compareRuns(executions, {
    ...shapes,
    observedShape: { ...shapes.observedShape, successfulJsonExecutions: 0 },
  });
  assert.deepEqual(noJson.findings, []);
  assert.ok(
    !noJson.unknowns.some((x) => typeof x === 'string' && /suppressed/.test(x)),
  );
});

test('undocumented output requires a field in every accepted JSON response', () => {
  const json = { response: { status: 200, json: {} } };
  const executions = [
    judged('documented-example-1', 'documented-example', 'accepted', json),
    judged('e2', undefined, 'accepted', json),
    judged('e3', undefined, 'rejected', json),
  ];
  const field = (
    path: string,
    observedIn: number,
    totalExecutions = 2,
    types = ['string'],
  ) => ({ path, types, observedIn, totalExecutions });
  const result = compareRuns(executions, {
    documentedShape: {
      completeness: 'complete',
      fields: [{ path: 'id', types: ['string'] }],
    },
    observedShape: {
      successfulJsonExecutions: 2,
      perExecution: {},
      fields: [
        field('$', 2, 2, ['object']),
        field('id', 2),
        field('meta.tag', 2),
        field('flaky', 1),
        field('never', 0, 0),
      ],
    },
  });
  assert.deepEqual(result.findings, [
    {
      id: 'candidate-undocumented-meta-tag',
      severity: 'info',
      category: 'undocumented-output',
      summary:
        'meta.tag appeared in every accepted observed JSON response but was absent from the completely parsed documented response structure.',
      evidenceClass: 'inferred',
      evidence: ['documented-example-1', 'e2'],
      details: { path: 'meta.tag', types: ['string'], observedIn: 2 },
    },
  ]);
  const many = compareRuns(executions, {
    documentedShape: { completeness: 'complete', fields: [field('id', 1)] },
    observedShape: {
      successfulJsonExecutions: 1,
      perExecution: {},
      fields: Array.from({ length: 25 }, (_, i) => field(`f${i}`, 1, 1)),
    },
  });
  assert.equal(many.findings.length, 20);
});

test('Postman query parameters and enum values are compared with the documentation', () => {
  const contract: DocumentationContract = {
    ...bareContract,
    parameters: [
      {
        name: 'mode',
        location: 'query',
        required: true,
        allowedValues: ['a', 'b'],
      },
      { name: 'page', location: 'query', required: false },
      { name: 'size', location: 'query', required: true, allowedValues: [1] },
      { name: 'token', location: 'header', required: true },
    ],
  };
  const result = compareRuns([], {
    contract,
    postmanAvailable: true,
    postmanMatches: [
      {
        parameters: [
          { name: 'mode', example: 'c' },
          { name: 'size', example: '1' },
          { name: 'extra', example: 'x' },
        ],
      },
    ],
  });
  assert.deepEqual(result.findings, [
    {
      id: 'postman-parameter-difference',
      severity: 'info',
      category: 'source-conflict',
      summary:
        'Documentation and matching Postman requests expose different query-parameter sets.',
      evidenceClass: 'unknown',
      evidence: ['documentation', 'postman'],
      details: { onlyInPostman: ['extra'], onlyInDocumentation: ['page'] },
    },
    {
      id: 'postman-enum-difference-mode',
      severity: 'info',
      category: 'source-conflict',
      summary:
        'Postman contains values for mode that are outside the documented enum.',
      evidenceClass: 'unknown',
      evidence: ['documentation', 'postman'],
      details: {
        parameter: 'mode',
        documentedValues: ['a', 'b'],
        postmanObservedValues: ['c'],
        postmanOnlyValues: ['c'],
      },
    },
  ]);
  assert.deepEqual(result.unknowns, [
    {
      id: 'resolve-postman-enum-mode',
      question: 'Which mode values belong to the public contract?',
      evidence: { documentation: ['a', 'b'], postman: ['c'] },
      resolution: null,
    },
    'No documented response shape was parsed from the documentation page.',
    'No runtime evidence was collected.',
  ]);
  const matching = compareRuns([], {
    contract,
    postmanAvailable: true,
    postmanMatches: [
      {
        parameters: [
          { name: 'mode', example: 'a' },
          { name: 'page' },
          { name: 'size', example: '1' },
        ],
      },
    ],
  });
  assert.deepEqual(matching.findings, []);
});

test('missing documentation and source evidence are each listed as unknowns', () => {
  const result = compareRuns([], {
    contract: {
      ...bareContract,
      parameters: [
        { name: 'a', location: 'query' },
        { name: 'a', location: 'header' },
        { name: 'b', location: 'query', required: false },
      ],
      sampleRequests: [],
      source: { staticContentLikelyIncomplete: true },
    },
    postmanAvailable: true,
  });
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.unknowns, [
    'No executable request example was parsed from the documentation page.',
    'No documented response shape was parsed from the documentation page.',
    'No matching request was found in the supplied Postman collection after canonical method/path normalization.',
    'The static HTML contained very little text; this page may require JavaScript rendering.',
    'Required/optional status was not explicit for: a.',
    'No runtime evidence was collected.',
  ]);
  const responseShapeUnknown =
    'No documented response shape was parsed from the documentation page.';
  for (const documented of [
    { sampleResponses: [{ value: { id: 1 } }] },
    { documentedResponseFields: [{ name: 'id', path: 'id', type: 'integer' }] },
    { documentedResponse: { kind: 'binary', mediaTypes: ['image/png'] } },
  ] as Partial<DocumentationContract>[]) {
    const known = compareRuns([], {
      contract: { ...bareContract, ...documented },
    });
    assert.ok(!known.unknowns.includes(responseShapeUnknown));
  }
});

test('structured markup arrays agree with a matching runtime array', () => {
  const field = (name: string, type: string, nested = '') =>
    `<div class="row"><b class="name">${name}</b><i class="type">${type}</i>${nested}</div>`;
  const presentation = (name: string, type: string) =>
    `<div class="openapi-schema-presentation"><span class="openapi-schema-propertyname">${name}</span><span class="openapi-schema-type">${type}</span></div>`;
  const pages = {
    selectors: `<main>${field('items', 'array', field('id', 'integer'))}</main>`,
    gitbook: `<main><div class="openapi-section openapi-responses"><div class="openapi-disclosure-group"><span class="openapi-statuscode-success">200</span><div class="openapi-disclosure"><div class="openapi-disclosure-trigger">${presentation('items', 'array')}</div>${presentation('id', 'integer')}</div></div></div></main>`,
  };
  for (const [reader, html] of Object.entries(pages)) {
    const { documentedResponseFields } = extractPreparedDocumentationPage(
      { url: 'https://docs.example.test/items', html },
      {
        structuredFieldSelectors: {
          responseFields: { row: '.row', name: '.name', type: '.type' },
        },
      },
    );
    assert.deepEqual(
      documentedResponseFields?.map((f) => [f.path, f.type]),
      [
        ['items', 'array'],
        ['items[].id', 'integer'],
      ],
      reader,
    );
    const contract: DocumentationContract = {
      endpoint: { method: 'GET', path: '/items' },
      parameters: [],
      sampleRequests: [{}],
      sampleResponses: [],
      documentedResponseFields,
      source: {},
    };
    const executions = [
      withValidation(contract, {
        id: 'documented-example-1',
        rule: 'documented-example',
        expectedAcceptance: 'accepted',
        response: { status: 200, json: { items: [{ id: 1 }] } },
      }),
    ];
    const result = compareEvidence({
      contract,
      postmanMatches: [],
      postmanAvailable: false,
      executions,
      observedShape: aggregateObservedShape(executions, contract),
      documentedShape: aggregateDocumentedResponseShape(
        [],
        documentedResponseFields,
      ),
    });
    assert.deepEqual(
      result.findings.filter((f) => f.category === 'response-interface'),
      [],
      reader,
    );
  }
});
