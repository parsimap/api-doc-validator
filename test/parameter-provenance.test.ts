import test from 'node:test';
import assert from 'node:assert/strict';
import { parameterProvenance } from '../src/output/parameter-provenance.js';
import { reviewMarkdown, type ReviewOpenApiInput } from '../src/report.js';
import type { EvidenceItem, SourceDescriptor } from '../src/evidence/model.js';
import type { ContractParameter } from '../src/contracts/model.js';

const source = (id: string, kind: string, label?: string) =>
  ({ id, kind, ...(label ? { label } : {}) }) as SourceDescriptor;

const item = (
  id: string,
  sourceId: string,
  property: string,
  value: unknown,
): EvidenceItem =>
  ({
    id,
    subject: { id: `s:${id}`, kind: 'operation-parameter', property },
    value,
    source: { sourceId },
  }) as unknown as EvidenceItem;

const ledger = {
  sources: [
    source('page', 'documentation/html'),
    source('collection', 'collection/postman', 'Postman collection'),
  ],
  evidence: [
    item('e1', 'page', 'name', 'key'),
    item('e2', 'collection', 'name', 'key'),
    item('e3', 'collection', 'description', 'parameter'),
    item('e4', 'page', 'name', 'request_id'),
    item('e5', 'page', 'type', 'string'),
  ],
};

const parameter = (name: string, evidenceIds: string[]): ContractParameter => ({
  name,
  location: 'query',
  evidenceIds,
});

test('attributes each parameter and description to the sources that state it', () => {
  assert.deepEqual(
    parameterProvenance(
      {
        parameters: [
          parameter('key', ['e1', 'e2', 'e3']),
          parameter('request_id', ['e4', 'e5', 'missing']),
        ],
      },
      ledger,
    ),
    {
      'query:key': {
        sources: ['Postman collection', 'documentation/html'],
        descriptions: [{ value: 'parameter', sources: ['Postman collection'] }],
      },
      'query:request_id': {
        sources: ['documentation/html'],
        descriptions: [],
      },
    },
  );
});

test('review.md labels where each displayed description came from', () => {
  const input: ReviewOpenApiInput = {
    parameters: [
      { name: 'key', in: 'query', description: 'parameter' },
      { name: 'request_id', in: 'query', description: 'شناسه درخواست' },
      { name: 'other', in: 'header' },
    ],
  };
  const provenance = parameterProvenance(
    {
      parameters: [
        parameter('key', ['e1', 'e2', 'e3']),
        parameter('request_id', ['e4']),
      ],
    },
    ledger,
  );
  const lines = reviewMarkdown(input, {}, provenance).split('\n');
  const start = lines.indexOf('## Contract');
  assert.match(lines[start + 2], /^Values are reconciled from every source\./);
  assert.deepEqual(lines.slice(start + 4, start + 9), [
    '| Parameter | In | Required | Type | Default | Allowed | Description | Sources |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    '| key | query | ? |  |  |  | parameter (from Postman collection) | Postman collection, documentation/html |',
    '| request_id | query | ? |  |  |  | شناسه درخواست (not reconciled) | documentation/html |',
    '| other | header | ? |  |  |  |  | — |',
  ]);

  // Without provenance the table keeps its columns and adds no notes.
  const plain = reviewMarkdown(input, {}).split('\n');
  const plainStart = plain.indexOf('## Contract');
  assert.equal(
    plain[plainStart + 2],
    '| Parameter | In | Required | Type | Default | Allowed | Description |',
  );
});
