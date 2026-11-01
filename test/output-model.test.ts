import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOutputModels,
  collapseDescendantPaths,
  compactStructuralComparison,
} from '../src/output-model.js';
import type {
  DocumentationContract,
  Execution,
  JsonValue,
  ResponseField,
} from '../src/types.js';

test('collapses descendant structural paths and summarizes large changed values', () => {
  assert.deepEqual(
    collapseDescendantPaths([
      'items[].groups[].details[].score.value',
      'items[].groups[].details',
      'items[].groups[].details[]',
    ]),
    ['items[].groups[].details'],
  );

  const compact = compactStructuralComparison({
    completed: true,
    sameStructure: true,
    addedPaths: [],
    removedPaths: [],
    typeChanges: [],
    arrayLengthChanges: [],
    changedValuePaths: [
      {
        path: 'items[].value',
        baseline: [1, 2, 3, 4, 5, 6],
        probe: [7, 8, 9, 10, 11, 12],
      },
    ],
  });
  assert.deepEqual(compact.changedValues[0].baseline, {
    count: 6,
    samples: [1, 2],
  });
  assert.deepEqual(compact.changedValues[0].probe, {
    count: 6,
    samples: [7, 8],
  });
  assert.ok(!('addedSubtrees' in compact));
});

test('resolved human decisions override source enum values in compact contract', () => {
  const { openapiInput } = buildOutputModels({
    contract: {
      service: 'Item',
      endpoint: { method: 'GET', path: '/item' },
      parameters: [
        {
          name: 'format',
          location: 'query',
          type: 'string',
          allowedValues: ['json'],
        },
        {
          name: 'limit',
          location: 'query',
          type: 'integer',
          allowedValues: [0],
        },
      ],
      documentedResponseFields: [],
      semanticAssertions: [],
      humanDecisions: [
        {
          id: 'resolve-postman-enum-format',
          question: 'Which values?',
          resolution: { publicValues: ['json', 'xml'] },
        },
        {
          id: 'resolve-postman-enum-limit',
          question: 'Which values?',
          resolution: { publicValues: ['0', '1'] },
        },
      ],
    },
    postmanMatches: [],
    postmanAvailable: true,
    executions: [],
    observedShape: { fields: [] },
    findings: [
      {
        id: 'invalid-enum-accepted-format',
        severity: 'info',
        category: 'enum-validation',
        summary:
          'Request containing a value outside the documented enum was not rejected.',
        evidence: ['invalid-travel-mode'],
        details: {
          parameter: 'format',
          probeValue: '__INVALID__',
          requestAccepted: true,
          behaviorRelativeToBaseline: 'identical',
          interpretation: 'unknown',
        },
      },
    ],
    unknowns: [
      {
        id: 'resolve-postman-enum-format',
        question: 'Which values?',
        resolution: null,
      },
    ],
    probeSummary: {},
  });
  assert.deepEqual(openapiInput.parameters[0].enum, ['json', 'xml']);
  assert.deepEqual(openapiInput.parameters[1].enum, [0, 1]);
  assert.equal(openapiInput.decisions[0].status, 'resolved');
  assert.equal(
    openapiInput.findings[0].behaviorRelativeToBaseline,
    'identical',
  );
  assert.deepEqual(openapiInput.authorityOrder, [
    'human-confirmed',
    'runtime-observed',
    'documentation',
    'postman',
  ]);
});

