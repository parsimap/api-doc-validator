import test from 'node:test';
import assert from 'node:assert/strict';
import { maskOpenApiValues, redactDeep } from '../src/redact.js';
import {
  collectSensitiveLiterals,
  responseRedactionPolicy,
} from '../src/sensitive-literals.js';
import { maskSubjectValues } from '../src/sensitive-names.js';

const MASK = '[REDACTED]';
const policy = (...names: string[]) => ({
  secrets: [] as string[],
  sensitiveNames: new Set(names),
});

test('literals are collected from schemas and nested values of configured names only', () => {
  type Evidence = Parameters<typeof collectSensitiveLiterals>[0];
  const evidence = [
    {
      subject: {
        kind: 'operation-parameter',
        property: 'schema',
        path: ['query', 'Pin'],
      },
      value: {
        type: 'integer',
        const: 11,
        examples: [12, true, null],
        items: { default: 'in-items' },
        title: 'not a literal',
      },
    },
    {
      subject: {
        kind: 'operation-response-field',
        property: 'example',
        path: ['data.rows[].pin[]'],
      },
      value: 'field-example',
    },
    {
      subject: {
        kind: 'operation-response-field',
        property: 'example',
        path: ['pin.other'],
      },
      value: 'another field',
    },
    {
      subject: { kind: 'operation-response', property: 'schema' },
      value: {
        properties: {
          PIN: { type: 'string', enum: ['in-enum'], description: 'text' },
          list: [{ pin: ['captured', { deep: 13 }] }],
          open: { example: 'public' },
        },
      },
    },
    { subject: { kind: 'operation', property: 'identity' }, value: null },
  ] as unknown as Evidence;
  const config = { redaction: { sensitiveNames: ['PIN'] } } as {
    redaction: { sensitiveNames: string[] };
    runtimeSecrets?: Set<string>;
  };
  collectSensitiveLiterals(evidence, config);
  assert.deepEqual(
    [...config.runtimeSecrets!],
    ['11', '12', 'in-items', 'field-example', 'in-enum', 'captured', '13'],
  );
});

test('a response policy adds only the values stored under sensitive names', () => {
  const base = { ...policy('pin'), secrets: ['known'] };
  assert.equal(responseRedactionPolicy(base, { status: 'OK', n: 1 }), base);
  assert.equal(responseRedactionPolicy(base, undefined), base);
  assert.deepEqual(
    responseRedactionPolicy(base, {
      status: 'OK',
      key: 'ISSUE-1',
      auth: { active: true, level: 'admin' },
      rows: [{ access_token: 'abc', PIN: 42, sig: null }],
    }),
    { ...base, secrets: ['known', 'admin', 'abc', '42'] },
  );
});

test('a claim masks the value its subject marks as sensitive', () => {
  const claim = (kind: string, name: string, property: string) =>
    maskSubjectValues(
      {
        id: 'claim',
        subject: { id: 's', kind, property, path: ['query', name] },
        value: 'v',
        selectedValue: ['s', true],
        values: [{ value: 7, evidenceIds: ['e'] }, 'plain'],
      },
      new Set(['pin']),
    );
  const masked = {
    value: MASK,
    selectedValue: [MASK, true],
    values: [{ value: MASK, evidenceIds: ['e'] }, 'plain'],
  };
  const open = {
    value: 'v',
    selectedValue: ['s', true],
    values: [{ value: 7, evidenceIds: ['e'] }, 'plain'],
  };
  const cases: Array<[string, string, string, object]> = [
    ['operation-parameter', 'sig', 'example', masked],
    ['operation-parameter', 'sig', 'default', masked],
    ['operation-parameter', 'api_key', 'example', masked],
    ['operation-parameter', 'sig', 'enum', open],
    ['operation-parameter', 'sig', 'type', open],
    ['operation-parameter', 'PIN', 'enum', masked],
    ['operation-parameter', 'page', 'example', open],
    ['operation-response-field', 'data.sig', 'example', masked],
    ['operation-response-field', 'data.key', 'example', open],
    ['operation-metadata', 'sig', 'example', open],
  ];
  for (const [kind, name, property, expected] of cases)
    assert.deepEqual(
      { ...claim(kind, name, property), id: undefined, subject: undefined },
      { ...expected, id: undefined, subject: undefined },
      `${kind} ${name} ${property}`,
    );
  const minimal = { subject: { id: 's', kind: 'k', property: 'example' } };
  assert.equal(maskSubjectValues(minimal), minimal);
});

