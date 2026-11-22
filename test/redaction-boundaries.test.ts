import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectSecrets,
  isCredentialPlaceholder,
  redactDeep,
  redactHeaders,
  redactString,
  redactUrl,
} from '../src/redact.js';

const auth = { headers: {}, query: {} };

test('each metadata shape must match the whole value, so a credential cannot hide beside one', () => {
  const near = [
    'XY2026-10-27T09:11:47Z',
    '2026-10-27T09:11:47ZXY',
    'XY7f3c2a77-1a07-4b7e-9c71-27a7d0e1f777',
    '7f3c2a77-1a07-4b7e-9c71-27a7d0e1f777XY',
    `XY${'a'.repeat(64)}`,
    `${'a'.repeat(64)}XY`,
    'XYclaim-group:d07316ea8bd1183e',
    'claim-group:d07316ea8bd1183eXY',
    'XY1.2.3',
    '1.2.3XY',
    'XYoperation:get:/a',
    'operation:get:/a?k=XY',
    'XY~evidence/a.json',
    'evidence/a.json~XY',
    'a/b/../XY.json',
    'xyPARAMETERS',
  ];
  for (const value of near) {
    const redacted = redactDeep({ field: value }, ['XY', 'xy']).field;
    assert.ok(
      !/xy/i.test(redacted.replace(/\[REDACTED\]/g, '')),
      `${value} -> ${redacted}`,
    );
  }
});

test('metadata shapes keep their full grammar', () => {
  assert.equal(
    redactDeep({ schemaVersion: '10.20.30' }, ['0']).schemaVersion,
    '10.20.30',
  );
  assert.equal(
    redactDeep({ schemaVersion: '1.2.3-beta.1' }, ['e']).schemaVersion,
    '1.2.3-beta.1',
  );
  assert.equal(
    redactDeep({ artifact: 'openapi/spec-1.yml' }, ['1']).artifact,
    'openapi/spec-1.yml',
  );
});

test('only exact pointer, trusted-URL, and content keys change how a value is treated', () => {
  for (const key of ['mypointer', 'pointerish'])
    assert.equal(
      redactDeep({ [key]: 'ops/0/XY' }, ['XY'])[key],
      'ops/0/[REDACTED]',
      key,
    );
  assert.equal(redactDeep({ pointer: 'ops/0/XY' }, ['XY']).pointer, 'ops/0/XY');
  for (const value of ['!ops/XY', 'ops/XY!', 'http://ops/XY'])
    assert.ok(
      redactDeep({ pointer: value }, ['XY']).pointer.includes('[REDACTED]'),
      value,
    );
  assert.equal(
    redactDeep({ note: 'Ops/XY' }, ['XY']).note,
    'Ops/[REDACTED]',
    'a pointer shape needs a pointer key',
  );
  for (const key of ['myurl', 'urlish'])
    assert.equal(
      redactDeep({ [key]: 'http://h1.test/a' }, ['1'])[key],
      'http://h[REDACTED].test/a',
      key,
    );
  assert.equal(
    redactDeep({ url: 'see http://h1.test/a' }, ['1']).url,
    'see http://h[REDACTED].test/a',
    'a trusted URL starts with its scheme',
  );
  assert.equal(
    redactDeep({ note: 'http://h1.test/a' }, ['1']).note,
    'http://h[REDACTED].test/a',
  );
  for (const key of ['myjson', 'jsonish', 'statusValuesMeta'])
    assert.equal(
      redactDeep({ [key]: 'documented-example-1' }, ['1'])[key],
      'documented-example-1',
      key,
    );
});

test('a source revision hash is metadata; other value fields and revision children are content', () => {
  const hash =
    '51f04ee8844b88b94ba5530cbc1671bd9f200e21b68bdc48efc8e3f60608b065';
  assert.equal(
    redactDeep({ revision: { value: hash } }, ['5']).revision.value,
    hash,
  );
  assert.equal(
    redactDeep({ param: { value: 'documented-example-1' } }, ['1']).param.value,
    'documented-example-[REDACTED]',
  );
  assert.equal(
    redactDeep({ revision: { json: 'documented-example-1' } }, ['1']).revision
      .json,
    'documented-example-[REDACTED]',
  );
});

test('metadata tokens are bounded to 512 characters', () => {
  const at = `${'a'.repeat(510)}-1`;
  const over = `${'a'.repeat(600)}-1`;
  assert.equal(redactDeep({ id: at }, ['1']).id, at);
  assert.equal(
    redactDeep({ id: over }, ['1']).id,
    `${'a'.repeat(600)}-[REDACTED]`,
  );
});

