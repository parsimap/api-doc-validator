import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCurl } from '../src/request-parser.js';

test('curl --get converts data-urlencode arguments into query parameters', () => {
  const request = parseCurl(`curl --get 'https://api.example.test/catalog/item' \\
    --data-urlencode 'key=YOUR_API_KEY' \\
    --data-urlencode 'ids=alpha|beta' \\
    --data-urlencode 'details=true'`);
  assert.equal(request.method, 'GET');
  const url = new URL(request.url);
  assert.equal(url.searchParams.get('key'), 'YOUR_API_KEY');
  assert.equal(url.searchParams.get('ids'), 'alpha|beta');
  assert.equal(url.searchParams.get('details'), 'true');
});

import { materializeRequest } from '../src/http.js';

test('configured auth.query replaces documented YOUR_API_KEY placeholder', () => {
  const input = parseCurl(`curl --get 'https://api.example.test/catalog/item' --data-urlencode 'key=YOUR_API_KEY' --data-urlencode 'ids=alpha|beta'`);
  const request = materializeRequest(input, { method: 'GET', path: '/catalog/item' }, {
    docsRoot: 'https://docs.example.test/',
    apiBaseUrl: 'https://api.example.test/',
    auth: { query: { key: 'runtime-secret' }, headers: {} },
    request: { userAgent: 'test' },
  });
  const url = new URL(request.url);
  assert.equal(url.searchParams.get('key'), 'runtime-secret');
  assert.equal(url.searchParams.get('ids'), 'alpha|beta');
});
