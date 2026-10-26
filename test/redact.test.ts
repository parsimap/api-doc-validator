import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { collectSecrets, redactHeaders, redactUrl, redactDeep, redactString } from '../src/redact.js';
import { writeCompactJson, writeJson, writeText } from '../src/util.js';
import type { DocumentationContract } from '../src/types.js';

test('redacts sensitive headers and query keys', () => {
  assert.equal(redactHeaders({ Authorization: 'Bearer secret', Accept: 'application/json' }).Authorization, '[REDACTED]');
  assert.match(redactUrl('https://api.example.test/x?api_key=abc&x=1'), /api_key=%5BREDACTED%5D/);
  assert.equal(redactDeep({ token: 'abc', nested: { value: 'ok' } }).token, '[REDACTED]');
});

test('redacts plain key query parameters and Postman-style parameter examples', () => {
  const url = redactUrl('https://api.example.test/x?key=secret-value&mode=basic', []);
  assert.match(url, /key=%5BREDACTED%5D/);
  const value = redactDeep({ parameters: [{ name: 'key', example: 'secret-value' }, { name: 'mode', example: 'basic' }] }, []);
  assert.equal(value.parameters[0].example, '[REDACTED]');
  assert.equal(value.parameters[1].example, 'basic');
});

test('does not manufacture sensitive defaults and preserves documented credential placeholders', () => {
  const contract: DocumentationContract = { parameters: [{ name: 'key', required: true, example: 'YOUR_API_KEY', default: undefined }] };
  const value = redactDeep(contract, ['runtime-secret']);
  assert.equal(value.parameters[0].example, 'YOUR_API_KEY');
  assert.equal(value.parameters[0].default, undefined);
});

test('recursively redacts credentials embedded in nested URLs, entries, and serialized bodies', () => {
  const value = redactDeep({
    evidence: {
      rawUrl: 'https://api.example.test/x?key=postman-secret&mode=basic',
      headers: [{ name: 'X-API-Key', value: 'header-secret' }],
      body: JSON.stringify({ nested: { token: 'body-secret' }, safe: 'ok' }),
      formBody: 'password=form-secret&safe=ok',
    },
  });
  const serialized = JSON.stringify(value);
  for (const secret of ['postman-secret', 'header-secret', 'body-secret', 'form-secret']) {
    assert.ok(!serialized.includes(secret));
  }
  assert.match(value.evidence.rawUrl, /key=%5BREDACTED%5D/);
  assert.equal(value.evidence.headers[0].value, '[REDACTED]');
  assert.deepEqual(JSON.parse(value.evidence.body), { nested: { token: '[REDACTED]' }, safe: 'ok' });
});

test('sanitizes JSON and text at the shared disk serialization boundary', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'doc-validator-redaction-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const jsonFile = path.join(dir, 'evidence.json');
  const compactJsonFile = path.join(dir, 'openapi-input.json');
  const textFile = path.join(dir, 'review.md');
  const value = { nested: { rawUrl: 'https://api.example.test/x?api_key=disk-secret' } };

  await writeJson(jsonFile, value);
  await writeCompactJson(compactJsonFile, value);
  await writeText(textFile, JSON.stringify(value));

  for (const file of [jsonFile, compactJsonFile, textFile]) {
    const contents = await fs.readFile(file, 'utf8');
    assert.ok(!contents.includes('disk-secret'));
    assert.match(contents, /REDACTED/);
  }
});

test('collects every configured, plugin, and runtime credential source without collecting placeholders', () => {
  const secrets = collectSecrets({
    auth: {
      headers: { authorization: 'Bearer header-token', 'x-api-key': 'header-api-secret' },
      query: { api_key: 'query-secret' },
      token: 'configured-token',
      password: 'configured-password',
      value: 'configured-value',
    },
    plugins: [{ module: './plugin.mjs', secrets: { SHORT: 'tiny', LONG: 'plugin-secret' } }],
    runtimeSecrets: new Set(['runtime-secret']),
  });
  for (const expected of ['Bearer header-token', 'header-token', 'header-api-secret', 'query-secret', 'configured-token', 'configured-password', 'configured-value', 'tiny', 'plugin-secret', 'runtime-secret']) {
    assert.ok(secrets.includes(expected), expected);
  }
  assert.equal(collectSecrets({ auth: { headers: {}, query: { key: '${API_KEY}' } } }).includes('${API_KEY}'), false);
});

test('sensitive-name matching covers separator variants without overmatching ordinary names', () => {
  for (const name of ['api_key', 'api-key', 'apikey', 'access_token', 'access-token', 'accesstoken', 'authorization', 'cookie', 'session']) {
    assert.equal(redactUrl(`https://api.example.test/x?${name}=secret`).includes('secret'), false, name);
  }
  assert.match(redactUrl('https://api.example.test/x?monkey=banana'), /monkey=banana/);
  assert.match(redactUrl('https://api.example.test/x?keynote=visible'), /keynote=visible/);
  assert.deepEqual(redactHeaders({ apikey: 'secret', 'x-visible': 'ordinary' }), { apikey: '[REDACTED]', 'x-visible': 'ordinary' });
});