test('contract records mask schema values of sensitive names and keep the schema', () => {
  const contract = {
    parameters: [
      {
        name: 'pin',
        enum: [1, 2],
        allowedValues: ['a'],
        minimum: 5,
        schema: { type: 'integer', enum: [1], example: 3 },
      },
      { name: 'sig', enum: ['v4'], schema: { enum: ['v4'], default: 'x' } },
    ],
    schema: {
      properties: {
        pin: { type: 'integer', enum: [9], example: 9 },
        auth: { type: 'string', enum: ['basic'], examples: ['e'] },
        open: { example: 'shown' },
      },
    },
  };
  assert.deepEqual(redactDeep(contract, policy('pin')), {
    parameters: [
      {
        name: 'pin',
        enum: [MASK, MASK],
        allowedValues: [MASK],
        minimum: 5,
        schema: { type: 'integer', enum: [MASK], example: MASK },
      },
      { name: 'sig', enum: ['v4'], schema: { enum: ['v4'], default: MASK } },
    ],
    schema: {
      properties: {
        pin: { type: 'integer', enum: [MASK], example: MASK },
        auth: { type: 'string', enum: ['basic'], examples: [MASK] },
        open: { example: 'shown' },
      },
    },
  });
});

test('captured fields keep booleans and structure, and numbers equal to a secret are masked', () => {
  const captured = redactDeep(
    {
      body: {
        auth: { active: true, level: 3, none: null, list: ['x', false] },
        token: true,
        pin: 5,
        total: 4711,
        other: 4712,
      },
      examples: 4711,
      latencyMs: 4711,
      default: 4711,
    },
    { ...policy('pin'), secrets: ['4711'] },
  );
  assert.deepEqual(captured, {
    body: {
      auth: { active: true, level: MASK, none: null, list: [MASK, false] },
      token: true,
      pin: MASK,
      total: MASK,
      other: 4712,
    },
    // A count under a plural key and a validator measurement are not captured values.
    examples: 4711,
    latencyMs: 4711,
    default: MASK,
  });
});

test('an OpenAPI document masks sensitive examples and stays a valid schema', () => {
  const document = {
    info: { title: 'token guide' },
    paths: {
      '/a': {
        parameters: [
          { name: 'sig', in: 'query', example: 'e', schema: { enum: ['v'] } },
          { name: 'pin', in: 'query', schema: { type: 'integer', enum: [1] } },
          { name: 'page', in: 'query', example: 2 },
        ],
        headers: { 'X-Auth-Key': { schema: { default: 'h' } } },
        content: {
          schema: {
            properties: {
              token: { type: 'string', example: 't' },
              pin: { type: 'integer', enum: [1] },
              example: { type: 'string', example: 'shown' },
              key: { type: 'string', example: 'ISSUE-1' },
            },
          },
          example: { sig: 'b', key: 'ISSUE-1' },
        },
      },
    },
    components: { securitySchemes: { apiKeyAuth: { type: 'apiKey' } } },
  };
  assert.deepEqual(maskOpenApiValues(document, policy('pin')), {
    ...document,
    paths: {
      '/a': {
        parameters: [
          { name: 'sig', in: 'query', example: MASK, schema: { enum: ['v'] } },
          {
            name: 'pin',
            in: 'query',
            schema: { type: 'integer', enum: [MASK] },
          },
          { name: 'page', in: 'query', example: 2 },
        ],
        headers: { 'X-Auth-Key': { schema: { default: MASK } } },
        content: {
          schema: {
            properties: {
              token: { type: 'string', example: MASK },
              pin: { type: 'integer', enum: [MASK] },
              example: { type: 'string', example: 'shown' },
              key: { type: 'string', example: 'ISSUE-1' },
            },
          },
          example: { sig: MASK, key: 'ISSUE-1' },
        },
      },
    },
  });
});
