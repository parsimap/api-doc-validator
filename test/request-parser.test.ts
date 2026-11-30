import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCurl,
  parseHttpie,
  parseRequestBlock,
  parseRequestCode,
  shellCommandSequence,
  splitShellCommands,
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

test('splits shell snippets into simple commands outside quotes', () => {
  assert.deepEqual(
    splitShellCommands(
      `# submit\nA=$(curl -X POST 'https://x.test/a;b' | jq -r .id) && echo "$A"; curl https://x.test/q?a=1&b=2 &\ncurl \\\n  https://x.test/c`,
    ),
    [
      "curl -X POST 'https://x.test/a;b'",
      'jq -r .id',
      'A=$COMMAND_OUTPUT',
      'echo "$A"',
      'curl https://x.test/q?a=1&b=2',
      'curl    https://x.test/c',
    ],
  );
  assert.deepEqual(splitShellCommands('echo "$(curl https://x.test/a)"'), [
    'curl https://x.test/a',
    'echo "$COMMAND_OUTPUT"',
  ]);
  assert.deepEqual(splitShellCommands('echo $((1 + 2))'), ['echo $((1 + 2))']);
  assert.deepEqual(splitShellCommands("echo \\'a"), ["echo \\'a"]);
  assert.equal(splitShellCommands("curl 'https://x.test"), null);
  assert.equal(splitShellCommands('A=$(curl https://x.test'), null);
  assert.equal(splitShellCommands('A=$(curl "https://x.test)'), null);
});

test('parses each request command of a block', () => {
  const parsed = parseRequestBlock(
    `TOKEN=abc curl https://api.example.test/a\nPOST https://api.example.test/b\nhttp PUT https://api.example.test/c\nsome prose`,
  );
  assert.deepEqual(
    parsed.requests.map((request) => `${request.method} ${request.url}`),
    [
      'GET https://api.example.test/a',
      'POST https://api.example.test/b',
      'PUT https://api.example.test/c',
    ],
  );
  assert.deepEqual(parsed.unparsedCommands, []);
});

test('a block with one request command parses as a whole', () => {
  // Without backslashes, the second line continues the same command.
  const parsed = parseRequestBlock(
    "curl -X POST https://api.example.test/a\n  -H 'X-Trace: 1'",
  );
  assert.deepEqual(parsed.requests, [
    {
      method: 'POST',
      url: 'https://api.example.test/a',
      headers: { 'X-Trace': '1' },
      source: 'curl',
    },
  ]);
  assert.deepEqual(
    parseRequestBlock('A=$(curl -s https://api.example.test/a)').requests.map(
      (request) => request.url,
    ),
    ['https://api.example.test/a'],
  );
  assert.deepEqual(parseRequestBlock('{"ok": true}'), {
    requests: [],
    unparsedCommands: [],
    conditionalCommands: [],
  });
  assert.deepEqual(
    parseRequestBlock('curl --bogus\ncurl -H nope https://x.test'),
    { requests: [], unparsedCommands: [], conditionalCommands: [] },
  );
});

test('reports unparsed commands only beside parsed ones', () => {
  const parsed = parseRequestBlock(
    "curl https://api.example.test/a\ncurl -H 'broken' https://api.example.test/b\nGET https://api.example.test/c",
  );
  assert.deepEqual(
    parsed.requests.map((request) => request.url),
    ['https://api.example.test/a', 'https://api.example.test/c'],
  );
  assert.deepEqual(parsed.unparsedCommands, [1]);
});

test('turns shell variables in a request URL into template segments', () => {
  assert.equal(
    parseCurl('curl "https://api.example.test/jobs/$JOB_ID/logs?page=${PAGE}"')
      ?.url,
    'https://api.example.test/jobs/{JOB_ID}/logs?page={PAGE}',
  );
  assert.equal(
    parseRequestCode('GET https://api.example.test/jobs/${JOB_ID}')?.url,
    'https://api.example.test/jobs/{JOB_ID}',
  );
  assert.equal(parseRequestCode('GET /jobs/$JOB_ID')?.url, '/jobs/{JOB_ID}');
  assert.equal(
    parseCurl('curl --get https://api.example.test/jobs/$ID -d a=1')?.url,
    'https://api.example.test/jobs/%7BID%7D?a=1',
  );
  assert.equal(
    parseCurl('curl "https://api.example.test?id=$ID"')?.url,
    'https://api.example.test?id={ID}',
  );
});

