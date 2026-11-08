import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCurl,
  parseHttpie,
  parseRequestCode,
} from '../src/request-parser.js';

test('parses supported curl forms without inventing request data', () => {
  const cases = [
    {
      source: 'curl https://api.example.test/items',
      method: 'GET',
      url: 'https://api.example.test/items',
    },
    {
      source: 'curl --url https://api.example.test/items',
      method: 'GET',
      url: 'https://api.example.test/items',
    },
    {
      source: 'curl --url=https://api.example.test/items',
      method: 'GET',
      url: 'https://api.example.test/items',
    },
    {
      source: 'curl -X PUT https://api.example.test/items',
      method: 'PUT',
      url: 'https://api.example.test/items',
    },
    {
      source: 'curl --request=PATCH https://api.example.test/items',
      method: 'PATCH',
      url: 'https://api.example.test/items',
    },
    {
      source: 'curl --request DELETE https://api.example.test/items',
      method: 'DELETE',
      url: 'https://api.example.test/items',
    },
    {
      source: 'curl -X HEAD https://api.example.test/items',
      method: 'HEAD',
      url: 'https://api.example.test/items',
    },
    {
      source: 'curl -X OPTIONS https://api.example.test/items',
      method: 'OPTIONS',
      url: 'https://api.example.test/items',
    },
  ];
  for (const entry of cases) {
    assert.deepEqual(
      parseCurl(entry.source),
      { method: entry.method, url: entry.url, headers: {}, source: 'curl' },
      entry.source,
    );
  }
});

test('parses curl headers, quoting, multiline commands, and body variants', () => {
  const request = parseCurl(`curl 'https://api.example.test/items' \\
    -H 'Content-Type: application/json' \\
    --header="X-Note: a \\"quoted\\" value" \\
    -d '{"a":1}' --data='b=2' --data-raw 'c=3' --data-binary 'd=4'`);
  assert.deepEqual(request, {
    method: 'POST',
    url: 'https://api.example.test/items',
    headers: {
      'Content-Type': 'application/json',
      'X-Note': 'a "quoted" value',
    },
    body: '{"a":1}&b=2&c=3&d=4',
    source: 'curl',
  });
});

test('curl --get retains repeated query keys and repeated data arguments', () => {
  const request = parseCurl(
    `curl -G https://api.example.test/items?existing=1 -d tag=a -d tag=b --data-urlencode 'q=hello world'`,
  );
  const url = new URL(request?.url ?? '');
  assert.deepEqual(url.searchParams.getAll('tag'), ['a', 'b']);
  assert.equal(url.searchParams.get('q'), 'hello world');
  assert.equal(url.searchParams.get('existing'), '1');
  assert.equal(request?.body, undefined);
});

test('direct method and origin-bounded inferred GET syntax have explicit source classifications', () => {
  assert.deepEqual(parseRequestCode('PATCH /v1/items'), {
    method: 'PATCH',
    url: '/v1/items',
    headers: {},
    source: 'method-url',
  });
  assert.deepEqual(
    parseRequestCode('https://api.example.test/v1/items', {
      apiBaseUrl: 'https://api.example.test/v1/',
    }),
    {
      method: 'GET',
      url: 'https://api.example.test/v1/items',
      headers: {},
      source: 'inferred-get',
    },
  );
  assert.deepEqual(
    parseRequestCode('/v1/items', {
      apiBaseUrl: 'https://api.example.test/v1/',
    }),
    {
      method: 'GET',
      url: 'https://api.example.test/v1/items',
      headers: {},
      source: 'inferred-get',
    },
  );
  assert.equal(parseRequestCode('https://api.example.test/v1/items'), null);
  assert.equal(
    parseRequestCode('https://other.example.test/v1/items', {
      apiBaseUrl: 'https://api.example.test/v1/',
    }),
    null,
  );
  assert.equal(
    parseRequestCode('/outside', {
      apiBaseUrl: 'https://api.example.test/v1/',
    }),
    null,
  );
  assert.equal(
    parseRequestCode('https://api.example.test/v1/{item}', {
      apiBaseUrl: 'https://api.example.test/v1/',
    })?.source,
    'inferred-get',
  );
});

test('parses the documented conservative HTTPie subset', () => {
  assert.deepEqual(
    parseHttpie(
      `https PATCH api.example.test/items q==tea X-Trace:abc name=widget count:=2 enabled:=true`,
    ),
    {
      method: 'PATCH',
      url: 'https://api.example.test/items?q=tea',
      headers: { 'X-Trace': 'abc' },
      body: { name: 'widget', count: 2, enabled: true },
      source: 'httpie',
    },
  );
  assert.deepEqual(parseHttpie('http :8080/health'), {
    method: 'GET',
    url: 'http://localhost:8080/health',
    headers: {},
    source: 'httpie',
  });
});

test('HTTPie parsing rejects unsupported, ambiguous, and shell-sensitive tokens', () => {
  for (const source of [
    'http --offline api.example.test/items',
    'http --session=mine api.example.test/items',
    'http api.example.test/items file@payload.json',
    'http POST api.example.test/items name=@name.txt',
    'http POST api.example.test/items data:=@data.json',
    'http api.example.test/items q==@query.txt',
    'http api.example.test/items X-Token:@token.txt',
    'http api.example.test/items value=$TOKEN',
    'http api.example.test/items value=${TOKEN}',
    'http api.example.test/items value=$(whoami)',
    'http api.example.test/items unknown-token',
    'http api.example.test/items count:=not-json',
  ])
    assert.equal(parseHttpie(source), null, source);
});

test('curl parser conservatively refuses malformed commands', () => {
  for (const source of [
    'wget https://api.example.test/items',
    'curl --silent',
    'curl --url',
    'curl -X --url https://api.example.test/items',
    `curl 'https://api.example.test/items`,
    'curl https://[invalid',
    'curl https://api.example.test/items -H invalid-header',
  ])
    assert.equal(parseCurl(source), null, source);
});

test('unsupported curl flags do not alter semantics and shell metacharacters remain inert data', () => {
  const request = parseCurl(
    `curl --silent --compressed --connect-timeout 5 https://api.example.test/items --data 'value=$(touch owned);x=1|cat'`,
  );
  assert.equal(request?.method, 'POST');
  assert.equal(request?.url, 'https://api.example.test/items');
  assert.equal(request?.body, 'value=$(touch owned);x=1|cat');
  assert.deepEqual(request?.headers, {});
});

test('curl --get converts data-urlencode arguments into query parameters', () => {
  const request =
    parseCurl(`curl --get 'https://api.example.test/catalog/item' \\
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
  const input = parseCurl(
    `curl --get 'https://api.example.test/catalog/item' --data-urlencode 'key=YOUR_API_KEY' --data-urlencode 'ids=alpha|beta'`,
  );
  const request = materializeRequest(
    input,
    { method: 'GET', path: '/catalog/item' },
    {
      docsRoot: 'https://docs.example.test/',
      apiBaseUrl: 'https://api.example.test/',
      auth: { query: { key: 'runtime-secret' }, headers: {} },
      request: { userAgent: 'test' },
    },
  );
  const url = new URL(request.url);
  assert.equal(url.searchParams.get('key'), 'runtime-secret');
  assert.equal(url.searchParams.get('ids'), 'alpha|beta');
});
