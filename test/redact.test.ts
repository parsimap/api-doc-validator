import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  collectSecrets,
  redactHeaders,
  redactUrl,
  redactDeep,
  redactString,
} from '../src/redact.js';
import { collectSensitiveLiterals } from '../src/sensitive-literals.js';
import { writeCompactJson, writeJson, writeText } from '../src/output/write.js';
import type { DocumentationContract } from '../src/types.js';

test('redacts sensitive headers and query keys', () => {
  assert.equal(
    redactHeaders({
      Authorization: 'Bearer secret',
      Accept: 'application/json',
    }).Authorization,
    '[REDACTED]',
  );
  assert.match(
    redactUrl('https://api.example.test/x?api_key=abc&x=1'),
    /api_key=%5BREDACTED%5D/,
  );
  assert.equal(
    redactDeep({ token: 'abc', nested: { value: 'ok' } }).token,
    '[REDACTED]',
  );
});

test('redacts plain key query parameters and Postman-style parameter examples', () => {
  const url = redactUrl(
    'https://api.example.test/x?key=secret-value&mode=basic',
    [],
  );
  assert.match(url, /key=%5BREDACTED%5D/);
  const value = redactDeep(
    {
      parameters: [
        { name: 'key', example: 'secret-value' },
        { name: 'mode', example: 'basic' },
      ],
    },
    [],
  );
  assert.equal(value.parameters[0].example, '[REDACTED]');
  assert.equal(value.parameters[1].example, 'basic');
});

test('does not manufacture sensitive defaults and preserves documented credential placeholders', () => {
  const contract: DocumentationContract = {
    parameters: [
      {
        name: 'key',
        required: true,
        example: 'YOUR_API_KEY',
        default: undefined,
      },
    ],
  };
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
  for (const secret of [
    'postman-secret',
    'header-secret',
    'body-secret',
    'form-secret',
  ]) {
    assert.ok(!serialized.includes(secret));
  }
  assert.match(value.evidence.rawUrl, /key=%5BREDACTED%5D/);
  assert.equal(value.evidence.headers[0].value, '[REDACTED]');
  assert.deepEqual(JSON.parse(value.evidence.body), {
    nested: { token: '[REDACTED]' },
    safe: 'ok',
  });
});

test('sanitizes JSON and text at the shared disk serialization boundary', async (t) => {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-redaction-'),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const jsonFile = path.join(dir, 'evidence.json');
  const compactJsonFile = path.join(dir, 'openapi-input.json');
  const textFile = path.join(dir, 'review.md');
  const value = {
    nested: { rawUrl: 'https://api.example.test/x?api_key=disk-secret' },
  };

  await writeJson(jsonFile, value, []);
  await writeCompactJson(compactJsonFile, value, []);
  await writeText(textFile, JSON.stringify(value), []);

  for (const file of [jsonFile, compactJsonFile, textFile]) {
    const contents = await fs.readFile(file, 'utf8');
    assert.ok(!contents.includes('disk-secret'));
    assert.match(contents, /REDACTED/);
  }
});

test('collects every configured, plugin, and runtime credential source without collecting placeholders', () => {
  const secrets = collectSecrets({
    auth: {
      headers: {
        authorization: 'Bearer header-token',
        'x-api-key': 'header-api-secret',
      },
      query: { api_key: 'query-secret' },
      token: 'configured-token',
      password: 'configured-password',
      value: 'configured-value',
      securitySchemes: {
        oauth: { type: 'bearer', token: 'mapped-token' },
      },
    },
    plugins: [
      {
        module: './plugin.mjs',
        secrets: { SHORT: 'tiny', LONG: 'plugin-secret' },
      },
    ],
    runtimeSecrets: new Set(['runtime-secret']),
  });
  for (const expected of [
    'Bearer header-token',
    'header-token',
    'header-api-secret',
    'query-secret',
    'configured-token',
    'configured-password',
    'configured-value',
    'mapped-token',
    'tiny',
    'plugin-secret',
    'runtime-secret',
  ]) {
    assert.ok(secrets.includes(expected), expected);
  }
  assert.equal(
    collectSecrets({
      auth: { headers: {}, query: { key: '${API_KEY}' } },
    }).includes('${API_KEY}'),
    false,
  );
});