test('a single-quoted $name stays literal; unquoted and double-quoted variables become templates (#190)', () => {
  assert.equal(
    parseCurl("curl 'https://api.example.test/products?$top=2'")?.url,
    'https://api.example.test/products?$top=2',
  );
  assert.equal(
    parseCurl('curl "https://api.example.test/products?$top=2"')?.url,
    'https://api.example.test/products?{top}=2',
  );
  assert.equal(
    parseCurl('curl https://api.example.test/jobs/$JOB_ID')?.url,
    'https://api.example.test/jobs/{JOB_ID}',
  );
  assert.equal(
    parseCurl('curl "https://api.example.test/x?q=\\$literal"')?.url,
    'https://api.example.test/x?q=$literal',
  );
  assert.equal(
    parseCurl("curl --url 'https://api.example.test/products?$top=2'")?.url,
    'https://api.example.test/products?$top=2',
  );
  assert.equal(
    parseCurl('curl --url=https://api.example.test/jobs/$JOB_ID')?.url,
    'https://api.example.test/jobs/{JOB_ID}',
  );
});

test('commands record when they run, and a fallback after || is not an executable request (#190)', () => {
  assert.deepEqual(
    (
      shellCommandSequence('curl a || curl b && curl c; curl d | jq .') ?? []
    ).map((entry) => [entry.command, entry.condition]),
    [
      ['curl a', 'always'],
      ['curl b', 'on-failure'],
      ['curl c', 'on-success'],
      ['curl d', 'always'],
      ['jq .', 'always'],
    ],
  );
  const fallback = parseRequestBlock(
    "curl -f https://api.example.test/widgets || curl 'https://api.example.test/widgets?fallback=1'",
  );
  assert.deepEqual(
    fallback.requests.map((request) => request.url),
    ['https://api.example.test/widgets'],
  );
  assert.deepEqual(fallback.conditionalCommands, [1]);
  const only = parseRequestBlock(
    'test -f cached.json || curl https://api.example.test/widgets',
  );
  assert.deepEqual(only, {
    requests: [],
    unparsedCommands: [],
    conditionalCommands: [0],
  });
  // A fallback inside a substitution stays a fallback within an `&&` step.
  const nested = parseRequestBlock(
    'curl -X POST https://api.example.test/jobs && ID=$(curl -f https://api.example.test/jobs/1 || curl https://api.example.test/jobs/latest) && curl https://api.example.test/done',
  );
  assert.deepEqual(
    nested.requests.map((request) => request.url),
    [
      'https://api.example.test/jobs',
      'https://api.example.test/jobs/1',
      'https://api.example.test/done',
    ],
  );
  assert.deepEqual(nested.conditionalCommands, [2]);
  // `&&` steps still run in a successful workflow, so they stay requests.
  assert.equal(
    parseRequestBlock(
      'curl -X POST https://api.example.test/jobs && curl https://api.example.test/jobs/1',
    ).requests.length,
    2,
  );
});

test('curl option grammar: attached values, --json, forms, --head and --data-ascii (#171)', () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    [
      'curl -XDELETE https://api.x.test/a/1',
      { method: 'DELETE', url: 'https://api.x.test/a/1', headers: {} },
    ],
    [
      `curl --json '{"a":1}' https://api.x.test/a`,
      {
        method: 'POST',
        url: 'https://api.x.test/a',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: '{"a":1}',
      },
    ],
    [
      'curl -F file=@a.png https://api.x.test/upload',
      { method: 'POST', url: 'https://api.x.test/upload', headers: {} },
    ],
    [
      'curl -I https://api.x.test/a',
      { method: 'HEAD', url: 'https://api.x.test/a', headers: {} },
    ],
    [
      'curl --head https://api.x.test/a',
      { method: 'HEAD', url: 'https://api.x.test/a', headers: {} },
    ],
    [
      `curl -H'Accept: json' https://api.x.test/a`,
      {
        method: 'GET',
        url: 'https://api.x.test/a',
        headers: { Accept: 'json' },
      },
    ],
    [
      'curl https://api.x.test/a -X PUT --data-ascii x=1',
      { method: 'PUT', url: 'https://api.x.test/a', headers: {}, body: 'x=1' },
    ],
    [
      'curl -sSL -dx=1 https://api.x.test/a',
      { method: 'POST', url: 'https://api.x.test/a', headers: {}, body: 'x=1' },
    ],
    [
      'curl -sXPATCH https://api.x.test/a',
      { method: 'PATCH', url: 'https://api.x.test/a', headers: {} },
    ],
    [
      `curl --json '{"a":1}' -H 'content-type: application/merge-patch+json' -X PATCH https://api.x.test/a`,
      {
        method: 'PATCH',
        url: 'https://api.x.test/a',
        headers: {
          'content-type': 'application/merge-patch+json',
          Accept: 'application/json',
        },
        body: '{"a":1}',
      },
    ],
    [
      'curl -A probe/1 -b session=abc --oauth2-bearer tkn https://api.x.test/a',
      {
        method: 'GET',
        url: 'https://api.x.test/a',
        headers: {
          'User-Agent': 'probe/1',
          Cookie: 'session=abc',
          Authorization: 'Bearer tkn',
        },
      },
    ],
    [
      'curl -o out.json -u user:pass -- https://api.x.test/a',
      { method: 'GET', url: 'https://api.x.test/a', headers: {} },
    ],
  ];
  for (const [source, expected] of cases)
    assert.deepEqual(
      parseCurl(source),
      { ...expected, source: 'curl' },
      source,
    );
});