test('credential assignment redaction consumes the entire value and preserves safe assignments', () => {
  assert.equal(redactString('key=secret-value&mode=basic'), 'key=%5BREDACTED%5D&mode=basic');
  assert.equal(redactString('prefix;password=secret-value;suffix=visible'), 'prefix;password=%5BREDACTED%5D;suffix=visible');
});

test('explicit secret redaction ignores empty entries without skipping real secrets', () => {
  assert.equal(redactString('before secret-value after', ['', 'secret-value']), 'before [REDACTED] after');
});

test('secret collection includes short known credentials while excluding non-credential fields', () => {
  const secrets = collectSecrets({
    auth: {
      headers: { authorization: 'Bearer abcdef', 'x-api-key': 'tiny' },
      query: { key: 'x' },
      token: 'exact6',
      username: 'public-name',
    },
    plugins: [{ module: './plugin.mjs', secrets: { EMPTY: '', PLACEHOLDER: '${TOKEN}', SHORT: 'p' } }],
    runtimeSecrets: new Set(['runtime']),
  });
  assert.ok(secrets.includes('Bearer abcdef'));
  assert.ok(secrets.includes('abcdef'));
  assert.ok(secrets.includes('exact6'));
  assert.ok(secrets.includes('tiny'));
  assert.ok(secrets.includes('x'));
  assert.ok(secrets.includes('p'), 'declared plugin secrets are collected at any non-zero length');
  assert.ok(!secrets.includes('public-name'));
  assert.ok(!secrets.includes(''));
  assert.ok(!secrets.includes('${TOKEN}'));
});

test('ordinary short header values remain visible while short sensitive headers are redacted', () => {
  const secrets = collectSecrets({
    auth: { headers: { accept: 'application/json', 'x-page': '2', authorization: 'Bearer x', 'x-api-key': 'k' }, query: {} },
  });
  assert.ok(!secrets.includes('2'));
  assert.ok(!secrets.includes('application/json'));
  assert.ok(secrets.includes('x'));
  assert.ok(secrets.includes('k'));
  assert.equal(redactString('page 2 accepts application/json', secrets), 'page 2 accepts application/json');
});

test('deep redaction handles nulls, arrays, JSON values, sensitive parents, and scalar values', () => {
  assert.equal(redactDeep(null), null);
  assert.equal(redactDeep(42), 42);
  assert.deepEqual(redactDeep([{ password: 'secret' }, 'Bearer token-value']), [{ password: '[REDACTED]' }, 'Bearer [REDACTED]']);
  assert.equal(redactDeep('value', [], 'authorization'), '[REDACTED]');
  assert.equal(redactDeep('{"nested":{"apiKey":"secret"}}'), '{"nested":{"apiKey":"[REDACTED]"}}');
  assert.equal(redactDeep('[{"token":"secret"}]'), '[{"token":"[REDACTED]"}]');
  assert.equal(redactDeep('"plain"'), '"plain"');
  assert.equal(redactDeep('42'), '42');
  assert.equal(redactDeep('null'), 'null');
  assert.equal(redactDeep('{not-json'), '{not-json');
});

test('bearer tokens and JWT-shaped values are redacted without consuming surrounding text', () => {
  assert.equal(redactString('Bearer   abcdefgh'), 'Bearer [REDACTED]');
  assert.equal(redactString('prefix Bearer abcdefgh, suffix'), 'prefix Bearer [REDACTED], suffix');
  assert.equal(redactString('eyJabcde.abcdef.ghijkl'), '[REDACTED_JWT]');
  assert.equal(redactString('eyJx.a.b'), 'eyJx.a.b');
});

test('only exact credential placeholders are preserved in sensitive parameter examples', () => {
  for (const placeholder of ['YOURKEY', 'YOUR_API_KEY', 'YOUR_APIKEY', '{{token}}', '${TOKEN}', '<api key>', '<credential for api>']) {
    const value = redactDeep({ name: 'api_key', example: placeholder });
    assert.equal(value.example, placeholder);
  }
  for (const actual of ['prefix YOUR_API_KEY', 'YOUR_API_KEY suffix', 'real-secret']) {
    const value = redactDeep({ name: 'api_key', example: actual });
    assert.equal(value.example, '[REDACTED]');
  }
});

test('sensitive parameter value-field matching is exact and covers every supported field', () => {
  const value = redactDeep({
    name: 'access_token',
    value: 'actual-value',
    example: 'actual-example',
    default: 'actual-default',
    currentValue: 'actual-current',
    valueSuffix: 'visible-suffix',
    prefixExample: 'visible-prefix',
  });
  assert.deepEqual(value, {
    name: 'access_token',
    value: '[REDACTED]',
    example: '[REDACTED]',
    default: '[REDACTED]',
    currentValue: '[REDACTED]',
    valueSuffix: 'visible-suffix',
    prefixExample: 'visible-prefix',
  });
});
