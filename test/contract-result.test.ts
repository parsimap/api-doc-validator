import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateExecution } from '../src/contract-result.js';
import type { DocumentationContract } from '../src/types.js';

const contract: DocumentationContract = {
  successCriteria: {
    applicationStatus: {
      path: 'status',
      successValues: ['OK'],
      failureValues: ['INVALID_PARAMETERS', 'UNAUTHORIZED'],
    },
  },
};

test('HTTP 200 with known application failure is rejected and fails an expected-success execution', () => {
  const result = evaluateExecution(contract, {
    expectedAcceptance: 'accepted',
    response: { status: 200, json: { status: 'INVALID_PARAMETERS' } },
  });
  assert.equal(result.acceptance.result, 'rejected');
  assert.equal(result.acceptance.classification, 'known-failure');
  assert.equal(result.result, 'fail');
  assert.match(result.reason, /Expected request to be accepted/);
});

test('HTTP 200 with documented OK status passes', () => {
  const result = evaluateExecution(contract, {
    expectedAcceptance: 'accepted',
    response: { status: 200, json: { status: 'OK' } },
  });
  assert.equal(result.acceptance.classification, 'known-success');
  assert.equal(result.result, 'pass');
});

test('unknown application status produces indeterminate rather than pass', () => {
  const result = evaluateExecution(contract, {
    expectedAcceptance: 'accepted',
    response: { status: 200, json: { status: 'SOMETHING_NEW' } },
  });
  assert.equal(result.acceptance.result, 'unknown');
  assert.equal(result.acceptance.classification, 'unknown-status');
  assert.equal(result.result, 'indeterminate');
});

test('gateway and CDN failures are upstream-unavailable, not documentation rejections', () => {
  for (const status of [502, 503, 504]) {
    const result = evaluateExecution(contract, {
      expectedAcceptance: 'accepted',
      response: {
        status,
        contentType: 'text/html',
        bodyText: '<html>cloudflare</html>',
        responseHeaders: { server: 'cloudflare', 'cf-ray': 'trace' },
      },
    });
    assert.equal(result.acceptance!.result, 'unknown');
    assert.equal(result.acceptance!.classification, 'upstream-unavailable');
    assert.equal(result.expectation!.result, 'not-tested');
    assert.equal(result.result, 'indeterminate');
    assert.match(result.reason ?? '', new RegExp(`HTTP ${status}`));
    assert.deepEqual(result.acceptance!.evidence, {
      httpStatus: status,
      gatewayMarkers: ['server: cloudflare', 'cf-ray'],
      expectedJson: true,
      jsonParsed: false,
    });
  }
});

test('an origin-unreachable skip is reported as not-run', () => {
  const result = evaluateExecution(contract, {
    expectedAcceptance: 'accepted',
    response: {
      status: 0,
      skipped: true,
      reason: 'origin-unreachable',
    },
  });

  assert.equal(result.execution!.result, 'skipped');
  assert.equal(result.result, 'not-run');
  assert.equal(result.reason, 'origin-unreachable');
});

test('unresolved documented status path can be resolved from unique top-level runtime field name', () => {
  const unresolvedContract: DocumentationContract = {
    successCriteria: {
      applicationStatus: {
        path: null,
        name: 'status',
        successValues: ['OK'],
        failureValues: ['UNAUTHORIZED'],
      },
    },
  };
  const result = evaluateExecution(unresolvedContract, {
    expectedAcceptance: 'accepted',
    response: { status: 200, json: { items: [], status: 'OK' } },
  });
  assert.equal(result.acceptance.result, 'accepted');
  assert.equal(result.acceptance.evidence.path, 'status');
  assert.equal(result.acceptance.evidence.resolution, 'runtime-top-level-name');
});

test('expected rejected probe passes when known application failure is observed', () => {
  const result = evaluateExecution(contract, {
    expectedAcceptance: 'rejected',
    response: { status: 200, json: { status: 'UNAUTHORIZED' } },
  });
  assert.equal(result.acceptance.result, 'rejected');
  assert.equal(result.expectation.result, 'confirmed');
  assert.equal(result.basicContract.result, 'not-applicable');
  assert.equal(result.result, 'pass');
});

test('validates documented binary response media type and non-empty body', () => {
  const binaryContract: DocumentationContract = {
    documentedResponse: { kind: 'binary', mediaTypes: ['image/*'] },
    successCriteria: { http: '2xx-3xx' },
  };
  const passing = evaluateExecution(binaryContract, {
    expectedAcceptance: 'accepted',
    response: { status: 200, contentType: 'image/png', bodyBytes: 128 },
  });
  assert.equal(passing.basicContract.result, 'confirmed');
  assert.equal(passing.result, 'pass');

  const empty = evaluateExecution(binaryContract, {
    expectedAcceptance: 'accepted',
    response: {
      status: 200,
      contentType: 'image/png',
      bodyBytes: 0,
      bodyText: '',
    },
  });
  assert.equal(empty.basicContract.result, 'contradicted');
  assert.equal(empty.result, 'fail');
});

test('projects missing and network-failed responses as execution errors', () => {
  const missing = evaluateExecution(contract, {
    expectedAcceptance: 'accepted',
  } as never);
  assert.deepEqual(missing.execution, {
    result: 'failed',
    reason: 'No response was recorded.',
    httpStatus: 0,
    jsonParsed: false,
  });
  assert.equal(missing.acceptance.classification, 'no-response');
  assert.equal(missing.basicContract.result, 'not-tested');
  assert.equal(missing.result, 'execution-error');

  const networkFailure = evaluateExecution(contract, {
    expectedAcceptance: 'accepted',
    response: { status: 0, networkError: true, error: 'connection refused' },
  });
  assert.equal(networkFailure.execution.result, 'failed');
  assert.equal(networkFailure.execution.reason, 'connection refused');
  assert.equal(networkFailure.acceptance.classification, 'http-failure');
  assert.equal(networkFailure.result, 'execution-error');
  assert.equal(networkFailure.reason, 'connection refused');
});

