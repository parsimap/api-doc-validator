import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyCaseFailures } from './triage.mjs';

const known = {
  'known-case': {
    issues: ['ISSUE-1'],
    failures: [{ name: 'expected assertion', source: 'contract' }],
  },
};

test('known assertion signature is accepted', () => {
  const result = classifyCaseFailures(
    [
      {
        id: 'known-case',
        assertions: [
          { name: 'expected assertion', source: 'contract', status: 'fail' },
        ],
      },
    ],
    known,
  );
  assert.equal(result.knownFailing.length, 1);
  assert.deepEqual(result.unexpectedFailures, []);
  assert.deepEqual(result.missingExpectedFailures, []);
});

test('additional failure in a known case is rejected', () => {
  const result = classifyCaseFailures(
    [
      {
        id: 'known-case',
        assertions: [
          { name: 'expected assertion', source: 'contract', status: 'fail' },
          { name: 'new regression', source: 'contract', status: 'fail' },
        ],
      },
    ],
    known,
  );
  assert.deepEqual(
    result.unexpectedFailures.map((item) =>
      item.failures.map((failure) => failure.name),
    ),
    [['new regression']],
  );
});

test('known assertion unexpectedly passing is rejected', () => {
  const result = classifyCaseFailures(
    [
      {
        id: 'known-case',
        assertions: [
          { name: 'expected assertion', source: 'contract', status: 'pass' },
        ],
      },
    ],
    known,
  );
  assert.deepEqual(
    result.missingExpectedFailures.map((item) =>
      item.failures.map((failure) => failure.name),
    ),
    [['expected assertion']],
  );
});

test('failure in an unmapped case is rejected', () => {
  const result = classifyCaseFailures(
    [
      {
        id: 'new-case',
        assertions: [
          { name: 'new regression', source: 'contract', status: 'fail' },
        ],
      },
    ],
    known,
  );
  assert.deepEqual(
    result.unknownFailures.map((item) => item.case),
    ['new-case'],
  );
});
