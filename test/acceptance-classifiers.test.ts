import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defineAcceptanceClassifier,
  type AcceptanceClassifierDefinition,
  type ClassificationInput,
} from '../src/index.js';
import {
  booleanFieldClassifier,
  httpStatusClassifier,
  validateAcceptanceConfiguration,
} from '../src/acceptance.js';
import {
  classifyAcceptance,
  evaluateExecution,
} from '../src/contract-result.js';
import { PluginDiagnostics } from '../src/plugins/diagnostics.js';
import {
  CLASSIFIER_BODY_LIMIT,
  classificationIssues,
  createAcceptanceClassifier,
} from '../src/plugins/classifiers.js';
import type {
  DocumentationContract,
  Execution,
  ExecutionResponse,
} from '../src/types.js';

const contract: DocumentationContract = {
  endpoint: { method: 'GET', path: '/orders' },
  parameters: [],
  documentedResponseFields: [],
  sampleRequests: [],
  sampleResponses: [],
  successCriteria: {
    applicationStatus: {
      path: 'status',
      successValues: ['OK'],
      failureValues: ['ERROR'],
    },
  },
};
const plugin = { name: 'acme-plugin', version: '1.0.0', apiVersion: '1.0' };

function response(
  status: number,
  json?: unknown,
  extra: Partial<ExecutionResponse> = {},
): ExecutionResponse {
  return {
    status,
    ok: status < 300,
    json: json as never,
    bodyText: json === undefined ? 'not json' : JSON.stringify(json),
    contentType: 'application/json',
    responseHeaders: { 'content-type': 'application/json' },
    ...extra,
  };
}

/** Accepts `result.code === 0`, rejects other numeric codes, and knows nothing else. */
function resultCodeClassifier(
  overrides: Partial<AcceptanceClassifierDefinition> = {},
): AcceptanceClassifierDefinition {
  return defineAcceptanceClassifier({
    name: 'acme-result-code',
    version: '1.0.0',
    classify({ response: observed }: ClassificationInput) {
      const code = (
        observed.json as { result?: { code?: unknown } } | undefined
      )?.result?.code;
      if (typeof code !== 'number')
        return {
          result: 'unknown',
          classification: 'code-missing',
          reason: 'No numeric result.code.',
          evidence: { httpStatus: observed.status },
        };
      return code === 0
        ? {
            result: 'accepted',
            classification: 'code-zero',
            reason: 'result.code is 0.',
            evidence: { code },
          }
        : {
            result: 'rejected',
            classification: 'code-nonzero',
            reason: `result.code is ${code}.`,
            evidence: { code },
          };
    },
    ...overrides,
  });
}

function pluginClassifier(
  definition: AcceptanceClassifierDefinition,
  diagnostics = new PluginDiagnostics(),
) {
  return createAcceptanceClassifier(
    { classifier: definition.name },
    { acceptanceClassifiers: [{ definition, plugin }] },
    diagnostics,
  );
}

test('the default classifier keeps the application-status behavior', () => {
  const classify = createAcceptanceClassifier(undefined, {
    acceptanceClassifiers: [],
  });
  assert.equal(classify, classifyAcceptance);
  assert.equal(
    classify(contract, response(200, { status: 'ERROR' })).result,
    'rejected',
  );
});

test('the http-status classifier ignores application fields', () => {
  const classify = createAcceptanceClassifier(
    { classifier: 'http-status' },
    { acceptanceClassifiers: [] },
  );
  assert.equal(classify, httpStatusClassifier);
  assert.deepEqual(classify(contract, response(200, { status: 'ERROR' })), {
    result: 'accepted',
    classification: 'http-success',
    reason: 'HTTP 200 is successful.',
    evidence: { httpStatus: 200 },
  });
  assert.equal(classify(contract, response(404, {})).result, 'rejected');
});

