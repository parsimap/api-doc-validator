import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultProviderRegistry,
  htmlDocumentationSource,
} from '../src/sources/default-registry.js';
import { uncoveredIdentityCandidates } from '../src/run/uncovered-identities.js';
import { hasUnresolvedPlaceholder } from '../src/execution-safety.js';
import { requestExampleSummary } from '../src/sources/documentation-adapters/semantic-html.js';
import { extractPreparedDocumentationPage } from '../src/extract.js';

const POST =
  'curl -X POST https://api.example.test/jobs -H \'Content-Type: application/json\' -d \'{"input":"a"}\'';

function page(code: string): string {
  const escaped = code.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<html><body><main><h1>Jobs</h1><h2>Request</h2><pre><code class="language-bash">${escaped}</code></pre><h2>Response fields</h2><table><tr><th>Name</th><th>Type</th></tr><tr><td>id</td><td>string</td></tr></table></main></body></html>`;
}

async function extract(...codeBlocks: string[]) {
  const html = page(codeBlocks[0]).replace(
    '</main>',
    codeBlocks
      .slice(1)
      .map(
        (code) =>
          `<pre><code class="language-bash">${code.replace(/&/g, '&amp;')}</code></pre>`,
      )
      .join('') + '</main>',
  );
  const result = await createDefaultProviderRegistry().extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/jobs',
      html,
      contentType: 'text/html',
    }),
  );
  const subjects = new Set(result.evidence.map((item) => item.subject.id));
  const codes = result.diagnostics.map((diagnostic) => diagnostic.code);
  return { result, subjects, codes };
}

function sampleRequests(
  result: Awaited<ReturnType<typeof extract>>['result'],
): string[] {
  return result.operationCandidates.flatMap((candidate) =>
    (candidate.contract.sampleRequests ?? []).map(
      (request) => `${request.method} ${request.url}`,
    ),
  );
}

test('keeps every request of a block with several plain commands', async () => {
  const { result, subjects, codes } = await extract(
    `${POST}\ncurl https://api.example.test/jobs/123`,
  );
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    ['operation:post:/jobs'],
  );
  assert.deepEqual(sampleRequests(result), [
    'POST https://api.example.test/jobs',
  ]);
  assert.ok(subjects.has('operation:get:/jobs/123#method'));
  assert.ok(subjects.has('operation:get:/jobs/123#path'));
  assert.ok(codes.includes('REQUEST_EXAMPLE_OPERATION_MISMATCH'));
  assert.ok(!codes.includes('REQUEST_EXAMPLE_UNPARSED'));
});

test('matches the result of the same requests in separate blocks', async () => {
  const combined = await extract(
    `${POST}\ncurl https://api.example.test/jobs/123`,
  );
  const separate = await extract(
    POST,
    'curl https://api.example.test/jobs/123',
  );
  assert.deepEqual(
    sampleRequests(combined.result),
    sampleRequests(separate.result),
  );
  assert.deepEqual(
    [...combined.subjects].sort(),
    [...separate.subjects].sort(),
  );
});

test('keeps both requests of a shell workflow and templates the captured value', async () => {
  const { result, subjects, codes } = await extract(
    `JOB_ID=$(${POST} | jq -r .id)\ncurl -s "https://api.example.test/jobs/$JOB_ID"`,
  );
  assert.deepEqual(sampleRequests(result), [
    'POST https://api.example.test/jobs',
  ]);
  assert.ok(subjects.has('operation:get:/jobs/{JOB_ID}#method'));
  assert.ok(subjects.has('operation:get:/jobs/{JOB_ID}#path'));
  assert.ok(!codes.includes('REQUEST_EXAMPLE_UNPARSED'));

  // The polling operation is listed without a contract, so planning sends no request for it.
  const [listed] = uncoveredIdentityCandidates(
    result.evidence,
    [result.source],
    result.operationCandidates,
  );
  assert.equal(listed.id, 'operation:get:/jobs/{JOB_ID}');
  assert.equal(
    listed.contract.planningBlock?.code,
    'OPERATION_CONTRACT_UNAVAILABLE',
  );
});

test('keeps every request of an && chain', async () => {
  const { result, subjects, codes } = await extract(
    `${POST} && curl https://api.example.test/jobs/123`,
  );
  assert.deepEqual(sampleRequests(result), [
    'POST https://api.example.test/jobs',
  ]);
  assert.ok(subjects.has('operation:get:/jobs/123#path'));
  assert.ok(!codes.includes('REQUEST_EXAMPLE_UNPARSED'));
});

test('keeps the parsed request and names the unparsed command of a mixed block', async () => {
  const { result, codes } = await extract(
    `${POST}\ncurl 'https://api.example.test/jobs/1' -H 'broken'`,
  );
  assert.deepEqual(sampleRequests(result), [
    'POST https://api.example.test/jobs',
  ]);
  assert.ok(codes.includes('REQUEST_EXAMPLE_UNPARSED'));
  const unparsed = result.diagnostics.find(
    (diagnostic) => diagnostic.code === 'REQUEST_EXAMPLE_UNPARSED',
  );
  assert.deepEqual(unparsed?.details, {
    count: 1,
    codeBlockIndexes: [0],
    unparsedRequestCommands: [{ codeBlockIndex: 0, commandIndexes: [1] }],
  });
  assert.match(unparsed?.message ?? '', /1 of them only in part/);
});

test('a request carrying a shell variable is never executable as written', () => {
  for (const url of [
    'https://api.example.test/jobs/{JOB_ID}',
    'https://api.example.test/jobs?id={JOB_ID}',
  ])
    assert.equal(
      hasUnresolvedPlaceholder({ method: 'GET', url, headers: {} }),
      true,
      url,
    );
});

test('counts every unparsed request command toward the detected examples', () => {
  const summary = (code: string) =>
    requestExampleSummary(
      extractPreparedDocumentationPage(
        { url: 'https://docs.example.test/jobs', html: page(code) },
        {},
      ),
    );
  assert.deepEqual(
    summary(
      `${POST}\ncurl 'https://api.example.test/jobs/1' -H 'broken'\ncurl 'https://api.example.test/jobs/2' -H 'broken'`,
    ),
    { detected: 3, parsed: 1 },
  );
  // A block with no parsed request still counts once.
  assert.deepEqual(
    summary("curl 'https://api.example.test/jobs/1' -H 'broken'"),
    { detected: 1, parsed: 0 },
  );
});

test('a fallback after || is reported as conditional, not unparsed, and is not an example (#190)', async () => {
  const { result, codes } = await extract(
    "curl -f https://api.example.test/jobs || curl 'https://api.example.test/jobs?fallback=1'",
  );
  assert.ok(codes.includes('REQUEST_EXAMPLE_CONDITIONAL'), codes.join(', '));
  assert.ok(!codes.includes('REQUEST_EXAMPLE_UNPARSED'), codes.join(', '));
  const requests = result.operationCandidates.flatMap(
    (candidate) => candidate.contract.sampleRequests ?? [],
  );
  assert.deepEqual(
    requests.map((request) => request.url),
    ['https://api.example.test/jobs'],
  );
});

test('examples that differ only in a header are distinct requests (#190)', () => {
  const contract = extractPreparedDocumentationPage({
    url: 'https://docs.example.test/jobs',
    html: page(
      "curl https://api.example.test/jobs -H 'X-Format: summary'\ncurl https://api.example.test/jobs -H 'X-Format: full'",
    ),
  });
  assert.deepEqual(
    (contract.sampleRequests ?? []).map(
      (request) => request.headers?.['X-Format'],
    ),
    ['summary', 'full'],
  );
});
