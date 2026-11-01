import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeEndpointReport } from '../src/report.js';
import { writeCompatibilityIndex } from '../src/output/run-artifacts.js';
import type {
  Decision,
  DocumentationContract,
  Execution,
  ValidatorConfig,
} from '../src/types.js';

test('writes compact AI input, combined evidence, concise report, and debug source', async (t) => {
  const outputDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-report-'),
  );
  t.after(() => fs.rm(outputDir, { recursive: true, force: true }));
  const decision: Decision = {
    id: 'resolve-postman-enum-format',
    question: 'Which format values belong to the public contract?',
    evidence: { documentation: ['json'], postman: ['json', 'xml'] },
    resolution: null,
  };
  const contract: DocumentationContract = {
    service: 'Item',
    documentationUrl: 'https://docs.example.test/item',
    endpoint: { method: 'GET', path: '/item' },
    authentication: ['API key is required.'],
    parameters: [
      {
        name: 'key',
        location: 'query',
        required: true,
        type: 'string',
        example: 'YOUR_API_KEY',
      },
      {
        name: 'details',
        location: 'query',
        required: false,
        type: 'boolean',
        default: false,
      },
    ],
    sampleRequests: [],
    sampleResponses: [],
    documentedResponseFields: [
      {
        name: 'items',
        path: 'items',
        type: 'array',
        pathConfidence: 'explicit',
        pathSegments: [{ name: 'items' }],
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
        name: 'status',
        path: 'status',
        type: 'string',
        pathConfidence: 'structural-root',
      },
    ],
    semanticAssertions: [
      {
        id: 'details-false',
        when: { parameter: 'details', equals: false },
        assert: { operation: 'fieldAbsent', path: 'items[].groups[].details' },
        source: { text: 'Repeated documentation prose.' },
      },
    ],
    sourceCompleteness: { responses: { status: 'complete' } },
    successCriteria: {
      applicationStatus: {
        path: 'status',
        pathConfidence: 'structural-root',
        successValues: ['OK'],
        failureValues: ['UNAUTHORIZED'],
      },
    },
    source: {
      codeBlocks: [{ text: 'large parser debug input' }],
      formatEvidence: { responseStructureSection: true },
    },
  };
  const executions: Execution[] = [
    {
      id: 'boolean-details-false',
      rule: 'boolean-toggle',
      probe: { parameter: 'details', value: false },
      expectation: { parameter: 'details', value: false },
      expectedAcceptance: 'accepted',
      request: {
        method: 'GET',
        url: 'https://api.example.test/item?key=runtime-secret&details=false',
        headers: { authorization: 'Bearer runtime-secret' },
      },
      attempts: [
        {
          attempt: 1,
          bodyText: '{"items":[],"status":"OK"}',
          json: { items: [], status: 'OK' },
        },
      ],
      response: {
        status: 200,
        networkError: false,
        bodyText: '{"items":[],"status":"OK"}',
        json: { items: [], status: 'OK' },
      },
      validation: {
        execution: { result: 'completed', httpStatus: 200 },
        acceptance: {
          result: 'accepted',
          classification: 'known-success',
          evidence: {
            observed: 'OK',
            successValues: ['OK'],
            failureValues: ['UNAUTHORIZED'],
          },
        },
        expectation: { result: 'confirmed' },
        basicContract: { result: 'confirmed' },
        result: 'pass',
      },
      responseObservations: { arrayLengths: { items: [0] } },
      structuralComparison: {
        completed: true,
        baseline: 'documented-example-1',
        sameStructure: false,
        addedPaths: [],
        removedPaths: [
          'items[].groups[].details',
          'items[].groups[].details[]',
          'items[].groups[].details[].metadata.points',
        ],
        typeChanges: [],
        arrayLengthChanges: [],
        changedValuePaths: [],
      },
      semanticValidation: {
        result: 'confirmed',
        assertions: [
          {
            id: 'details-false',
            operation: 'fieldAbsent',
            path: 'items[].groups[].details',
            result: 'confirmed',
          },
        ],
      },
    },
  ];

  const config: ValidatorConfig & { outputDir: string } = {
    outputDir,
    docsRoot: 'https://docs.example.test/',
    apiBaseUrl: 'https://api.example.test/',
    pages: [],
    dryRun: false,
    auth: { query: { key: 'runtime-secret' }, headers: {} },
  };
  const entry = await writeEndpointReport({
    config,
    contract,
    postmanMatches: [
      {
        path: '/{}/item',
        rawUrl: 'https://api.example.test/item?key=postman-secret&format=json',
        parameters: [{ name: 'key', example: 'postman-secret' }],
        headers: [{ name: 'Authorization', value: 'Bearer postman-bearer' }],
      },
    ],
    postmanAvailable: true,
    executions,
    observedShape: {
      successfulJsonExecutions: 1,
      fields: [
        {
          path: 'items',
          types: ['array'],
          observedIn: 1,
          totalExecutions: 1,
          examples: [],
        },
        {
          path: 'status',
          types: ['string'],
          observedIn: 1,
          totalExecutions: 1,
          examples: ['OK'],
        },
      ],
    },
    documentedShape: { fields: [] },
    findings: [
      {
        id: 'postman-enum-difference-format',
        category: 'source-conflict',
        severity: 'info',
        summary: 'Postman differs.',
        evidence: ['documentation', 'postman'],
        details: {
          parameter: 'format',
          documentedValues: ['json'],
          postmanObservedValues: ['json', 'xml'],
          postmanOnlyValues: ['xml'],
        },
      },
    ],
    unknowns: [decision],
    probeSummary: {
      generatedTotal: 1,
      generatedSelected: 1,
      plannedCases: [
        {
          id: 'boolean-details-false',
          rule: 'boolean-toggle',
          expectation: { description: 'verbose' },
        },
      ],
    },
  });
  const { report, openapiInput, dir } = entry;

  assert.equal(openapiInput.schemaVersion, 1);
  assert.deepEqual(
    openapiInput.responseSchema.fields.find((field) => field.path === 'items'),
    {
      path: 'items',
      type: 'array',
      itemsType: 'object',
      pathConfidence: 'explicit',
      presence: 'always-observed',
    },
  );
  assert.deepEqual(
    openapiInput.responseSchema.fields.find(
      (field) => field.path === 'items[].groups[].details',
    ),
    {
      path: 'items[].groups[].details',
      type: 'array',
      itemsType: 'object',
      pathConfidence: 'explicit',
      presence: 'conditional',
      conditionRef: 'details-false',
    },
  );
  assert.deepEqual(openapiInput.responseObservations.conditionalFields, [
    {
      path: 'items[].groups[].details',
      condition: { parameter: 'details', equals: true },
      conditionRef: 'details-false',
    },
  ]);
  assert.equal(openapiInput.responseVariants.success.httpStatus, 200);
  assert.equal(openapiInput.responseVariants.success.schemaRef, 'success');
  assert.deepEqual(openapiInput.authentication.scheme, {
    type: 'apiKey',
    in: 'query',
    name: 'key',
  });
  assert.ok(!('parameters' in openapiInput.authentication));
  assert.ok(!('observedResponseSchema' in openapiInput));
  assert.ok(!('observedResponseSchema' in report));
  assert.equal(openapiInput.conditionalBehavior[0].verification, 'confirmed');
  assert.equal(openapiInput.postman.resolvedPath, '/item');
  assert.equal(openapiInput.decisions[0].status, 'pending');
  assert.equal(report.schemaVersion, 6);
  assert.ok(!('documentedContract' in report));
  assert.ok(!('unknowns' in report));
  assert.ok(!('humanReview' in report));
  assert.deepEqual(report.executions[0].structuralChanges.removedSubtrees, [
    'items[].groups[].details',
  ]);
  assert.ok(!JSON.stringify(report).includes('"items":[]'));

  const evidence = JSON.parse(
    await fs.readFile(
      path.join(dir, 'evidence', 'boolean-details-false.json'),
      'utf8',
    ),
  );
  assert.equal(evidence.schemaVersion, '1.0.0');
  assert.deepEqual(evidence.response.json, { items: [], status: 'OK' });
  assert.ok(!('bodyText' in evidence.response));
  assert.ok(!('attempts' in evidence));
  const evidenceIndex = JSON.parse(
    await fs.readFile(path.join(dir, 'evidence', 'index.json'), 'utf8'),
  );
  assert.equal(evidenceIndex.schemaVersion, '1.0.0');
  assert.deepEqual(evidenceIndex.executions[0], {
    executionId: 'boolean-details-false',
    probeFamily: 'boolean-toggle',
    result: 'pass',
    httpStatus: 200,
    acceptance: 'accepted',
    payloadKind: 'json',
    observations: {
      structuralComparison: true,
      semanticAssertionResults: ['confirmed'],
    },
    artifact: 'evidence/boolean-details-false.json',
  });
  const debug = JSON.parse(
    await fs.readFile(path.join(dir, 'debug', 'source.json'), 'utf8'),
  );
  assert.ok(debug.documentedResponseFields[0].pathSegments);
  await assert.rejects(fs.access(path.join(dir, 'source.json')));
  await assert.rejects(fs.access(path.join(dir, 'requests')));
  await assert.rejects(fs.access(path.join(dir, 'responses')));

  for (const file of [
    'openapi-input.json',
    'report.json',
    'review.md',
    path.join('evidence', 'index.json'),
    path.join('evidence', 'boolean-details-false.json'),
  ]) {
    const contents = await fs.readFile(path.join(dir, file), 'utf8');
    assert.ok(!contents.includes('runtime-secret'));
    assert.ok(!contents.includes('postman-secret'));
    assert.ok(!contents.includes('postman-bearer'));
  }
  const markdown = await fs.readFile(path.join(dir, 'review.md'), 'utf8');
  assert.match(markdown, /Evidence retrieval/);
  assert.doesNotMatch(markdown, /changedValuePaths|metadata\.points/);

  const index = await writeCompatibilityIndex(config, [entry], {
    mode: 'selected-pages',
    stats: {},
    truncated: false,
    failures: [],
    pages: [],
  });
  assert.equal(index.schemaVersion, 6);
  assert.equal(
    index.endpoints[0].openapiInput,
    'endpoints/get-item/openapi-input.json',
  );
  assert.equal(index.endpoints[0].pendingDecisionCount, 1);
});

