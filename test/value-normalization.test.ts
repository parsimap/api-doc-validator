import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arrayInnerType,
  isTypeExpression,
  normalizeDocumentedContractValues,
  normalizeDocumentedType,
} from '../src/value-normalization.js';
import { extractDocumentationPage } from '../src/extract.js';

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

test('type labels are matched as whole tokens from one vocabulary (#175)', () => {
  const cases: Array<[string, string]> = [
    ['Point', 'point'],
    ['interval', 'interval'],
    ['paint', 'paint'],
    ['jsonpath', 'jsonpath'],
    ['uint64', 'integer'],
    ['long', 'integer'],
    ['integer (int64)', 'integer'],
    ['float', 'number'],
    ['double', 'number'],
    ['uuid', 'string'],
    ['date-time', 'string'],
    ['string <date-time>', 'string'],
    ['string[]', 'array'],
    ['List<String>', 'array'],
    ['Array of objects', 'array'],
    ['[integer]', 'array'],
    ['Map<string, integer>', 'object'],
    ['number | null', 'number'],
    ['string?', 'string'],
    ['nullable boolean', 'boolean'],
    ['"json" | "csv"', 'string'],
    ['0 | 1 | 2', 'integer'],
  ];
  for (const [label, type] of cases)
    assert.equal(normalizeDocumentedType(label), type, label);
  assert.equal(arrayInnerType('Array of objects'), 'object');
  assert.equal(arrayInnerType('List<String>'), 'String');
  assert.equal(arrayInnerType('string[]'), 'string');
  assert.equal(arrayInnerType('array<array<string>>'), 'array<string>');
  assert.equal(isTypeExpression('long'), true);
  assert.equal(isTypeExpression('Point'), false);
  // Object.prototype members are unknown labels, not types.
  for (const label of [
    'constructor',
    '__proto__',
    'toString',
    'hasOwnProperty',
  ])
    assert.equal(isTypeExpression(label), false, label);
  assert.equal(normalizeDocumentedType('__proto__'), '__proto__');
  assert.equal(normalizeDocumentedType('constructor'), 'constructor');
  assert.equal(
    normalizeDocumentedType('constructor(int64)'),
    'constructor(int64)',
  );
});

test('tables and semantic sections give a label the same type (#175)', () => {
  const labels = [
    'string',
    'integer',
    'array<string>',
    'number | null',
    'long',
    'float',
    'double',
    'uuid',
    'string[]',
    'date-time',
    'List<String>',
  ];
  const section = extractDocumentationPage({
    url: 'https://docs.example.test/items',
    html: `<main><h1>Items</h1><pre>GET https://api.example.test/items</pre>
      <h2>Required parameters</h2><ul>${labels
        .map(
          (label, i) =>
            `<li><code>p${i}</code> <code>${label.replace(/</g, '&lt;')}</code> value</li>`,
        )
        .join('')}</ul></main>`,
  });
  const table = extractDocumentationPage({
    url: 'https://docs.example.test/items',
    html: `<main><h1>Items</h1><pre>GET https://api.example.test/items</pre>
      <table><tr><th>Parameter</th><th>Type</th><th>Description</th></tr>${labels
        .map(
          (label, i) =>
            `<tr><td>p${i}</td><td>${label.replace(/</g, '&lt;')}</td><td>value</td></tr>`,
        )
        .join('')}</table></main>`,
  });
  const types = (contract: typeof section) => {
    assert.ok(contract.parameters, 'the page yields a parameter collection');
    return Object.fromEntries(contract.parameters.map((p) => [p.name, p.type]));
  };
  assert.equal(section.parameters?.length, labels.length);
  assert.deepEqual(types(section), types(table));
  assert.deepEqual(types(section), {
    p0: 'string',
    p1: 'integer',
    p2: 'array',
    p3: 'number',
    p4: 'integer',
    p5: 'number',
    p6: 'number',
    p7: 'string',
    p8: 'array',
    p9: 'string',
    p10: 'array',
  });
});