test('the boolean-field classifier reads one configured boolean', () => {
  const classify = booleanFieldClassifier({ path: 'meta.success' });
  assert.equal(
    classify(contract, response(200, { meta: { success: true } })).result,
    'accepted',
  );
  assert.equal(
    classify(contract, response(200, { meta: { success: false } }))
      .classification,
    'known-failure',
  );
  assert.equal(
    classify(contract, response(200, { meta: { success: 'yes' } }))
      .classification,
    'non-boolean-status',
  );
  assert.equal(
    classify(contract, response(200, { meta: {} })).classification,
    'status-unresolved',
  );
  assert.equal(
    classify(contract, response(200, undefined)).classification,
    'non-json-response',
  );
  assert.equal(
    classify(contract, response(500, { meta: { success: true } })).result,
    'rejected',
  );
  const inverted = booleanFieldClassifier({
    path: 'error',
    acceptedValue: false,
  });
  assert.equal(
    inverted(contract, response(200, { error: false })).result,
    'accepted',
  );
  assert.equal(
    inverted(contract, response(200, { error: true })).result,
    'rejected',
  );
  const items = booleanFieldClassifier({ path: 'items[].ok' });
  assert.equal(
    items(contract, response(200, { items: [{ ok: true }, { ok: true }] }))
      .classification,
    'status-unresolved',
  );
});

test('acceptance configuration names a known classifier and its settings', () => {
  const builtIns = ['application-status', 'http-status', 'boolean-field'];
  assert.deepEqual(validateAcceptanceConfiguration(undefined, builtIns), []);
  assert.match(
    validateAcceptanceConfiguration(
      { classifier: 'acme-result-code' },
      builtIns,
    )[0].message,
    /Unknown acceptance classifier/,
  );
  assert.match(
    validateAcceptanceConfiguration(
      { classifier: 'boolean-field' },
      builtIns,
    )[0].message,
    /requires "booleanField"/,
  );
  assert.match(
    validateAcceptanceConfiguration(
      { booleanField: { path: 'ok' } },
      builtIns,
    )[0].message,
    /applies only to the boolean-field classifier/,
  );
  assert.deepEqual(
    validateAcceptanceConfiguration({ classifier: 'acme-result-code' }, [
      ...builtIns,
      'acme-result-code',
    ]),
    [],
  );
});

test('a plugin classifier yields canonical accepted, rejected, and unknown outcomes with its identity', () => {
  const classify = pluginClassifier(resultCodeClassifier());
  const accepted = classify(contract, response(200, { result: { code: 0 } }));
  assert.deepEqual(accepted, {
    result: 'accepted',
    classification: 'code-zero',
    reason: 'result.code is 0.',
    evidence: { code: 0 },
    classifier: { name: 'acme-result-code', plugin: 'acme-plugin' },
  });
  assert.equal(
    classify(contract, response(200, { result: { code: 7 } })).result,
    'rejected',
  );
  // HTTP status alone does not decide for a plugin classifier; it sees the status and decides.
  assert.equal(
    classify(contract, response(400, { result: { code: 0 } })).result,
    'accepted',
  );
  assert.equal(classify(contract, response(200, undefined)).result, 'unknown');

  const execution: Execution = {
    id: 'documented-example-1',
    expectedAcceptance: 'accepted',
    response: response(200, { result: { code: 0 } }),
  };
  assert.equal(evaluateExecution(contract, execution, classify).result, 'pass');
  const skipped = evaluateExecution(
    contract,
    { ...execution, response: { skipped: true, reason: 'dry-run' } },
    classify,
  );
  assert.equal(skipped.acceptance?.classification, 'skipped');
  const network = evaluateExecution(
    contract,
    {
      ...execution,
      response: {
        status: 0,
        ok: false,
        networkError: true,
        error: 'ECONNREFUSED',
      },
    },
    classify,
  );
  assert.equal(network.acceptance?.classification, 'http-failure');
});

