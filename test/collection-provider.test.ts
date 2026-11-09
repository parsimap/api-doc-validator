import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadPostmanCollection } from '../src/postman.js';
import {
  createDefaultProviderRegistry,
  postmanCollectionSource,
} from '../src/sources/default-registry.js';
import {
  buildClaimGroups,
  findSourceConflicts,
} from '../src/evidence/claim-groups.js';
import { EvidenceLedger } from '../src/evidence/ledger.js';
import { projectResolvedContract } from '../src/reconciliation/resolved.js';

const capturedAt = '2026-10-25T10:00:00.000Z';
const target = { method: 'GET', path: '/v1/items' };

function collection(
  name: string,
  query: Array<{ key: string; value: string }>,
) {
  return {
    info: {
      name,
      schema:
        'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    item: [
      {
        name: 'List items',
        request: {
          method: 'GET',
          url: {
            raw: `https://api.example.test/v1/items?${query.map((entry) => `${entry.key}=${entry.value}`).join('&')}`,
            path: ['v1', 'items'],
            query,
          },
        },
      },
    ],
  };
}

async function loadCollections() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'collection-provider-'));
  const files = {
    releaseA: path.join(dir, 'release-a.postman.json'),
    releaseB: path.join(dir, 'release-b.postman.json'),
  };
  await fs.writeFile(
    files.releaseA,
    JSON.stringify(
      collection('Catalog', [
        { key: 'limit', value: '10' },
        { key: 'sort', value: 'name' },
      ]),
    ),
  );
  await fs.writeFile(
    files.releaseB,
    JSON.stringify(
      collection('Catalog', [
        { key: 'limit', value: '50' },
        { key: 'sort', value: 'name' },
      ]),
    ),
  );
  const registry = createDefaultProviderRegistry();
  const extract = async (file: string, id: string) =>
    registry.extract(
      {
        ...postmanCollectionSource(await loadPostmanCollection(file), [target]),
        configuredSource: { id, label: id },
      },
      capturedAt,
    );
  return {
    a: await extract(files.releaseA, 'collection-release-a'),
    b: await extract(files.releaseB, 'collection-release-b'),
  };
}

test('multiple collections and revisions keep distinct source identities and content hashes', async () => {
  const { a, b } = await loadCollections();
  assert.equal(a.source.kind, 'collection/postman');
  assert.notEqual(a.source.id, b.source.id);
  assert.equal(a.source.revision.kind, 'sha256');
  assert.notEqual(a.source.revision.value, b.source.revision.value);
  assert.deepEqual(a.source.lineage, [
    { relation: 'member-of', sourceId: 'collection-release-a' },
  ]);
  assert.deepEqual(b.source.lineage, [
    { relation: 'member-of', sourceId: 'collection-release-b' },
  ]);
  const ledger = new EvidenceLedger();
  ledger.addProviderResult(a);
  ledger.addProviderResult(b);
  assert.equal(ledger.snapshot().sources.length, 2);
});

test('collection evidence uses the same stable subjects as other providers', async () => {
  const { a } = await loadCollections();
  const subjects = new Set(a.evidence.map((item) => item.subject.id));
  for (const id of [
    'operation:get:/v1/items#method',
    'operation:get:/v1/items#path',
    'operation:get:/v1/items#parameter:query:limit:location',
    'operation:get:/v1/items#parameter:query:limit:example',
  ])
    assert.ok(subjects.has(id), `missing ${id}`);
  assert.ok(
    a.evidence.every(
      (item) =>
        item.modality === 'declared' &&
        item.provenance.provider === 'postman-collection',
    ),
  );
});

test('conflicting collection values surface as claim-group conflicts with no implied authority', async () => {
  const { a, b } = await loadCollections();
  const evidence = [...a.evidence, ...b.evidence];
  const groups = buildClaimGroups(evidence);
  const conflicts = findSourceConflicts(groups);
  const limit = conflicts.find(
    (conflict) =>
      conflict.subjectId ===
      'operation:get:/v1/items#parameter:query:limit:example',
  );
  assert.ok(limit, 'differing example values are a conflict');
  assert.deepEqual(limit.values.map((value) => value.value).sort(), [
    '10',
    '50',
  ]);
  const sort = groups.find(
    (group) =>
      group.subject.id ===
      'operation:get:/v1/items#parameter:query:sort:example',
  );
  assert.equal(sort?.status, 'agreement');

  // Without a configured policy neither collection wins, whichever order they arrive in.
  for (const ordered of [evidence, [...b.evidence, ...a.evidence]]) {
    const projection = projectResolvedContract(
      {
        id: 'operation:get:/v1/items',
        contract: {
          endpoint: target,
          parameters: [{ name: 'limit', location: 'query', example: '10' }],
        },
        sourceEvidenceIds: ordered.map((item) => item.id),
        confidence: 'medium',
      },
      buildClaimGroups(ordered),
      ordered,
    );
    assert.equal(projection.contract.parameters[0].example, undefined);
    assert.ok(projection.unresolvedClaimGroupIds.length > 0);
  }
});

test('an unmatched request keeps the name of an unresolved path variable in its identity', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'collection-provider-'));
  const file = path.join(dir, 'routing.postman.json');
  try {
    await fs.writeFile(
      file,
      JSON.stringify({
        info: { name: 'Routing' },
        item: [
          {
            name: 'ETA',
            request: {
              method: 'POST',
              url: {
                raw: '{{base-url}}/{{direction}}/eta',
                host: ['{{base-url}}'],
                path: ['{{direction}}', 'eta'],
              },
            },
          },
        ],
      }),
    );
    const result = await createDefaultProviderRegistry().extract(
      {
        ...postmanCollectionSource(await loadPostmanCollection(file), [target]),
        configuredSource: { id: 'routing', label: 'routing' },
      },
      capturedAt,
    );
    const pathEvidence = result.evidence.find(
      (item) => item.subject.property === 'path',
    );
    assert.equal(
      pathEvidence?.subject.id,
      'operation:post:/{direction}/eta#path',
    );
    assert.equal(pathEvidence?.value, '/{direction}/eta');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
