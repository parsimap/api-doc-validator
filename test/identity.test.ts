import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, stableId } from '../src/evidence/identity.js';
import type { JsonValue } from '../src/types.js';

test('canonicalizes the RFC 8785 serialization sample', () => {
  assert.equal(
    canonicalJson({
      numbers: [Number('333333333.33333329'), 1e30, 4.5, 2e-3, 1e-27],
      string: '€$\u000f\nA\'B"\\"/',
      literals: [null, true, false],
    }),
    '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\\u000f\\nA\'B\\\"\\\\\\\"/"}',
  );
});

test('sorts the RFC 8785 property-name sample by UTF-16 code units', () => {
  assert.equal(
    canonicalJson({
      '\u20ac': 'Euro Sign',
      '\r': 'Carriage Return',
      '\ufb33': 'Hebrew Letter Dalet With Dagesh',
      '1': 'One',
      '\ud83d\ude00': 'Emoji: Grinning Face',
      '\u0080': 'Control',
      '\u00f6': 'Latin Small Letter O With Diaeresis',
    }),
    '{"\\r":"Carriage Return","1":"One","":"Control","ö":"Latin Small Letter O With Diaeresis","€":"Euro Sign","😀":"Emoji: Grinning Face","דּ":"Hebrew Letter Dalet With Dagesh"}',
  );
});

test('normalizes non-JSON values with JSON.stringify semantics', () => {
  assert.equal(canonicalJson({ a: 1, b: undefined }), '{"a":1}');
  assert.equal(canonicalJson([1, undefined]), '[1,null]');
  assert.equal(
    canonicalJson({
      date: new Date(0),
      custom: { toJSON: () => ({ b: 2, a: 1 }) },
    }),
    '{"custom":{"a":1,"b":2},"date":"1970-01-01T00:00:00.000Z"}',
  );
});

test('keeps a root without a JSON representation distinct from null', () => {
  assert.equal(canonicalJson(undefined), 'undefined');
  assert.equal(
    canonicalJson(() => 1),
    'undefined',
  );
  assert.notEqual(canonicalJson(undefined), canonicalJson(null));
});

test('stable IDs distinguish dates and ignore omitted properties', () => {
  const asJson = (value: unknown) => value as JsonValue;

  assert.notEqual(
    stableId('x', asJson({ date: new Date(0) })),
    stableId('x', asJson({ date: new Date(1e12) })),
  );
  assert.equal(
    stableId('x', asJson({ a: 1, b: undefined })),
    stableId('x', { a: 1 }),
  );
});