test('writes a sparse endpoint package when no runtime execution or response schema is available', async (t) => {
  const outputDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-empty-report-'),
  );
  t.after(() => fs.rm(outputDir, { recursive: true, force: true }));
  const { dir, report, openapiInput } = await writeEndpointReport({
    config: { outputDir, auth: { query: {}, headers: {} } },
    contract: {
      service: 'Empty',
      documentationUrl: 'https://docs.example.test/empty',
      endpoint: { method: 'GET', path: '/empty' },
      parameters: [],
      documentedResponseFields: [],
      semanticAssertions: [],
      sourceCompleteness: { responses: { status: 'unavailable' } },
      source: {},
    },
    postmanMatches: [],
    postmanAvailable: false,
    executions: [],
    observedShape: { fields: [], successfulJsonExecutions: 0 },
    documentedShape: { fields: [] },
    findings: [],
    unknowns: [],
    probeSummary: {},
  });
  assert.ok(!('executions' in report));
  assert.ok(!('responseSchema' in openapiInput));
  assert.ok(!('observedResponseSchema' in openapiInput));
  assert.ok(!('responseObservations' in openapiInput));
  assert.ok(!('responseVariants' in openapiInput));
  assert.match(
    await fs.readFile(path.join(dir, 'review.md'), 'utf8'),
    /No runtime requests executed/,
  );
});