test('sensitive-name matching covers separator variants without overmatching ordinary names', () => {
  for (const name of [
    'api_key',
    'api-key',
    'apikey',
    'access_token',
    'access-token',
    'accesstoken',
    'authorization',
    'cookie',
    'session',
  ]) {
    assert.equal(
      redactUrl(`https://api.example.test/x?${name}=secret`).includes('secret'),
      false,
      name,
    );
  }
  assert.match(
    redactUrl('https://api.example.test/x?monkey=banana'),
    /monkey=banana/,
  );
  assert.match(
    redactUrl('https://api.example.test/x?keynote=visible'),
    /keynote=visible/,
  );
  assert.deepEqual(
    redactHeaders({ apikey: 'secret', 'x-visible': 'ordinary' }),
    { apikey: '[REDACTED]', 'x-visible': 'ordinary' },
  );
});

test('signed-URL signatures, vendor auth headers, and private keys are redacted by name', () => {
  const urls = [
    'https://a.blob.core.windows.net/c/f?sv=2022&sig=Zm9vYmFyc2VjcmV0',
    'https://s3.amazonaws.com/b/k?X-Amz-Signature=abcdef0123456789&X-Amz-Credential=AKIAEXAMPLE',
    'https://storage.googleapis.com/b/o?X-Goog-Signature=abcdef0123&X-Goog-Credential=svc',
    'https://api.example.test/a?private_key=pk_live_123456&auth=s3cr3tvalue',
    'https://api.example.test/a?signature=abc&credential=xyz&passwd=hunter2&pwd=hunter3',
  ];
  for (const url of urls) {
    const redacted = redactUrl(url);
    for (const value of [
      'Zm9vYmFyc2VjcmV0',
      'abcdef0123456789',
      'AKIAEXAMPLE',
      'abcdef0123',
      'pk_live_123456',
      's3cr3tvalue',
      'hunter2',
      'hunter3',
    ])
      assert.equal(redacted.includes(value), false, `${url} keeps ${value}`);
  }
  // The same names inside free text are credential assignments.
  assert.equal(
    redactString(
      'See https://x.test/f?sig=Zm9vYmFyc2VjcmV0 for the file.',
    ).includes('Zm9vYmFyc2VjcmV0'),
    false,
  );
  assert.deepEqual(
    redactHeaders({
      'X-Auth-Key': 's3cr3tvalue',
      'X-Auth-Email': 'a@example.test',
      'X-Signature': 'abc123def',
      'X-Request-Id': 'visible',
    }),
    {
      'X-Auth-Key': '[REDACTED]',
      'X-Auth-Email': '[REDACTED]',
      'X-Signature': '[REDACTED]',
      'X-Request-Id': 'visible',
    },
  );
  // Whole names only: ordinary fields that merely contain these words stay visible.
  for (const name of [
    'author',
    'signed',
    'design',
    'authors',
    'pwdHint',
    'signatureCount',
  ]) {
    assert.match(
      redactUrl(`https://api.example.test/x?${name}=visible`),
      new RegExp(`${name}=visible`),
      name,
    );
  }
  assert.deepEqual(
    redactDeep({ credentialLocations: ['header:x-key'], author: 'Ada' }),
    { credentialLocations: ['header:x-key'], author: 'Ada' },
  );
});

test('credential assignment redaction consumes the entire value and preserves safe assignments', () => {
  assert.equal(
    redactString('key=secret-value&mode=basic'),
    'key=%5BREDACTED%5D&mode=basic',
  );
  assert.equal(
    redactString('prefix;password=secret-value;suffix=visible'),
    'prefix;password=%5BREDACTED%5D;suffix=visible',
  );
});

test('explicit secret redaction ignores empty entries without skipping real secrets', () => {
  assert.equal(
    redactString('before secret-value after', ['', 'secret-value']),
    'before [REDACTED] after',
  );
});

