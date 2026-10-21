import test from 'node:test';
import assert from 'node:assert/strict';
import { compareEvidence } from '../src/compare.js';
import { evaluateExecution } from '../src/contract-result.js';
import type { DocumentationContract, Execution } from '../src/types.js';

function withValidation(contract: DocumentationContract, execution: Execution): Execution {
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
    withValidation(contract, { id: 'documented-example-1', rule: 'documented-example', expectedAcceptance: 'accepted', response: { status: 200, ok: true } }),
    withValidation(contract, { id: 'omit-foo', rule: 'optional-omission', expectedAcceptance: 'accepted', expectation: { parameter: 'foo' }, response: { status: 400, ok: false } }),
  ];
  const result = compareEvidence({
    contract,
    postmanMatches: [],
    postmanAvailable: false,
    executions,
    observedShape: { successfulJsonExecutions: 0, fields: [], perExecution: {} },
    documentedShape: { sampleCount: 0, fields: [], completeness: 'unavailable' },
  });
  assert.ok(result.findings.some((f) => f.category === 'required-optional'));
});

test('suppresses undocumented-output when documented response extraction is partial', () => {
  const contract: DocumentationContract = { endpoint: { method: 'GET', path: '/x' }, parameters: [], sampleRequests: [{}], sampleResponses: [], source: {} };
  const executions = [withValidation(contract, { id: 'documented-example-1', rule: 'documented-example', expectedAcceptance: 'accepted', response: { status: 200, json: { known: 1, extra: 2 } } })];
  const result = compareEvidence({
    contract,
    postmanMatches: [],
    postmanAvailable: false,
    executions,
    observedShape: { successfulJsonExecutions: 1, fields: [
      { path: '$', types: ['object'], observedIn: 1, totalExecutions: 1 },
      { path: 'known', types: ['integer'], observedIn: 1, totalExecutions: 1 },
      { path: 'extra', types: ['integer'], observedIn: 1, totalExecutions: 1 },
    ], perExecution: {} },
    documentedShape: { fields: [{ path: 'known', types: ['integer'] }], completeness: 'partial' },
  });
  assert.ok(!result.findings.some((f) => f.category === 'undocumented-output'));
  assert.ok(result.unknowns.some((x) => typeof x === 'string' && /suppressed/i.test(x)));
});

test('does not report array container/item type conflicts when canonical paths are normalized', () => {
  const contract: DocumentationContract = { endpoint: { method: 'GET', path: '/x' }, parameters: [], sampleRequests: [{}], sampleResponses: [], source: {} };
  const executions = [withValidation(contract, { id: 'documented-example-1', rule: 'documented-example', expectedAcceptance: 'accepted', response: { status: 200, json: { items: [{ groups: [{ details: [{}] }] }] } } })];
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
    fields: documentedShape.fields.map((f) => ({ ...f, observedIn: 1, totalExecutions: 1 })),
  };
  const result = compareEvidence({ contract, postmanMatches: [], postmanAvailable: false, executions, observedShape, documentedShape });
  assert.ok(!result.findings.some((f) => f.category === 'response-interface'));
});

test('treats observed integers as compatible with documented numbers', () => {
  const contract: DocumentationContract = { endpoint: { method: 'GET', path: '/x' }, parameters: [], sampleRequests: [{}], sampleResponses: [], source: {} };
  const executions = [withValidation(contract, { id: 'documented-example-1', rule: 'documented-example', expectedAcceptance: 'accepted', response: { status: 200, json: { score: 12 } } })];
  const result = compareEvidence({
    contract,
    postmanMatches: [],
    postmanAvailable: false,
    executions,
    observedShape: { successfulJsonExecutions: 1, fields: [{ path: 'score', types: ['integer'], observedIn: 1, totalExecutions: 1 }], perExecution: {} },
    documentedShape: { fields: [{ path: 'score', types: ['number'] }], completeness: 'complete' },
  });
  assert.ok(!result.findings.some((f) => f.category === 'response-interface'));
});

test('still rejects observed decimals for documented integers', () => {
  const contract: DocumentationContract = { endpoint: { method: 'GET', path: '/x' }, parameters: [], sampleRequests: [{}], sampleResponses: [], source: {} };
  const executions = [withValidation(contract, { id: 'documented-example-1', rule: 'documented-example', expectedAcceptance: 'accepted', response: { status: 200, json: { count: 1.5 } } })];
  const result = compareEvidence({
    contract,
    postmanMatches: [],
    postmanAvailable: false,
    executions,
    observedShape: { successfulJsonExecutions: 1, fields: [{ path: 'count', types: ['number'], observedIn: 1, totalExecutions: 1 }], perExecution: {} },
    documentedShape: { fields: [{ path: 'count', types: ['integer'] }], completeness: 'complete' },
  });
  assert.ok(result.findings.some((f) => f.category === 'response-interface'));
});

