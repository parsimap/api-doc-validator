import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveSemanticAssertions, normalizeDocumentedContractValues, parseParameterTokenSection, parseResponseFieldTokenSection } from '../src/semantic.js';
import type { SemanticToken } from '../src/types.js';

const c = (text: string, listDepth?: number): SemanticToken => ({ kind: 'code', text, ...(listDepth === undefined ? {} : { listDepth }) });
const t = (text: string, listDepth?: number): SemanticToken => ({ kind: 'text', text, ...(listDepth === undefined ? {} : { listDepth }) });

test('parses parameter blocks without tables', () => {
  const params = parseParameterTokenSection([
    c('details'), c('boolean'), t('optional'), t('default: false'),
    t('Details are included when true.'),
    c('format'), c('"json" | "csv" | 0 | 1'), t('optional'), t('default: "json"'),
    c('limit'), c('0 | 1 | 2 | 3'), t('optional'), t('default: 0'),
  ], false);
  assert.equal(params.length, 3);
  assert.equal(params[0].name, 'details');
  assert.equal(params[0].type, 'boolean');
  assert.equal(params[0].default, false);
  assert.deepEqual(params[1].allowedValues, ['json', 'csv', '0', '1']);
  assert.equal(params[2].default, 0);
  assert.deepEqual(params[2].allowedValues, [0, 1, 2, 3]);
  assert.equal(params[2].min, 0);
  assert.equal(params[2].max, 3);
});

test('normalizes array containers separately from array items', () => {
  const fields = parseResponseFieldTokenSection([
    c('items'), c('array<Item>'), t('Each member is an item.'), c('items[]: Item'),
    c('score'), c('object'), t('Aggregate item score.'), c('items[].score'),
    c('status'), c('string'), c('status'), t('OK indicates success.'), t('example:'), c('"OK"'),
  ]);
  assert.deepEqual(fields.map((f) => [f.path, f.type]), [
    ['items', 'array'],
    ['items[]', 'object'],
    ['items[].score', 'object'],
    ['status', 'string'],
  ]);
  assert.equal(fields.at(-1).example, 'OK');
});

test('reconstructs nested child paths and never uses example values as paths', () => {
  const fields = parseResponseFieldTokenSection([
    c('items', 1), c('array<Item>', 1), c('items[]: Item', 1),
    c('summary', 2), c('object', 2), c('items[].summary', 2),
    c('minimum', 3), c('number', 3), t('example:', 3), c('12.5', 3),
    c('maximum', 3), c('number', 3), t('example:', 3), c('7.25', 3),
    c('score', 2), c('object', 2), c('items[].score', 2),
    c('value', 3), c('number', 3), t('example:', 3), c('42', 3),
    c('text', 3), c('string', 3), t('example:', 3), c('"42 units"', 3),
    c('groups', 2), c('array<Group>', 2), c('items[].groups[]: Group', 2),
    c('details', 3), c('array<Detail>', 3), c('items[].groups[].details[]: Detail', 3),
  ]);
  const byName = new Map(fields.filter((f) => !f.synthetic).map((f) => [`${f.name}:${f.example ?? ''}`, f]));
  assert.equal(byName.get('minimum:12.5').path, 'items[].summary.minimum');
  assert.equal(byName.get('maximum:7.25').path, 'items[].summary.maximum');
  assert.equal(byName.get('value:42').path, 'items[].score.value');
  assert.equal(byName.get('text:42 units').path, 'items[].score.text');
  assert.equal(typeof fields.find((f) => f.name === 'minimum').example, 'number');
  assert.equal(typeof fields.find((f) => f.name === 'value').example, 'number');
  assert.ok(fields.some((f) => f.path === 'items[].groups' && f.type === 'array'));
  assert.ok(fields.some((f) => f.path === 'items[].groups[]' && f.type === 'object'));
  assert.ok(fields.some((f) => f.path === 'items[].groups[].details' && f.type === 'array'));
  assert.ok(fields.some((f) => f.path === 'items[].groups[].details[]' && f.type === 'object'));
  assert.ok(!fields.some((f) => f.path === '12.5' || f.path === '7.25' || f.path === '42'));
});