test('secret collection includes short known credentials while excluding non-credential fields', () => {
  const secrets = collectSecrets({
    auth: {
      headers: { authorization: 'Bearer abcdef', 'x-api-key': 'tiny' },
      query: { key: 'x' },
      token: 'exact6',
      username: 'public-name',
    },
    plugins: [
      {
        module: './plugin.mjs',
        secrets: { EMPTY: '', PLACEHOLDER: '${TOKEN}', SHORT: 'p' },
      },
    ],
    runtimeSecrets: new Set(['runtime']),
  });
  assert.ok(secrets.includes('Bearer abcdef'));
  assert.ok(secrets.includes('abcdef'));
  assert.ok(secrets.includes('exact6'));
  assert.ok(secrets.includes('tiny'));
  assert.ok(secrets.includes('x'));
  assert.ok(
    secrets.includes('p'),
    'declared plugin secrets are collected at any non-zero length',
  );
  assert.ok(!secrets.includes('public-name'));
  assert.ok(!secrets.includes(''));
  assert.ok(!secrets.includes('${TOKEN}'));
});

test('non-credential headers remain visible while every other configured value is a secret at any length', () => {
  const secrets = collectSecrets({
    auth: {
      headers: {
        accept: 'application/json',
        'x-private': 'xy',
        authorization: 'Bearer x',
        'x-api-key': 'k',
      },
      query: { credential: 'qz' },
    },
  });
  assert.ok(!secrets.includes('application/json'));
  assert.ok(
    secrets.includes('xy'),
    'a short value under a custom header name is a credential',
  );
  assert.ok(
    secrets.includes('qz'),
    'a short value under a custom query name is a credential',
  );
  assert.ok(secrets.includes('x'));
  assert.ok(secrets.includes('k'));
  assert.equal(
    redactString('accepts application/json', secrets),
    'accepts application/json',
  );
});

test('short configured static credentials are redacted from URLs, headers, and reflected values', () => {
  const secrets = collectSecrets({
    auth: { headers: { 'X-Private': 'xy' }, query: { credential: 'xy' } },
  });
  assert.equal(
    redactUrl('http://127.0.0.1:43182/widgets?lookup=xy', secrets),
    'http://127.0.0.1:43182/widgets?lookup=[REDACTED]',
  );
  assert.deepEqual(redactHeaders({ 'X-Private': 'xy' }, secrets), {
    'X-Private': '[REDACTED]',
  });
  assert.deepEqual(redactDeep({ ok: true, echo: 'xy' }, secrets), {
    ok: true,
    echo: '[REDACTED]',
  });
});

test('URL-encoded forms of known secrets are redacted wherever they appear', () => {
  const secrets = collectSecrets({
    auth: { headers: {}, query: { credential: 'Ia+Query/37' } },
  });
  assert.equal(
    redactUrl('http://127.0.0.1:43182/widgets?lookup=Ia%2BQuery%2F37', secrets),
    'http://127.0.0.1:43182/widgets?lookup=[REDACTED]',
  );
  assert.deepEqual(
    redactDeep(
      {
        echo: 'Ia+Query/37',
        nested: {
          url: 'http://127.0.0.1:43182/echo?lookup=Ia%2bQuery%2f37',
        },
      },
      secrets,
    ),
    {
      echo: '[REDACTED]',
      nested: { url: 'http://127.0.0.1:43182/echo?lookup=[REDACTED]' },
    },
  );
  const spaced = collectSecrets({
    auth: { headers: {}, query: { credential: 'two words!' } },
  });
  assert.equal(
    redactString('a=two+words%21 b=two%20words!', spaced),
    'a=[REDACTED] b=[REDACTED]',
  );
});

test('an encoded Basic authorization reflected into a nested URL is redacted', () => {
  const basic = `Basic ${Buffer.from('IaUser:Ia+Pass/37').toString('base64')}`;
  const secrets = collectSecrets({
    auth: {
      type: 'basic',
      username: 'IaUser',
      password: 'Ia+Pass/37',
      headers: { authorization: basic },
      query: {},
    },
  });
  const reflected = `http://127.0.0.1:43182/echo?echo=${encodeURIComponent(basic)}`;
  assert.equal(
    redactString(reflected, secrets),
    'http://127.0.0.1:43182/echo?echo=[REDACTED]',
  );
});

test('a one-character credential is redacted from content without corrupting timestamps or identifiers', () => {
  const secrets = collectSecrets({
    auth: { headers: {}, query: {} },
    runtimeSecrets: new Set(['7', '10']),
  });
  const artifact = {
    startedAt: '2026-10-27T09:11:47.274Z',
    completedAt: '2026-10-07T10:10:07+07:00',
    runId: '7f3c2a77-1a07-4b7e-9c71-27a7d0e1f777',
    headers: { 'X-Private': '7' },
    body: '{"ok":true,"credential":"7"}',
    note: 'sent 7 with code 10',
  };
  assert.deepEqual(redactDeep(artifact, secrets), {
    ...artifact,
    headers: { 'X-Private': '[REDACTED]' },
    body: '{"ok":true,"credential":"[REDACTED]"}',
    note: 'sent [REDACTED] with code [REDACTED]',
  });
});