test('plugin classifiers see a bounded, read-only response', () => {
  let seen: ClassificationInput | undefined;
  const classify = pluginClassifier(
    resultCodeClassifier({
      classify: (input) => {
        seen = input;
        return resultCodeClassifier().classify(input);
      },
    }),
  );
  classify(
    contract,
    response(
      200,
      { result: { code: 0 } },
      { bodyText: 'x'.repeat(CLASSIFIER_BODY_LIMIT + 10) },
    ),
  );
  assert.equal(seen?.response.bodyText?.length, CLASSIFIER_BODY_LIMIT);
  assert.equal(seen?.response.bodyTruncated, true);
  assert.deepEqual(seen?.response.headers, {
    'content-type': 'application/json',
  });
  assert.equal(seen?.operation.id, 'operation:get:/orders');
  assert.ok(Object.isFrozen(seen?.response) && Object.isFrozen(seen?.contract));
});

test('classifier failures and invalid classifications become unknown for that response only', () => {
  const cases: Array<
    [string, AcceptanceClassifierDefinition['classify'], string]
  > = [
    [
      'throws',
      () => {
        throw new Error('schema mismatch');
      },
      'PLUGIN_EXTENSION_FAILED',
    ],
    [
      'off-vocabulary result',
      () => ({
        result: 'maybe' as never,
        classification: 'x',
        reason: 'r',
        evidence: { a: 1 },
      }),
      'PLUGIN_OUTPUT_INVALID',
    ],
    [
      'no evidence',
      () => ({ result: 'accepted', classification: 'x', reason: 'r' }),
      'PLUGIN_OUTPUT_INVALID',
    ],
    [
      'oversized evidence',
      () => ({
        result: 'accepted',
        classification: 'x',
        reason: 'r',
        evidence: { body: 'y'.repeat(5000) },
      }),
      'PLUGIN_OUTPUT_INVALID',
    ],
    [
      'non-JSON evidence',
      () => ({
        result: 'accepted',
        classification: 'x',
        reason: 'r',
        evidence: { at: new Date() as never },
      }),
      'PLUGIN_OUTPUT_INVALID',
    ],
  ];
  for (const [label, classifyImpl, code] of cases) {
    const diagnostics = new PluginDiagnostics();
    const classify = pluginClassifier(
      resultCodeClassifier({ classify: classifyImpl }),
      diagnostics,
    );
    const first = classify(contract, response(200, { result: { code: 0 } }));
    classify(contract, response(200, { result: { code: 1 } }));
    assert.equal(first.result, 'unknown', label);
    assert.equal(first.classification, 'classifier-error', label);
    assert.deepEqual(
      first.classifier,
      { name: 'acme-result-code', plugin: 'acme-plugin' },
      label,
    );
    const recorded = diagnostics.list();
    assert.equal(recorded.length, 1, label);
    assert.equal(recorded[0].code, code, label);
    assert.equal(recorded[0].operationId, 'operation:get:/orders', label);
    const execution = evaluateExecution(
      contract,
      {
        id: 'documented-example-1',
        expectedAcceptance: 'accepted',
        response: response(200, {}),
      },
      classify,
    );
    assert.equal(execution.result, 'indeterminate', label);
  }
});

test('classifications are deterministic and validated against the vocabulary', () => {
  const classify = pluginClassifier(resultCodeClassifier());
  const input = response(200, { result: { code: 3 } });
  assert.deepEqual(classify(contract, input), classify(contract, input));
  assert.deepEqual(
    classificationIssues({
      result: 'accepted',
      classification: 'known-success',
      reason: 'ok',
      evidence: { status: 'OK' },
    }),
    [],
  );
  assert.match(
    classificationIssues({
      result: 'accepted',
      classification: 'Known Success',
      reason: '',
      evidence: {},
      extra: 1,
    } as never).join('\n'),
    /kebab-case[\s\S]*reason[\s\S]*non-empty[\s\S]*unknown classification fields: extra/,
  );
});