test('removes complete multi-word examples from response field descriptions', () => {
  const fields = parseResponseFieldTokenSection([
    c('score_text', 1), c('string', 1),
    t('Human-readable score for display.', 1), t('example:', 1), c('"forty-two units"', 1),
    c('latency_text', 1), c('string', 1),
    t('Human-readable latency for display.', 1), t('example:', 1), c('"two seconds"', 1),
  ]);

  assert.deepEqual(fields.map((field) => ({ name: field.name, description: field.description, example: field.example })), [{
    name: 'score_text',
    description: 'Human-readable score for display.',
    example: 'forty-two units',
  }, {
    name: 'latency_text',
    description: 'Human-readable latency for display.',
    example: 'two seconds',
  }]);
});

test('derives only conservative generic field-presence assertions', () => {
  const assertions = deriveSemanticAssertions([
    { name: 'details', type: 'boolean', description: 'When false, details are not returned. When true, details are included.', evidence: { class: 'documented' } },
  ], [
    { name: 'details', path: 'items[].groups[].details', type: 'array' },
  ]);
  assert.ok(assertions.some((a) => a.when.equals === false && a.assert.operation === 'fieldAbsent'));
  assert.ok(assertions.some((a) => a.when.equals === true && a.assert.operation === 'fieldPresent'));
});


test('does not invent a parent when response hierarchy has no structural or explicit path evidence', () => {
  const fields = parseResponseFieldTokenSection([
    c('metadata'), c('object'), c('items[].groups[].details[].metadata'),
    c('status'), c('string'), t('example:'), c('"OK"'),
  ]);
  const status = fields.find((field) => field.name === 'status');
  assert.equal(status.path, null);
  assert.equal(status.pathConfidence, 'unresolved');
});

test('uses list hierarchy to root a top-level status field instead of inheriting a prior nested parent', () => {
  const fields = parseResponseFieldTokenSection([
    c('items', 1), c('array<Item>', 1), c('items[]: Item', 1),
    c('metadata', 4), c('object', 4), c('items[].groups[].details[].metadata', 4),
    c('points', 5), c('string', 5),
    c('status', 1), c('string', 1), t('example:', 1), c('"OK"', 1),
  ]);
  const status = fields.find((field) => field.name === 'status');
  assert.equal(status.path, 'status');
  assert.equal(status.pathConfidence, 'structural-root');
});

test('normalizes values introduced by final contract overrides', () => {
  const contract = normalizeDocumentedContractValues({
    parameters: [{ name: 'limit', type: 'integer', default: '0', min: '0', max: '3', allowedValues: ['0', '1', '2', '3'] }],
    documentedResponseFields: [{ name: 'value', type: 'number', example: '42' }],
  });
  assert.deepEqual(contract.parameters[0], {
    name: 'limit', type: 'integer', default: 0, min: 0, max: 3, example: undefined, allowedValues: [0, 1, 2, 3],
  });
  assert.equal(contract.documentedResponseFields[0].example, 42);
});

test('parses quoted numeric unions as strings, including array item unions', () => {
  const scalar = parseParameterTokenSection([
    c('type'), c('"100" | "104" | "101" | "121" | "120"'),
  ], true)[0];
  assert.equal(scalar.type, 'string');
  assert.deepEqual(scalar.allowedValues, ['100', '104', '101', '121', '120']);

  const array = parseParameterTokenSection([
    c('category_ids'), c('Array<"100" | "104" | "101" | "121" | "120">'),
  ], false)[0];
  assert.equal(array.type, 'array');
  assert.equal(array.itemsType, 'string');
  assert.deepEqual(array.allowedValues, ['100', '104', '101', '121', '120']);

  const response = parseResponseFieldTokenSection([
    c('type', 1), c('"100" | "104" | "101" | "121" | "120"', 1),
  ])[0];
  assert.equal(response.type, 'string');
  assert.deepEqual(response.allowedValues, ['100', '104', '101', '121', '120']);
});