test('timestamps and other metadata shapes returned by an API are content, not validator metadata', () => {
  assert.deepEqual(
    redactDeep({ body: { echo: '2026-10-27T09:11:47Z' } }, ['7']),
    { body: { echo: '2026-10-2[REDACTED]T09:11:4[REDACTED]Z' } },
  );
  assert.deepEqual(
    redactDeep(
      {
        json: { id: '7f3c2a77-1a07-4b7e-9c71-27a7d0e1f777', version: '1.7.0' },
      },
      ['7'],
    ),
    {
      json: {
        id: '[REDACTED]f3c2a[REDACTED][REDACTED]-1a0[REDACTED]-4b[REDACTED]e-9c[REDACTED]1-2[REDACTED]a[REDACTED]d0e1f[REDACTED][REDACTED][REDACTED]',
        version: '1.[REDACTED].0',
      },
    },
  );
  assert.equal(
    redactString('issued at 2026-10-27T09:11:47Z', ['7']),
    'issued at 2026-10-2[REDACTED]T09:11:4[REDACTED]Z',
    'free text keeps no timestamp exemption',
  );
});

test('evidence wrapper references retain short digit matches while captured values remain redacted', () => {
  const id = 'evidence:6da97468182d9e24e0e64ac0';
  const wrapper = {
    evidenceIds: [id],
    value: { evidenceIds: [id], credential: '7' },
    body: { evidenceIds: [id] },
  };
  for (const key of [
    'values',
    'requestExamples',
    'responseExamples',
    'examples',
  ]) {
    const result = redactDeep({ [key]: [wrapper] }, ['7'])[key][0];
    assert.deepEqual(result.evidenceIds, [id]);
    assert.equal(result.value.credential, '[REDACTED]');
    assert.ok(result.value.evidenceIds[0].includes('[REDACTED]'));
    assert.ok(result.body.evidenceIds[0].includes('[REDACTED]'));
    const captured = redactDeep({ body: { [key]: [wrapper] } }, ['7']).body[
      key
    ][0];
    assert.ok(captured.evidenceIds[0].includes('[REDACTED]'));
  }
  assert.ok(
    redactDeep({ values: [wrapper] }, [
      '974681',
    ]).values[0].evidenceIds[0].includes('[REDACTED]'),
  );
});

test('percent escapes match in any mix of upper and lower case', () => {
  const secrets = ['Ia+Query/37'];
  for (const encoded of [
    'Ia%2BQuery%2F37',
    'Ia%2bQuery%2f37',
    'Ia%2bQuery%2F37',
    'Ia%2BQuery%2f37',
  ]) {
    assert.equal(
      redactString(`lookup=${encoded}`, secrets),
      'lookup=[REDACTED]',
      encoded,
    );
    assert.equal(
      redactDeep({ executionId: encoded }, secrets).executionId,
      '[REDACTED]',
      `${encoded} as a whole metadata value`,
    );
  }
  assert.equal(
    redactString('x=%2b%2f', ['+/']),
    'x=[REDACTED]',
    'short secrets match mixed-case escapes too',
  );
});

test('short credentials embedded in surrounding letters or digits are removed from content', () => {
  assert.equal(
    redactString('prefixxysuffix', ['xy']),
    'prefix[REDACTED]suffix',
  );
  assert.equal(redactString('order-17-ok', ['7']), 'order-1[REDACTED]-ok');
  assert.deepEqual(
    redactDeep(
      {
        json: { id: 'prefix-xy-1', status: 'xyz' },
        scalarValues: ['axyb'],
        applicationStatusLiterals: ['zxy'],
      },
      ['xy'],
    ),
    {
      json: { id: 'prefix-[REDACTED]-1', status: '[REDACTED]z' },
      scalarValues: ['a[REDACTED]b'],
      applicationStatusLiterals: ['z[REDACTED]'],
    },
    'metadata-shaped values inside captured content are still content',
  );
  assert.equal(
    redactDeep('documented-example-1', ['1'], 'body'),
    'documented-example-[REDACTED]',
    'a top-level request body is content',
  );
});