test('projects deviations, response variants, and conservative response-field presence', () => {
  const contract: DocumentationContract = {
    service: 'Item',
    endpoint: { method: 'GET', path: '/item' },
    parameters: [],
    documentedResponseFields: [
      {
        name: 'items',
        path: 'items',
        type: 'array',
        pathConfidence: 'explicit',
      },
      {
        name: 'items[]',
        path: 'items[]',
        type: 'object',
        synthetic: true,
        pathConfidence: 'synthetic-array-item',
      },
      {
        name: 'details',
        path: 'items[].groups[].details',
        type: 'array',
        pathConfidence: 'explicit',
      },
      {
        name: 'details[]',
        path: 'items[].groups[].details[]',
        type: 'object',
        synthetic: true,
        pathConfidence: 'synthetic-array-item',
      },
      {
        name: 'instruction',
        path: 'items[].groups[].details[].instruction',
        type: 'string',
        pathConfidence: 'explicit',
      },
      {
        name: 'status',
        path: 'status',
        type: 'string',
        pathConfidence: 'structural-root',
        required: true,
      },
      {
        name: 'optional_note',
        path: 'optional_note',
        type: 'string',
        pathConfidence: 'explicit',
        required: false,
      },
      {
        name: 'never_seen',
        path: 'never_seen',
        type: 'string',
        pathConfidence: 'explicit',
      },
    ],
    semanticAssertions: [
      {
        id: 'documented-details-true-field-present',
        when: { parameter: 'details', equals: true },
        assert: { operation: 'fieldPresent', path: 'items[].groups[].details' },
      },
    ],
    successCriteria: {
      applicationStatus: {
        path: 'status',
        successValues: ['OK'],
        failureValues: ['NO_RESULTS', 'INVALID_PARAMETERS', 'UNAUTHORIZED'],
      },
    },
  };
  const execution = (
    id: string,
    acceptance: string,
    status: number,
    body: { status: string; items?: JsonValue[] },
  ): Execution => ({
    id,
    rule: 'documented-example',
    response: { status, json: body },
    validation: {
      acceptance: { result: acceptance, evidence: { observed: body.status } },
    },
  });
  const executions = [
    execution('success', 'accepted', 200, { items: [], status: 'OK' }),
    execution('missing-key', 'rejected', 200, { status: 'UNAUTHORIZED' }),
    execution('bad-parameters', 'rejected', 200, {
      status: 'INVALID_PARAMETERS',
    }),
  ];
  const findings = [
    {
      id: 'response-type-status',
      category: 'response-interface',
      evidence: ['success'],
      details: {
        path: 'status',
        documentedTypes: ['integer'],
        observedTypes: ['string'],
      },
    },
    {
      id: 'candidate-undocumented-debug',
      category: 'undocumented-output',
      evidence: ['success'],
      details: { path: 'debug', types: ['string'] },
    },
  ];
  const observedShape = {
    successfulJsonExecutions: 1,
    fields: [
      { path: '$', types: ['object'], observedIn: 1, totalExecutions: 1 },
      { path: 'items', types: ['array'], observedIn: 1, totalExecutions: 1 },
      { path: 'status', types: ['string'], observedIn: 1, totalExecutions: 1 },
    ],
  };

  const { openapiInput, report } = buildOutputModels({
    contract,
    postmanMatches: [],
    postmanAvailable: false,
    executions,
    observedShape,
    findings,
    unknowns: [],
    probeSummary: {},
  });

  assert.ok(!('observedResponseSchema' in openapiInput));
  assert.ok(!('observedResponseSchema' in report));
  assert.deepEqual(openapiInput.responseObservations.typeConflicts[0], {
    path: 'status',
    documentedTypes: ['integer'],
    observedTypes: ['string'],
    evidence: ['success'],
  });
  assert.deepEqual(openapiInput.responseObservations.undocumentedFields[0], {
    path: 'debug',
    types: ['string'],
    evidence: ['success'],
  });
  assert.deepEqual(
    openapiInput.responseObservations.unobservedDocumentedFields,
    [{ path: 'optional_note' }, { path: 'never_seen' }],
  );
  assert.deepEqual(openapiInput.responseObservations.conditionalFields, [
    {
      path: 'items[].groups[].details',
      condition: { parameter: 'details', equals: true },
      conditionRef: 'documented-details-true-field-present',
    },
  ]);

  const responseFields: Map<string, ResponseField> = new Map(
    openapiInput.responseSchema.fields.map((field) => [field.path, field]),
  );
  assert.equal(responseFields.get('items').presence, 'always-observed');
  assert.equal(responseFields.get('status').presence, 'required');
  assert.equal(responseFields.get('optional_note').presence, 'optional');
  assert.equal(responseFields.get('never_seen').presence, 'unknown');
  assert.equal(
    responseFields.get('items[].groups[].details').presence,
    'conditional',
  );
  assert.equal(
    responseFields.get('items[].groups[].details[].instruction').presence,
    'conditional',
  );

  assert.deepEqual(openapiInput.responseVariants.success, {
    httpStatus: 200,
    applicationStatus: ['OK'],
    schemaRef: 'success',
    evidence: ['success'],
  });
  assert.equal(openapiInput.responseVariants.applicationError.httpStatus, 200);
  assert.deepEqual(
    openapiInput.responseVariants.applicationError.documentedStatuses,
    ['NO_RESULTS', 'INVALID_PARAMETERS', 'UNAUTHORIZED'],
  );
  assert.deepEqual(
    openapiInput.responseVariants.applicationError.observedStatuses,
    ['UNAUTHORIZED', 'INVALID_PARAMETERS'],
  );
  assert.deepEqual(
    openapiInput.responseVariants.applicationError.observedSchema.fields,
    [{ path: 'status', type: 'string', required: true }],
  );
  assert.deepEqual(openapiInput.responseVariants.applicationError.evidence, [
    'missing-key',
    'bad-parameters',
  ]);
});