test('curl options the parser does not model leave the command unparsed (#171)', () => {
  for (const source of [
    'curl --frobnicate https://api.x.test/a',
    'curl -T payload.bin https://api.x.test/a',
    'curl -sZ https://api.x.test/a',
    'curl --silent=yes https://api.x.test/a',
    'curl -X',
    `curl --json '{}' -d a=1 https://api.x.test/a`,
    'curl -F a=1 -d b=2 https://api.x.test/a',
    `curl -G --json '{}' https://api.x.test/a`,
    // -I selects HEAD, which curl refuses to combine with a body.
    'curl -I -d x=1 https://api.x.test/items',
    `curl -I --json '{}' https://api.x.test/items`,
    'curl -I -F a=1 https://api.x.test/items',
  ])
    assert.equal(parseCurl(source), null, source);
  assert.deepEqual(
    parseRequestBlock(
      'curl https://api.x.test/a\ncurl --frobnicate https://api.x.test/b',
    ).unparsedCommands,
    [1],
  );
});

test('-X decides the method and -G only moves data, which keeps its command-line order (#171)', () => {
  assert.deepEqual(
    parseCurl('curl -G -X DELETE -d x=1 https://api.x.test/items'),
    {
      method: 'DELETE',
      url: 'https://api.x.test/items?x=1',
      headers: {},
      source: 'curl',
    },
  );
  assert.equal(
    parseCurl(
      "curl -d a=1 --data-urlencode 'b=x y' -d c=2 https://api.x.test/a",
    )?.body,
    'a=1&b=x+y&c=2',
  );
  assert.equal(
    parseCurl(
      "curl -G -d a=1 --data-urlencode 'q=x y&z' https://api.x.test/a?k=v",
    )?.url,
    'https://api.x.test/a?k=v&a=1&q=x+y%26z',
  );
  assert.equal(
    parseCurl("curl --data-urlencode '=x y' https://api.x.test/a")?.body,
    'x+y',
  );
  for (const source of [
    'curl --data-urlencode @payload.txt https://api.x.test/a',
    'curl --data-urlencode name@payload.txt https://api.x.test/a',
  ])
    assert.equal(parseCurl(source), null, source);
});

test('-G moves data out of the body, so it combines with -I (#171)', () => {
  assert.deepEqual(parseCurl('curl -G -I -d x=1 https://api.x.test/items'), {
    method: 'HEAD',
    url: 'https://api.x.test/items?x=1',
    headers: {},
    source: 'curl',
  });
});

// #190 review: a success guard the validator cannot evaluate leaves the request conditional.
test('a request after && runs only when its guard is a request in the same workflow (#190)', () => {
  const urls = (code: string) => {
    const parsed = parseRequestBlock(code);
    return [
      parsed.requests.map((request) => request.url),
      parsed.conditionalCommands,
    ];
  };
  assert.deepEqual(urls('false && curl https://api.example.test/never'), [
    [],
    [0],
  ]);
  assert.deepEqual(
    urls(
      'false && curl https://api.example.test/first && curl https://api.example.test/second; curl https://api.example.test/independent',
    ),
    [['https://api.example.test/independent'], [0, 1]],
  );
  assert.deepEqual(
    urls(
      'false && curl https://api.example.test/first | curl https://api.example.test/piped && curl https://api.example.test/second',
    ),
    [[], [0, 1, 2]],
  );
  assert.deepEqual(
    urls('test -f cache.json && curl https://api.example.test/maybe'),
    [[], [0]],
  );
  // A request guard is the documented workflow: submit, then poll.
  assert.deepEqual(
    urls(
      'curl -X POST https://api.example.test/jobs && curl https://api.example.test/jobs/1',
    ),
    [['https://api.example.test/jobs', 'https://api.example.test/jobs/1'], []],
  );
  // A pipeline and an assignment pass on the request inside them.
  assert.deepEqual(
    urls(
      'curl https://api.example.test/a | jq .id && curl https://api.example.test/b',
    ),
    [['https://api.example.test/a', 'https://api.example.test/b'], []],
  );
  assert.deepEqual(
    urls(
      'ID=$(curl https://api.example.test/a) && curl https://api.example.test/b',
    ),
    [['https://api.example.test/a', 'https://api.example.test/b'], []],
  );
  // A guard that is not a request, even after a request, makes the next step conditional.
  assert.deepEqual(
    urls(
      'curl https://api.example.test/a; grep -q ok out.txt && curl https://api.example.test/b',
    ),
    [['https://api.example.test/a'], [1]],
  );
});
