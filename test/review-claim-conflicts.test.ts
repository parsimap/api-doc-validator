import test from 'node:test';
import assert from 'node:assert/strict';
import type { SourceConflict } from '../src/evidence/claim-groups.js';
import type { EvidenceLedgerSnapshot } from '../src/evidence/ledger.js';
import type { EvidenceItem } from '../src/evidence/model.js';
import {
  claimConflictLines,
  reviewClaimConflicts,
} from '../src/output/review-claim-conflicts.js';
import { reviewMarkdown } from '../src/report.js';

const operation = 'operation:get:/items';
const limitDefault = `${operation}#parameter:query:limit:default`;

function evidence(
  id: string,
  sourceId: string,
  modality: EvidenceItem['modality'] = 'declared',
  subject: Partial<EvidenceItem['subject']> = {},
): EvidenceItem {
  return {
    schemaVersion: '1.0.0',
    id,
    subject: {
      id: limitDefault,
      kind: 'operation-parameter',
      operationId: operation,
      property: 'default',
      path: ['query', 'limit'],
      ...subject,
    },
    modality,
    state: 'supports',
    source: { sourceId },
    provenance: { provider: 'test', capturedAt: '2026-01-01T00:00:00.000Z' },
  };
}

function conflict(overrides: Partial<SourceConflict> = {}): SourceConflict {
  return {
    schemaVersion: '1.0.0',
    id: 'conflict',
    claimGroupId: 'group',
    subjectId: limitDefault,
    evidenceIds: ['a', 'b', 'c', 'd'],
    values: [
      { value: 20, evidenceIds: ['a', 'c'] },
      { value: 50, evidenceIds: ['b', 'd'] },
    ],
    ...overrides,
  };
}

const ledger = {
  sources: [
    { id: 'guide', kind: 'documentation/html' },
    {
      id: 'page',
      kind: 'documentation/html',
      lineage: [{ relation: 'member-of', sourceId: 'guide' }],
    },
    { id: 'spec', kind: 'openapi/document' },
  ],
  evidence: [
    evidence('a', 'page'),
    evidence('b', 'spec'),
    evidence('c', 'run', 'observed'),
    evidence('d', 'review', 'decided'),
    evidence('field', 'spec', 'declared', {
      kind: 'operation-response-field',
      property: 'type',
      path: ['items[].price'],
    }),
    evidence('other', 'spec', 'declared', {
      kind: 'operation-metadata',
      path: undefined,
    }),
  ],
} as object as Pick<EvidenceLedgerSnapshot, 'sources' | 'evidence'>;

test('a review conflict names the configured source, response, or decision behind each value', () => {
  const [review] = reviewClaimConflicts(operation, [conflict()], ledger);
  assert.deepEqual(claimConflictLines(review), [
    '- **`limit` (query parameter), default**',
    '  - `20`: API responses, guide',
    '  - `50`: human decision, spec',
  ]);
});

test('a review conflict shows the value that a reconciliation rule selected', () => {
  const [review] = reviewClaimConflicts(operation, [conflict()], ledger, [
    {
      ruleId: 'config:prefer-spec',
      claimGroupId: 'group',
      status: 'selected',
      selectedValue: 50,
      evidenceIds: [],
      reason: '',
    },
  ]);
  assert.equal(
    claimConflictLines(review).at(-1),
    '  - Selected: `50` by `config:prefer-spec`',
  );
  const [unresolved] = reviewClaimConflicts(operation, [conflict()], ledger, [
    {
      ruleId: 'core:exact-agreement',
      claimGroupId: 'group',
      status: 'unresolved',
      evidenceIds: [],
      reason: '',
    },
  ]);
  assert.equal(unresolved.selected, undefined);
});

test('a review lists only the conflicts of its own operation', () => {
  const conflicts = [
    conflict({ subjectId: `${operation}/{id}#parameter:query:limit:default` }),
  ];
  assert.deepEqual(reviewClaimConflicts(operation, conflicts, ledger), []);
});

test('response fields and other subjects are labelled, and missing evidence is not hidden', () => {
  const lines = reviewClaimConflicts(
    operation,
    [
      conflict({ evidenceIds: ['field'], values: [{ evidenceIds: ['gone'] }] }),
      conflict({
        subjectId: `${operation}#summary`,
        evidenceIds: ['other'],
        values: [{ value: 'a\n## b', evidenceIds: ['other'] }],
      }),
    ],
    ledger,
  ).flatMap(claimConflictLines);
  assert.deepEqual(lines, [
    '- **`items[].price` (response field), type**',
    '  - no value: unknown source',
    '- **`summary`**',
    '  - `"a\\n## b"`: spec',
  ]);
});

test('review.md lists claim conflicts before Postman differences', () => {
  const claims = reviewClaimConflicts(operation, [conflict()], ledger);
  const section = (postman: boolean) => {
    const lines = reviewMarkdown(
      postman
        ? { sourceConflicts: [{ id: 'postman-only', summary: 'Differs.' }] }
        : {},
      {},
      undefined,
      claims,
    ).split('\n');
    return lines.slice(
      lines.indexOf('## Source conflicts') + 2,
      lines.indexOf('## Human decisions') - 1,
    );
  };
  const listed = [
    ...claims.flatMap(claimConflictLines),
    '',
    'The evidence for each value above is listed in [source-conflicts.json](../../source-conflicts.json).',
  ];
  assert.deepEqual(section(false), listed);
  assert.deepEqual(section(true), [
    ...listed,
    '',
    '- **postman-only:** Differs.',
    '',
    'The Postman differences above are also recorded in `sourceConflicts` and `postman.parameterDifferences` of [report.json](report.json).',
  ]);
});