test('credential assignment redaction preserves surrounding markup and prose', () => {
  const cases = [
    [
      '<code>https://api.example.test/jobs?key={token}</code></div><div class="mt-1">',
      '<code>https://api.example.test/jobs?key=%5BREDACTED%5D</code></div><div class="mt-1">',
    ],
    [
      '<a href="https://api.example.test/jobs?key=abc">x</a>',
      '<a href="https://api.example.test/jobs?key=%5BREDACTED%5D">x</a>',
    ],
    [
      '{"next":"https://api.example.test/x?key=abc","count":1}',
      '{"next":"https://api.example.test/x?key=%5BREDACTED%5D","count":1}',
    ],
    [
      'See [docs](https://api.example.test/x?token=abc) for more',
      'See [docs](https://api.example.test/x?token=%5BREDACTED%5D) for more',
    ],
  ] as const;
  for (const [input, expected] of cases)
    assert.equal(redactString(input, []), expected, input);
});

test('credential assignment redaction consumes URL punctuation but keeps following assignments', () => {
  assert.equal(
    redactString(
      "https://api.example.test/x?token=a!$'()*+,-.:=@_~/path&amp;page=2",
      [],
    ),
    'https://api.example.test/x?token=%5BREDACTED%5D&amp;page=2',
  );
  assert.equal(
    redactString(
      String.raw`{\"next\":\"https://api.example.test/x?key=abc\",\"count\":1}`,
      [],
    ),
    String.raw`{\"next\":\"https://api.example.test/x?key=%5BREDACTED%5D\",\"count\":1}`,
  );
  assert.equal(
    redactString('https://api.example.test/x?token=ab).cd for', []),
    'https://api.example.test/x?token=%5BREDACTED%5D for',
  );
  assert.equal(
    redactString('<p>x?key=se<cret</p>', []),
    '<p>x?key=%5BREDACTED%5D</p>',
  );
});

test('validator references, IDs, versions, hashes, and vocabulary keep their form under short credentials', () => {
  const artifact = {
    artifact: 'evidence/documented-example-1.json',
    executionId: 'documented-example-1',
    claimGroupId: 'claim-group:d07316ea8bd1183ecfd7c9d8',
    operationId: 'operation:get:/v1/widgets',
    pointer: 'operations/0/responseFields/1/type',
    schemaVersion: '1.1.0',
    revision: {
      kind: 'sha256',
      value: '51f04ee8844b88b94ba5530cbc1671bd9f200e21b68bdc48efc8e3f60608b065',
    },
    readiness: 'review-required',
    code: 'PARAMETERS_UNAVAILABLE',
  };
  assert.deepEqual(redactDeep(artifact, ['1', 're', 'A']), artifact);
});

test('a credential equal to or longer than a metadata token is still redacted there', () => {
  const timestamp = '2026-10-27T09:11:47.274Z';
  assert.deepEqual(
    redactDeep(
      { startedAt: timestamp, json: { issuedAt: `at ${timestamp}` } },
      [timestamp],
    ),
    { startedAt: '[REDACTED]', json: { issuedAt: 'at [REDACTED]' } },
  );
  assert.equal(
    redactDeep('review-required', ['review-required']),
    '[REDACTED]',
    'a whole-value match is redacted at any length',
  );
  assert.equal(
    redactDeep('evidence/secret-abcdef.json', ['secret-abcdef']),
    'evidence/[REDACTED].json',
    'a long secret inside a reference is a leak, not a coincidence',
  );
});

test('validator-built URLs keep their scheme and host; API-supplied URLs keep nothing', () => {
  const secrets = ['1', 'xy'];
  assert.equal(
    redactUrl('http://127.0.0.1:43182/widgets?lookup=1', secrets),
    'http://127.0.0.1:43182/widgets?lookup=[REDACTED]',
  );
  assert.equal(
    redactUrl('https://u:xy@proxy.example.test/echo/prefixxysuffix', secrets),
    'https://u:[REDACTED]@proxy.example.test/echo/prefix[REDACTED]suffix',
  );
  assert.deepEqual(
    redactDeep(
      {
        request: { url: 'http://127.0.0.1:1/a?k=1' },
        json: { next: 'http://127.0.0.1:1/a?k=1' },
      },
      ['1'],
    ),
    {
      request: { url: 'http://127.0.0.1:1/a?k=[REDACTED]' },
      json: {
        next: 'http://[REDACTED]27.0.0.[REDACTED]:[REDACTED]/a?k=[REDACTED]',
      },
    },
  );
});

