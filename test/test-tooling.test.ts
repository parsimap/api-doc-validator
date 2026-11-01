import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../../', import.meta.url));

test('the repeat runner executes the selected test and optional name pattern exactly as requested', () => {
  const result = spawnSync(
    process.execPath,
    [
      'scripts/repeat-tests.mjs',
      '--file',
      'test/clock.test.ts',
      '--count',
      '2',
      '--test-name-pattern',
      'nowIso uses an injected clock',
    ],
    { cwd: repository, encoding: 'utf8' },
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Repeat run 1\/2: PASS/);
  assert.match(result.stdout, /Repeat run 2\/2: PASS/);
  assert.match(result.stdout, /2\/2 repeated runs passed/);
});

test('the repeat runner rejects invalid repetition counts before running tests', () => {
  const result = spawnSync(
    process.execPath,
    [
      'scripts/repeat-tests.mjs',
      '--file',
      'test/clock.test.ts',
      '--count',
      '0',
    ],
    { cwd: repository, encoding: 'utf8' },
  );

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /positive integer/);
});
