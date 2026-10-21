import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { redactHeaders, redactUrl, redactDeep } from '../src/redact.js';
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
