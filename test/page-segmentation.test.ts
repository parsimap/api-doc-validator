import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPreparedDocumentationPage } from '../src/extract.js';
import {
  assembleOperationContracts,
  mergeSharedSections,
  requestExampleSegmentation,
  type PageContract,
} from '../src/sources/documentation-adapters/page-segmentation.js';
import type { DocumentationPage, RequestInput } from '../src/types.js';

const url = 'https://docs.example.test/item';
const page = (html: string): DocumentationPage => ({ url, html });
const table = (rows: Array<[string, string]>) =>
  `<table><tr><th>Parameter</th><th>Type</th></tr>${rows
    .map(([name, type]) => `<tr><td>${name}</td><td>${type}</td></tr>`)
    .join('')}</table>`;

function contract(overrides: Partial<PageContract>): PageContract {
  return {
    ...extractPreparedDocumentationPage(page('<main><h1>Empty</h1></main>')),
    ...overrides,
  };
}

test('owned facts win over shared facts with the same name or path', () => {
  const ownedRequest: RequestInput = { method: 'GET', url: '/item?a=1' };
  const sharedRequest: RequestInput = { method: 'GET', url: '/item?b=1' };
  const merged = mergeSharedSections(
    contract({
      endpoint: { method: 'GET', path: '/item' },
      isEndpointPage: false,
      parameters: [{ name: 'limit', type: 'integer' }],
      documentedResponseFields: [{ name: 'id', path: 'items[].id' }],
      sampleRequests: [ownedRequest],
      sampleResponses: [],
    }),
    contract({
      parameters: [
        { name: 'limit', type: 'string' },
        { name: 'cursor', type: 'string' },
      ],
      documentedResponseFields: [
        { name: 'id', path: 'items[].id', type: 'string' },
        { name: 'total', path: 'total' },
      ],
      sampleRequests: [sharedRequest],
      sampleResponses: [{ value: { total: 1 } }],
    }),
  );
  assert.deepEqual(
    merged.parameters?.map((parameter) => [parameter.name, parameter.type]),
    [
      ['limit', 'integer'],
      ['cursor', 'string'],
    ],
  );
  assert.deepEqual(
    merged.documentedResponseFields?.map((field) => [field.path, field.type]),
    [
      ['items[].id', undefined],
      ['total', undefined],
    ],
  );
  assert.deepEqual(merged.sampleRequests, [ownedRequest, sharedRequest]);
  // Owned response examples are absent, so the shared ones apply.
  assert.deepEqual(merged.sampleResponses, [{ value: { total: 1 } }]);
  assert.deepEqual(merged.endpoint, { method: 'GET', path: '/item' });
  assert.equal(merged.isEndpointPage, true);
});

test('owned response examples replace shared ones, and no identity means no endpoint page', () => {
  const merged = mergeSharedSections(
    contract({ isEndpointPage: false, sampleResponses: [{ value: 'own' }] }),
    contract({
      parameters: [{ name: 'q' }],
      sampleResponses: [{ value: 'shared' }],
    }),
  );
  assert.deepEqual(merged.sampleResponses, [{ value: 'own' }]);
  assert.equal(merged.endpoint, null);
  assert.equal(merged.isEndpointPage, false);
});

test('request examples segment a page only when they document another method of its path', () => {
  const single = page(
    `<main><h1>Item</h1><pre>GET https://api.example.test/item?limit=1</pre>
    <pre>GET https://api.example.test/other</pre>${table([['limit', 'integer']])}</main>`,
  );
  assert.equal(
    requestExampleSegmentation(
      single,
      extractPreparedDocumentationPage(single),
      null,
    ),
    undefined,
  );

  const shared = page(
    `<main><h1>Item</h1><pre>GET https://api.example.test/item?limit=1</pre>
    <pre>POST https://api.example.test/item</pre>
    <pre>GET https://api.example.test/other</pre>${table([['limit', 'integer']])}</main>`,
  );
  const whole = extractPreparedDocumentationPage(shared);
  const segmentation = requestExampleSegmentation(shared, whole, null);
  assert.ok(segmentation);
  assert.equal(segmentation.sharedPage, true);
  assert.equal(segmentation.shared, shared);
  assert.deepEqual(
    segmentation.operations.map((operation) => [
      operation.endpoint?.method,
      operation.endpoint?.path,
    ]),
    [
      ['GET', '/item'],
      ['POST', '/item'],
    ],
  );
  // The example for another path stays with the selected operation.
  const owners = (whole.sampleRequests ?? []).map((request) =>
    segmentation.operations.findIndex((operation) =>
      operation.ownsRequest?.(request),
    ),
  );
  assert.deepEqual(owners, [0, 1, 0]);
});

test('assembly treats owned sections and identity-only operations the same way for any layout', () => {
  const contracts = assembleOperationContracts(
    {
      sharedPage: false,
      shared: page(`<main>${table([['limit', 'string']])}</main>`),
      operations: [
        {
          owned: {
            page: page(
              `<main><h2>List</h2><pre>GET https://api.example.test/item?limit=1</pre>${table(
                [['limit', 'integer']],
              )}</main>`,
            ),
            hints: {},
          },
        },
        {
          endpoint: { method: 'DELETE', path: '/item', source: 'test' },
          ownsRequest: () => false,
        },
        {
          owned: { page: page('<main><p>No identity.</p></main>'), hints: {} },
        },
      ],
    },
    {},
    null,
  );
  assert.deepEqual(
    contracts.map((item) => item.endpoint?.method),
    ['GET', 'DELETE', undefined],
  );
  const [list, remove, anonymous] = contracts;
  // The owned table wins; the shared one is attributed to both operations with an identity.
  assert.deepEqual(
    list.parameters?.map((parameter) => [parameter.name, parameter.type]),
    [['limit', 'integer']],
  );
  assert.deepEqual(
    remove.parameters?.map((parameter) => [
      parameter.name,
      parameter.type,
      parameter.evidence?.scope,
    ]),
    [['limit', 'string', 'shared']],
  );
  // Two operations share the table, so its query default is not applied.
  assert.equal(remove.parameters?.[0].location, undefined);
  assert.equal(anonymous.parameters?.length ?? 0, 0);
});

test('a segmentation without shared sections extracts each owned section alone', () => {
  const contracts = assembleOperationContracts(
    {
      sharedPage: false,
      operations: [
        {
          owned: {
            page: page(`<main>${table([['q', 'string']])}</main>`),
            hints: {
              endpoint: { method: 'GET', path: '/search', source: 'test' },
            },
          },
        },
      ],
    },
    {},
    null,
  );
  assert.equal(contracts.length, 1);
  assert.equal(contracts[0].parameters?.[0].evidence?.scope, undefined);
});