test('a 5xx never confirms an expected rejection, even with an application failure body', () => {
  const serverFailure = evaluateExecution(contract, {
    expectedAcceptance: 'rejected',
    response: { status: 500, json: { status: 'UNAUTHORIZED' } },
  });
  assert.equal(serverFailure.acceptance!.result, 'rejected');
  assert.equal(serverFailure.expectation!.result, 'not-tested');
  assert.match(
    String(serverFailure.expectation!.reason),
    /HTTP 500 is a server failure/,
  );
  assert.equal(serverFailure.result, 'indeterminate');

  const gatewayFailure = evaluateExecution(contract, {
    expectedAcceptance: 'rejected',
    response: { status: 503, json: { status: 'UNAUTHORIZED' } },
  });
  assert.equal(gatewayFailure.acceptance!.result, 'unknown');
  assert.equal(
    gatewayFailure.acceptance!.classification,
    'upstream-unavailable',
  );
  assert.equal(gatewayFailure.expectation!.result, 'not-tested');
  assert.equal(gatewayFailure.result, 'indeterminate');
  // A positive probe on a 5xx is still a failure.
  const positive = evaluateExecution(contract, {
    expectedAcceptance: 'accepted',
    response: { status: 500, json: { status: 'ERROR' } },
  });
  assert.equal(positive.expectation.result, 'contradicted');
  assert.equal(positive.result, 'fail');
});

test('client errors and documented application failures still confirm expected rejections', () => {
  for (const response of [
    { status: 400, json: { message: 'bad' } },
    { status: 200, json: { status: 'INVALID_PARAMETERS' } },
  ]) {
    const result = evaluateExecution(contract, {
      expectedAcceptance: 'rejected',
      response,
    });
    assert.equal(
      result.expectation.result,
      'confirmed',
      JSON.stringify(response),
    );
    assert.equal(result.result, 'pass');
  }
  const accepted = evaluateExecution(contract, {
    expectedAcceptance: 'accepted',
    response: { status: 200, json: { status: 'OK' } },
  });
  assert.equal(accepted.expectation.result, 'confirmed');
});

test('ambiguous documented status values do not claim success or rejection', () => {
  const multi: DocumentationContract = {
    successCriteria: {
      applicationStatus: {
        fieldPaths: ['items[].status'],
        successValues: ['OK'],
        failureValues: ['ERROR'],
      },
    },
  };
  const result = evaluateExecution(multi, {
    expectedAcceptance: 'accepted',
    response: {
      status: 200,
      json: { items: [{ status: 'OK' }, { status: 'ERROR' }] },
    },
  });
  assert.equal(result.acceptance?.classification, 'status-unresolved');
  assert.deepEqual(result.acceptance?.evidence, {
    status: 'ambiguous',
    path: 'items[].status',
    values: ['OK', 'ERROR'],
  });
  assert.equal(result.expectation?.result, 'not-tested');
  assert.equal(result.result, 'indeterminate');
});

test('successful response checks distinguish missing JSON and absent documented fields', () => {
  const documented: DocumentationContract = {
    sampleResponses: [{ value: { id: 1 } }],
    documentedResponseFields: [
      { name: 'id', path: 'id', type: 'integer' },
      // Only top-level fields are checked, so this nested path must not produce a check below.
      { name: 'nested', path: 'items[].nested', type: 'string' },
    ],
  };
  const absent = evaluateExecution(documented, {
    expectedAcceptance: 'accepted',
    response: { status: 200 },
  });
  assert.deepEqual(absent.basicContract?.checks, [
    { check: 'json-parses', result: 'contradicted' },
  ]);
  assert.equal(absent.result, 'fail');
  const parsed = evaluateExecution(documented, {
    expectedAcceptance: 'accepted',
    response: { status: 200, json: { other: 1 } },
  });
  assert.deepEqual(parsed.basicContract?.checks, [
    { check: 'json-parses', result: 'confirmed' },
    {
      check: 'documented-top-level-field-observed',
      path: 'id',
      result: 'not-observed',
    },
  ]);
  assert.equal(parsed.result, 'pass');
});

test('binary response checks compare media types and count UTF-8 body bytes', () => {
  const binary: DocumentationContract = {
    documentedResponse: { kind: 'binary', mediaTypes: ['image/*'] },
  };
  const result = evaluateExecution(binary, {
    expectedAcceptance: 'accepted',
    response: { status: 200, contentType: 'TEXT/PLAIN', bodyText: 'é' },
  });
  assert.deepEqual(result.basicContract?.checks, [
    {
      check: 'binary-content-type',
      expected: ['image/*'],
      observed: 'text/plain',
      result: 'contradicted',
    },
    { check: 'binary-body-non-empty', observedBytes: 2, result: 'confirmed' },
  ]);
  assert.equal(result.result, 'fail');
});

test('skipped executions retain their reason and never test acceptance', () => {
  const result = evaluateExecution(contract, {
    expectedAcceptance: 'accepted',
    response: { status: 0, skipped: true, reason: 'No credentials' },
  });
  assert.equal(result.execution?.result, 'skipped');
  assert.equal(result.acceptance?.classification, 'skipped');
  assert.equal(result.expectation?.result, 'not-tested');
  assert.equal(result.basicContract?.result, 'not-tested');
  assert.equal(result.result, 'indeterminate');
  assert.equal(result.reason, 'No credentials');
});