test('derives no numeric bounds from quoted numeric string unions in any digit system', () => {
  for (const rawType of ['"100" | "104" | "121"', '"۱۰۰" | "۱۰۴" | "۱۲۱"', '"١٠٠" | "١٠٤" | "١٢١"']) {
    const parameter = parseParameterTokenSection([c('code'), c(rawType)], false)[0];
    assert.equal(parameter.type, 'string', rawType);
    assert.ok(parameter.allowedValues?.every((value) => typeof value === 'string'), rawType);
    assert.equal(parameter.min, undefined, rawType);
    assert.equal(parameter.max, undefined, rawType);
  }

  const items = parseParameterTokenSection([c('codes'), c('Array<"۱" | "۲">')], false)[0];
  assert.equal(items.itemsType, 'string');
  assert.deepEqual([items.min, items.max], [undefined, undefined]);

  const numeric = parseParameterTokenSection([c('mode'), c('۰ | ۱ | ۲')], false)[0];
  assert.deepEqual([numeric.type, numeric.allowedValues, numeric.min, numeric.max], ['integer', [0, 1, 2], 0, 2]);
});

test('continues to infer unquoted numeric unions as integers', () => {
  const parameter = parseParameterTokenSection([c('mode'), c('0 | 1 | 2')], false)[0];
  assert.equal(parameter.type, 'integer');
  assert.deepEqual(parameter.allowedValues, [0, 1, 2]);
});

test('recognizes singleton string literal parameter and nested response field types', () => {
  const source = parseParameterTokenSection([c('source'), c('"primary"')], true)[0];
  assert.equal(source.type, 'string');
  assert.equal(source.required, true);
  assert.deepEqual(source.allowedValues, ['primary']);

  const fields = parseResponseFieldTokenSection([
    c('primary', 1), c('object', 1),
    c('code', 2), c('string', 2),
    c('type', 2), c('"primary"', 2),
    c('secondary', 1), c('object', 1),
    c('type', 2), c('"secondary"', 2),
    c('tertiary', 1), c('object', 1),
    c('type', 2), c('"tertiary"', 2),
  ]);
  for (const name of ['primary', 'secondary', 'tertiary']) {
    const field = fields.find((candidate) => candidate.path === `${name}.type`);
    assert.equal(field.type, 'string');
    assert.deepEqual(field.allowedValues, [name]);
  }
});

test('parses balanced nested arrays and derives conditional response presence', () => {
  const fields = parseResponseFieldTokenSection([
    c('scores', 1), c('array<array<number>>', 1), t('always returned', 1),
    c('latencies', 1), c('array<array<number>>', 1), t('only when latencies=true', 1),
  ]);
  assert.ok(fields.some((field) => field.path === 'scores' && field.type === 'array'));
  assert.ok(fields.some((field) => field.path === 'scores[]' && field.type === 'array' && field.itemSchema === 'array<number>'));
  assert.ok(fields.some((field) => field.path === 'scores[][]' && field.type === 'number' && field.itemSchema === 'number'));
  assert.ok(fields.some((field) => field.path === 'latencies[]' && field.type === 'array' && field.itemSchema === 'array<number>'));
  assert.ok(fields.some((field) => field.path === 'latencies[][]' && field.type === 'number' && field.itemSchema === 'number'));

  const assertions = deriveSemanticAssertions([
    { name: 'latencies', type: 'boolean', description: 'Include travel time when true.' },
  ], fields);
  assert.ok(assertions.some((assertion) => assertion.when.parameter === 'latencies'
    && assertion.when.equals === true
    && assertion.assert.path === 'latencies'));
});

test('normalizes Persian and Arabic-Indic digits in documented numeric values only', () => {
  const contract = normalizeDocumentedContractValues({
    documentationUrl: 'https://docs.example.test/items',
    endpoint: { method: 'GET', path: '/items' },
    parameters: [
      { name: 'limit', location: 'query', type: 'integer', example: '۲۵', default: '٠', min: '۱', max: '١٠٠', allowedValues: ['۱', '1', '٢'] },
      { name: 'ratio', location: 'query', type: 'number', example: '۰.۵' },
      { name: 'code', location: 'query', type: 'string', example: '۱۲۳' },
    ],
    documentedResponseFields: [{ name: 'total', path: 'total', type: 'integer', example: '۴۲' }],
  });

  assert.deepEqual(contract.parameters.map((p) => [p.example, p.default ?? null, p.min ?? null, p.max ?? null, p.allowedValues ?? null]), [
    [25, 0, 1, 100, [1, 2]],
    [0.5, null, null, null, null],
    ['۱۲۳', null, null, null, null],
  ]);
  assert.equal(contract.documentedResponseFields[0].example, 42);
});
