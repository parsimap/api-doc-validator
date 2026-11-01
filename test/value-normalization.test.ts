import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDocumentedContractValues } from '../src/value-normalization.js';

test('normalizes values introduced by final contract overrides', () => {
  const contract = normalizeDocumentedContractValues({
    parameters: [
      {
        name: 'limit',
        type: 'integer',
        default: '0',
        min: '0',
        max: '3',
        allowedValues: ['0', '1', '2', '3'],
      },
    ],
    documentedResponseFields: [
      { name: 'value', type: 'number', example: '42' },
    ],
  });
  assert.deepEqual(contract.parameters[0], {
    name: 'limit',
    type: 'integer',
    default: 0,
    min: 0,
    max: 3,
    example: undefined,
    allowedValues: [0, 1, 2, 3],
  });
  assert.equal(contract.documentedResponseFields[0].example, 42);
});

test('normalizes Persian and Arabic-Indic digits in documented numeric values only', () => {
  const contract = normalizeDocumentedContractValues({
    documentationUrl: 'https://docs.example.test/items',
    endpoint: { method: 'GET', path: '/items' },
    parameters: [
      {
        name: 'limit',
        location: 'query',
        type: 'integer',
        example: '۲۵',
        default: '٠',
        min: '۱',
        max: '١٠٠',
        allowedValues: ['۱', '1', '٢'],
      },
      { name: 'ratio', location: 'query', type: 'number', example: '۰.۵' },
      { name: 'code', location: 'query', type: 'string', example: '۱۲۳' },
    ],
    documentedResponseFields: [
      { name: 'total', path: 'total', type: 'integer', example: '۴۲' },
    ],
  });

  assert.deepEqual(
    contract.parameters.map((p) => [
      p.example,
      p.default ?? null,
      p.min ?? null,
      p.max ?? null,
      p.allowedValues ?? null,
    ]),
    [
      [25, 0, 1, 100, [1, 2]],
      [0.5, null, null, null, null],
      ['۱۲۳', null, null, null, null],
    ],
  );
  assert.equal(contract.documentedResponseFields[0].example, 42);
});

test('keeps ambiguous non-ASCII numeric notation as documented strings', () => {
  const contract = normalizeDocumentedContractValues({
    parameters: [
      { name: 'decimal', type: 'number', example: '۱٫۵', default: '۱٫۵' },
      { name: 'grouped', type: 'integer', example: '۱,۰۰۰', min: '۱,۰۰۰' },
      {
        name: 'signed',
        type: 'integer',
        example: '−۱',
        max: '−۱',
        allowedValues: ['−۱', '۰'],
      },
    ],
    documentedResponseFields: [
      { name: 'decimal', type: 'number', example: '۱٫۵' },
      { name: 'grouped', type: 'integer', example: '۱,۰۰۰' },
      { name: 'signed', type: 'integer', example: '−۱' },
    ],
  });

  assert.deepEqual(
    contract.parameters.map((parameter) => [
      parameter.example,
      parameter.default ?? null,
      parameter.min ?? null,
      parameter.max ?? null,
      parameter.allowedValues ?? null,
    ]),
    [
      ['۱٫۵', '۱٫۵', null, null, null],
      ['۱,۰۰۰', null, '۱,۰۰۰', null, null],
      ['−۱', null, null, '−۱', ['−۱', 0]],
    ],
  );
  assert.deepEqual(
    contract.documentedResponseFields.map((field) => field.example),
    ['۱٫۵', '۱,۰۰۰', '−۱'],
  );
});