test('validator reports keep relative artifact links while their text loses short credentials', () => {
  assert.equal(
    redactString(
      '1 decision at 2026-10-01T01:01:01Z ([report](endpoints/get-widgets-1/report.json)) [ext](https://x.test/?k=1)',
      ['1'],
      'report',
    ),
    '[REDACTED] decision at 2026-[REDACTED]0-0[REDACTED]T0[REDACTED]:0[REDACTED]:0[REDACTED]Z ([report](endpoints/get-widgets-1/report.json)) [ext](https://x.test/?k=[REDACTED])',
  );
  assert.equal(
    redactString('[x](endpoints/get-widgets-1/report.json)', ['1']),
    '[x](endpoints/get-widgets-[REDACTED]/report.json)',
    'captured text gets no link exemption',
  );
});

test('one-pass replacement never rewrites a redaction marker that an earlier secret inserted', () => {
  assert.equal(
    redactString('token abcdefgh and E', ['abcdefgh', 'E', 'D']),
    'token [REDACTED] and [REDACTED]',
  );
});

test('deep redaction handles nulls, arrays, JSON values, sensitive parents, and scalar values', () => {
  assert.equal(redactDeep(null), null);
  assert.equal(redactDeep(42), 42);
  assert.deepEqual(redactDeep([{ password: 'secret' }, 'Bearer token-value']), [
    { password: '[REDACTED]' },
    'Bearer [REDACTED]',
  ]);
  assert.equal(redactDeep('value', [], 'authorization'), '[REDACTED]');
  assert.equal(
    redactDeep('{"nested":{"apiKey":"secret"}}'),
    '{"nested":{"apiKey":"[REDACTED]"}}',
  );
  assert.equal(redactDeep('[{"token":"secret"}]'), '[{"token":"[REDACTED]"}]');
  assert.equal(redactDeep('"plain"'), '"plain"');
  assert.equal(redactDeep('42'), '42');
  assert.equal(redactDeep('null'), 'null');
  assert.equal(redactDeep('{not-json'), '{not-json');
});

test('bearer tokens and JWT-shaped values are redacted without consuming surrounding text', () => {
  assert.equal(redactString('Bearer   abcdefgh'), 'Bearer [REDACTED]');
  assert.equal(
    redactString('prefix Bearer abcdefgh, suffix'),
    'prefix Bearer [REDACTED], suffix',
  );
  assert.equal(redactString('eyJabcde.abcdef.ghijkl'), '[REDACTED_JWT]');
  assert.equal(redactString('eyJx.a.b'), 'eyJx.a.b');
});