test('normalizes a sole credential parameter into an OpenAPI API-key scheme', () => {
  const { openapiInput } = buildOutputModels({
    contract: {
      service: 'Item',
      endpoint: { method: 'GET', path: '/item' },
      authentication: ['Access token supplied through key.'],
      parameters: [
        { name: 'key', location: 'query', required: true, type: 'string' },
      ],
      documentedResponseFields: [],
      semanticAssertions: [],
    },
    postmanMatches: [],
    postmanAvailable: false,
    executions: [],
    observedShape: { fields: [] },
    findings: [],
    unknowns: [],
    probeSummary: {},
  });

  assert.deepEqual(openapiInput.authentication.scheme, {
    type: 'apiKey',
    in: 'query',
    name: 'key',
  });
  assert.equal(openapiInput.authentication.required, true);
  assert.ok(!('parameters' in openapiInput.authentication));
  assert.equal(openapiInput.parameters[0].name, 'key');
  assert.equal(openapiInput.parameters[0].in, 'query');
});

test('projects a documented binary media response without a JSON field schema', () => {
  const { openapiInput } = buildOutputModels({
    contract: {
      service: 'Export',
      endpoint: { method: 'GET', path: '/export' },
      parameters: [],
      documentedResponseFields: [],
      documentedResponse: {
        kind: 'binary',
        type: 'string',
        format: 'binary',
        mediaTypes: ['image/*'],
      },
      semanticAssertions: [],
    },
    postmanMatches: [],
    postmanAvailable: false,
    executions: [],
    observedShape: { fields: [] },
    findings: [],
    unknowns: [],
    probeSummary: {},
  });
  assert.deepEqual(openapiInput.responseSchema, {
    body: {
      kind: 'binary',
      type: 'string',
      format: 'binary',
      mediaTypes: ['image/*'],
    },
  });
});

test('the report postman summary distinguishes unavailable, supplied-unmatched and matched collections', () => {
  const contract: DocumentationContract = {
    service: 'Widgets',
    endpoint: { method: 'GET', path: '/api/widgets' },
    parameters: [],
    documentedResponseFields: [],
    semanticAssertions: [],
  };
  const summary = (
    postmanAvailable: boolean,
    postmanMatches: Array<{ method: string; path: string; parameters: [] }>,
  ) =>
    buildOutputModels({
      contract,
      postmanMatches,
      postmanAvailable,
      executions: [],
      observedShape: { fields: [] },
      findings: [],
      unknowns: [],
      probeSummary: {},
    }).report.postman as Record<string, unknown>;
  assert.deepEqual(summary(false, []), {
    available: false,
    matched: false,
    matchCount: 0,
  });
  assert.deepEqual(summary(true, []), {
    available: true,
    matched: false,
    matchCount: 0,
  });
  const matched = summary(true, [
    { method: 'GET', path: '/api/widgets', parameters: [] },
  ]);
  assert.equal(matched.available, true);
  assert.equal(matched.matched, true);
  assert.equal(matched.matchCount, 1);
  assert.equal(matched.matchedOperation, 'GET /api/widgets');
});
