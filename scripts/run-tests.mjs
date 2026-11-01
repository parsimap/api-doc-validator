import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const testDirectory = resolve('dist', 'test');
const testFiles = (await readdir(testDirectory))
  .filter((file) => file.endsWith('.test.js'))
  .sort()
  .map((file) => resolve(testDirectory, file));

if (testFiles.length === 0) {
  console.error(`No compiled test files found in ${testDirectory}`);
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  ['--test', ...process.argv.slice(2), ...testFiles],
  {
    stdio: 'inherit',
  },
);

if (result.error) {
  throw result.error;
}

process.exit(result.status ?? 1);
