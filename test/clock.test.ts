import test from 'node:test';
import assert from 'node:assert/strict';
import { nowIso } from '../src/util.js';
import {
  createDefaultProviderRegistry,
  postmanCollectionSource,
} from '../src/sources/default-registry.js';

test('nowIso uses an injected clock', () => {
  assert.equal(
    nowIso(() => new Date('2026-01-02T03:04:05.678Z')),
    '2026-01-02T03:04:05.678Z',
  );
});

test('the default provider path uses its clock while preserving stable identities', async () => {
  const instants = [
    new Date('2026-01-01T00:00:00.000Z'),
    new Date('2026-01-01T00:00:01.000Z'),
  ];
  const registry = createDefaultProviderRegistry(
    undefined,
    undefined,
    () => instants.shift() ?? new Date('2026-01-01T00:00:02.000Z'),
  );
  const input = postmanCollectionSource({
    name: 'Clock fixture',
    requests: [{ method: 'GET', path: '/v1/items' }],
  });

  const first = await registry.extract(input);
  const second = await registry.extract(input);

  assert.equal(first.source.capturedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(second.source.capturedAt, '2026-01-01T00:00:01.000Z');
  assert.equal(first.source.id, second.source.id);
  assert.deepEqual(
    first.evidence.map((item) => item.id),
    second.evidence.map((item) => item.id),
  );
  assert.deepEqual(
    first.evidence.map((item) => item.subject),
    second.evidence.map((item) => item.subject),
  );
});