test('report text keeps only relative Markdown link targets', () => {
  assert.equal(
    redactString('see (evidence-1.json)', ['1'], 'report'),
    'see (evidence-[REDACTED].json)',
  );
  assert.equal(
    redactString('[x](http://h/a-1.json)', ['1'], 'report'),
    '[x](http://h/a-[REDACTED].json)',
  );
});

test('report prose keeps words that merely contain a short alphabetic secret', () => {
  assert.equal(
    redactString(
      'Indeterminate or untested operations: 25',
      ['test'],
      'report',
    ),
    'Indeterminate or untested operations: 25',
  );
  assert.equal(
    redactString('testing tests protest', ['test'], 'report'),
    'testing tests protest',
  );
});

test('report text still loses a short secret standing on its own or carrying a digit', () => {
  assert.equal(
    redactString('id=test, "test", `test` and test.', ['test'], 'report'),
    'id=[REDACTED], "[REDACTED]", `[REDACTED]` and [REDACTED].',
  );
  // Digits and symbols do not appear in report vocabulary, so such secrets go everywhere.
  assert.equal(
    redactString('xab1y and t-st inside', ['ab1', 't-st'], 'report'),
    'x[REDACTED]y and [REDACTED] inside',
  );
  // Long secrets are removed even inside a word.
  assert.equal(
    redactString('untestedvalue', ['testedvalue'], 'report'),
    'un[REDACTED]',
  );
  // Captured content keeps the strict rule.
  assert.equal(redactString('untested', ['test']), 'un[REDACTED]ed');
});

test('secret collection keeps exact rules for header exclusions, scheme tails, and value types', () => {
  const secrets = collectSecrets({
    auth: {
      headers: {
        'x-accept': 'v-one',
        'accept-token': 'v-two',
        'x-note': 'hello world',
        authorization: 'Bearer  abcdef',
      },
      query: {},
    },
    plugins: [{ module: './p.mjs', secrets: { N: 42 as unknown as string } }],
  });
  assert.deepEqual(secrets, [
    'Bearer  abcdef',
    'hello world',
    'abcdef',
    'v-one',
    'v-two',
  ]);
  assert.deepEqual(collectSecrets({ auth }), []);
});

test('isCredentialPlaceholder trims and recognizes only placeholders', () => {
  assert.equal(isCredentialPlaceholder('  YOUR_API_KEY  '), true);
  assert.equal(isCredentialPlaceholder('real-value'), false);
});

test('percent-decoded assignment names are recognized as credentials', () => {
  assert.equal(redactString('%74oken=abc'), '%74oken=%5BREDACTED%5D');
});

test('the raw form of a secret is matched even when URL encoding differs', () => {
  assert.equal(redactString('x a b y', ['a b']), 'x [REDACTED] y');
});

test('longer short secrets win over their prefixes in one pass', () => {
  assert.equal(redactString('abc', ['ab', 'abc']), '[REDACTED]');
});

test('a six-character secret is long and is replaced inside metadata, every time', () => {
  assert.equal(
    redactDeep({ executionId: 'probe-abcdef-1' }, ['abcdef']).executionId,
    'probe-[REDACTED]-1',
  );
  assert.equal(
    redactDeep({ executionId: 'abcdef-abcdef' }, ['abcdef']).executionId,
    '[REDACTED]-[REDACTED]',
  );
});

test('short secrets touching a redaction marker are still replaced', () => {
  assert.equal(
    redactString('abcdef1', ['abcdef', '1']),
    '[REDACTED][REDACTED]',
  );
  assert.equal(
    redactString('1abcdef', ['abcdef', '1']),
    '[REDACTED][REDACTED]',
  );
});

test('URL redaction handles schemes without an authority and keeps the scheme of authority URLs', () => {
  assert.equal(
    redactUrl('mailto:someone@example.test?subject=1', ['1']),
    'mailto:someone@example.test?subject=[REDACTED]',
  );
  assert.equal(redactUrl('http://h/a', ['tp']), 'http://h/a');
  assert.equal(
    redactUrl('not a url ?token=x', []),
    'not a url ?token=%5BREDACTED%5D',
  );
});

test('defaults never introduce secrets', () => {
  assert.equal(redactString(null), '');
  assert.equal(redactString('Stryker was here'), 'Stryker was here');
  assert.deepEqual(redactHeaders({ a: 'Stryker was here' }), {
    a: 'Stryker was here',
  });
  assert.equal(
    redactUrl('https://h.test/a?q=Stryker%20was%20here'),
    'https://h.test/a?q=Stryker%20was%20here',
  );
  assert.equal(redactDeep('Stryker was here'), 'Stryker was here');
});

test('serialized JSON is trimmed and re-serialized after redaction', () => {
  assert.equal(redactDeep(' {"a": 1}'), '{"a":1}');
});