test('only exact credential placeholders are preserved in sensitive parameter examples', () => {
  for (const placeholder of [
    'YOURKEY',
    'YOUR_API_KEY',
    'YOUR_APIKEY',
    '{{token}}',
    '${TOKEN}',
    '<api key>',
    '<credential for api>',
  ]) {
    const value = redactDeep({ name: 'api_key', example: placeholder });
    assert.equal(value.example, placeholder);
  }
  for (const actual of [
    'prefix YOUR_API_KEY',
    'YOUR_API_KEY suffix',
    'real-secret',
  ]) {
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

test('a redacted value ends where the syntax around it closes (#169)', () => {
  const cases: Array<[string, string]> = [
    [
      'See [docs](https://api.example.test/x?token=abc). Next',
      'See [docs](https://api.example.test/x?token=%5BREDACTED%5D). Next',
    ],
    [
      'See [docs](https://api.example.test/x?token=abc), then',
      'See [docs](https://api.example.test/x?token=%5BREDACTED%5D), then',
    ],
    [
      '(see https://api.example.test/x?token=abc).',
      '(see https://api.example.test/x?token=%5BREDACTED%5D).',
    ],
    [
      '(see https://api.example.test/x?token=abc)!',
      '(see https://api.example.test/x?token=%5BREDACTED%5D)!',
    ],
    // The same rule for every enclosure: the value ends at the matching closer, nested brackets included.
    [
      '[d](https://api.example.test/x?token=a(b)c) ok',
      '[d](https://api.example.test/x?token=%5BREDACTED%5D) ok',
    ],
    [
      '<https://api.example.test/x?token=abc>.',
      '<https://api.example.test/x?token=%5BREDACTED%5D>.',
    ],
    [
      '`https://api.example.test/x?token=abc`.',
      '`https://api.example.test/x?token=%5BREDACTED%5D`.',
    ],
    ['token=abc.', 'token=%5BREDACTED%5D.'],
  ];
  for (const [input, expected] of cases)
    assert.equal(redactString(input, []), expected, input);
  // `)` followed by more value text is still part of the value.
  for (const input of [
    'https://api.example.test/x?token=ab).cd for',
    'https://api.example.test/x?token=ab).cd',
  ])
    assert.doesNotMatch(redactString(input, []), /ab|cd/, input);
});

// #169 review: a closer inside the credential must not end the value early.
test('a closer followed by more token text is part of the redacted value (#169)', () => {
  const cases: Array<[string, string]> = [
    [
      '"https://api.example.test/x?token=ab"cd"',
      '"https://api.example.test/x?token=%5BREDACTED%5D"',
    ],
    [
      '<https://api.example.test/x?token=ab>cd>',
      '<https://api.example.test/x?token=%5BREDACTED%5D>',
    ],
    [
      '[d](https://api.example.test/x?token=ab)cd) ok',
      '[d](https://api.example.test/x?token=%5BREDACTED%5D) ok',
    ],
    [
      '[d](https://api.example.test/x?token=ab)/cd). Next',
      '[d](https://api.example.test/x?token=%5BREDACTED%5D). Next',
    ],
    [
      '<https://api.example.test/x?token=ab>=cd>. Next',
      '<https://api.example.test/x?token=%5BREDACTED%5D>. Next',
    ],
    [
      '`https://api.example.test/x?token=ab`cd`.',
      '`https://api.example.test/x?token=%5BREDACTED%5D`.',
    ],
    // The actual closer is still kept when it is followed by structure or prose.
    [
      '{"url":"https://api.example.test/x?token=abc","next":1}',
      '{"url":"https://api.example.test/x?token=%5BREDACTED%5D","next":1}',
    ],
  ];
  for (const [input, expected] of cases) {
    const output = redactString(input, []);
    assert.equal(output, expected, input);
    assert.doesNotMatch(output, /ab|cd/, input);
  }
});

test('a captured field named key is data in a body and a credential among request parameters', () => {
  assert.deepEqual(
    redactDeep({
      body: { key: 'PROJ-1', items: [{ key: { id: 7 } }], signature: 'abc' },
      query: { key: 'AIza-unregistered', page: '2' },
    }),
    {
      body: {
        key: 'PROJ-1',
        items: [{ key: { id: 7 } }],
        signature: '[REDACTED]',
      },
      query: { key: '[REDACTED]', page: '2' },
    },
  );
});

test('documented literals of configured sensitive parameters become known secrets', () => {
  type Evidence = Parameters<typeof collectSensitiveLiterals>[0];
  type Config = Parameters<typeof collectSensitiveLiterals>[1];
  const item = (
    name: string | undefined,
    property: string,
    value: unknown,
    kind = 'operation-parameter',
  ) => ({
    subject: { kind, property, path: name ? ['query', name] : undefined },
    value,
  });
  const evidence = [
    item('Proof', 'example', 'from-example'),
    item('proof', 'default', 'from-default'),
    item('proof', 'enum', ['from-enum', '', 7, '{{credential}}']),
    item('proof', 'description', 'a description'),
    item('page', 'example', 'another parameter'),
    item(undefined, 'example', 'no name'),
    item('proof', 'example', 'a response field', 'response-field'),
  ] as unknown as Evidence;
  const collect = (config: object) => {
    collectSensitiveLiterals(evidence, config as Config);
    return (config as { runtimeSecrets?: Set<string> }).runtimeSecrets;
  };

  assert.deepEqual(
    [
      ...(collect({
        redaction: { sensitiveNames: ['PROOF'] },
        runtimeSecrets: new Set(['already known']),
      }) ?? []),
    ],
    [
      'already known',
      'from-example',
      'from-default',
      'from-enum',
      '7',
      'a response field',
    ],
  );
  assert.equal(collect({}), undefined);
});
