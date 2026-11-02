import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arrayContainerPath,
  arrayItemPath,
  pathSegments,
  serializePathSegments,
} from '../src/path-model.js';

test('canonical array representation separates container and item paths', () => {
  assert.equal(arrayContainerPath('items[]'), 'items');
  assert.equal(arrayContainerPath('[]'), '$');
  assert.equal(arrayContainerPath('$[][]'), '[]');
  assert.equal(arrayItemPath('items'), 'items[]');
  assert.equal(arrayContainerPath('items[].groups[]'), 'items[].groups');
  assert.equal(arrayItemPath('items[].groups'), 'items[].groups[]');
  assert.equal(arrayItemPath('scores[]'), 'scores[][]');
  const path = 'items[].groups[].details[]';
  assert.equal(serializePathSegments(pathSegments(path)), path);
  assert.deepEqual(pathSegments('scores[][]'), [
    { kind: 'field', name: 'scores' },
    { kind: 'arrayItem' },
    { kind: 'arrayItem' },
  ]);
  assert.equal(serializePathSegments(pathSegments('scores[][]')), 'scores[][]');
});