test('describes an accepted invalid enum request without claiming the value was honored', () => {
  const contract: DocumentationContract = {
    endpoint: { method: 'GET', path: '/x' },
    parameters: [{ name: 'mode', location: 'query', allowedValues: ['basic'] }],
    sampleRequests: [{}], sampleResponses: [], source: {},
  };
  const executions = [
    withValidation(contract, { id: 'documented-example-1', rule: 'documented-example', expectedAcceptance: 'accepted', response: { status: 200, json: { result: 1 } } }),
    withValidation(contract, {
      id: 'invalid-enum-mode', rule: 'invalid-enum', expectedAcceptance: 'rejected',
      expectation: { parameter: 'mode', value: '__DOC_VALIDATOR_INVALID_ENUM__' },
      response: { status: 200, json: { result: 1 } },
      structuralComparison: { completed: true, sameStructure: true, addedPaths: [], removedPaths: [], typeChanges: [], arrayLengthChanges: [], changedValuePaths: [] },
    }),
  ];
  const result = compareEvidence({
    contract, postmanMatches: [], postmanAvailable: false, executions,
    observedShape: { successfulJsonExecutions: 2, fields: [], perExecution: {} },
    documentedShape: { fields: [], completeness: 'unavailable' },
  });
  const finding = result.findings.find((f) => f.category === 'enum-validation');
  assert.equal(finding.summary, 'Request containing a value outside the documented enum was not rejected.');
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
    parameters: [{ name: 'format', location: 'query', allowedValues: ['json', 'csv', '0', '1'] }],
    sampleRequests: [{}], sampleResponses: [], source: {},
  };
  const result = compareEvidence({
    contract,
    postmanMatches: [{ parameters: [{ name: 'format', example: 'json', allowedValues: ['json', 'csv', 'xml', 'yaml', 'text'] }] }],
    postmanAvailable: true,
    executions: [],
    observedShape: { successfulJsonExecutions: 0, fields: [], perExecution: {} },
    documentedShape: { fields: [], completeness: 'unavailable' },
  });
  assert.ok(result.unknowns.some((item) => typeof item !== 'string'
    && item.question === 'Which format values belong to the public contract?'
    && item.resolution === null
    && !Array.isArray(item.evidence)
    && item.evidence?.documentation instanceof Array
    && item.evidence.documentation.includes('0')
    && item.evidence.postman instanceof Array
    && item.evidence.postman.includes('xml')));
});

test('compares comma-serialized Postman array enums item by item', () => {
  const contract: DocumentationContract = {
    endpoint: { method: 'GET', path: '/x' },
    parameters: [{ name: 'category_ids', location: 'query', type: 'array', allowedValues: ['121', '120'] }],
    sampleRequests: [{}], sampleResponses: [], source: {},
  };
  const result = compareEvidence({
    contract,
    postmanMatches: [{ parameters: [{ name: 'category_ids', example: '121, 120' }] }],
    postmanAvailable: true,
    executions: [],
    observedShape: { successfulJsonExecutions: 0, fields: [], perExecution: {} },
    documentedShape: { fields: [], completeness: 'unavailable' },
  });
  assert.ok(!result.findings.some((finding) => finding.id === 'postman-enum-difference-category_ids'));
  assert.ok(!result.unknowns.some((item) => typeof item !== 'string' && item.id === 'resolve-postman-enum-category_ids'));
});

test('does not report nested matrix array type mismatches', () => {
  const contract: DocumentationContract = { endpoint: { method: 'GET', path: '/matrix' }, parameters: [], sampleRequests: [{}], sampleResponses: [], source: {} };
  const fields = [
    { path: 'scores', types: ['array'] },
    { path: 'scores[]', types: ['array'] },
    { path: 'scores[][]', types: ['number'] },
  ];
  const result = compareEvidence({
    contract, postmanMatches: [], postmanAvailable: false, executions: [],
    documentedShape: { completeness: 'complete', fields },
    observedShape: {
      successfulJsonExecutions: 1,
      fields: fields.map((field) => ({ ...field, observedIn: 1, totalExecutions: 1 })),
      perExecution: {},
    },
  });
  assert.ok(!result.findings.some((finding) => finding.category === 'response-interface'));
  assert.ok(!result.findings.some((finding) => finding.category === 'undocumented-output'));
});
