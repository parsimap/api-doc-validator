import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileStatus } from '../src/file-status.js';

test('file status distinguishes files, directories, and missing paths', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'file-status-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'fixture.json');
  const directory = path.join(root, 'directory');
  await fs.writeFile(file, '{}');
  await fs.mkdir(directory);

  assert.deepEqual(await fileStatus(file), { kind: 'file' });
  assert.deepEqual(await fileStatus(directory), { kind: 'not-file' });
  assert.deepEqual(await fileStatus(path.join(root, 'missing.json')), {
    kind: 'missing',
  });
  // A path through a file (ENOTDIR on POSIX, ENOENT on Windows) cannot exist either.
  assert.deepEqual(await fileStatus(path.join(file, 'nested.json')), {
    kind: 'missing',
  });
});
