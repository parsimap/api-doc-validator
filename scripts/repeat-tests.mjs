import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

function option(name) {
  const exact = process.argv.indexOf(name);
  if (exact >= 0) return process.argv[exact + 1];
  const prefix = `${name}=`;
  return process.argv
    .find((argument) => argument.startsWith(prefix))
    ?.slice(prefix.length);
}

const requestedFile =
  option('--file') ??
  process.argv.slice(2).find((argument) => !argument.startsWith('-'));
const rawCount = option('--count') ?? '1';
const namePattern = option('--test-name-pattern');
const count = Number(rawCount);

if (!requestedFile) {
  console.error('A test file is required. Use --file test/example.test.ts.');
  process.exit(2);
}
if (!Number.isSafeInteger(count) || count <= 0) {
  console.error('--count must be a positive integer.');
  process.exit(2);
}

function compiledTestPath(file) {
  const absolute = isAbsolute(file) ? file : resolve(file);
  const sourceRoot = resolve('test');
  if (
    absolute.startsWith(`${sourceRoot}\\`) ||
    absolute.startsWith(`${sourceRoot}/`)
  ) {
    const relative = absolute
      .slice(sourceRoot.length + 1)
      .replace(/\.ts$/, '.js');
    return resolve('dist', 'test', relative);
  }
  return absolute;
}

const testFile = compiledTestPath(requestedFile);
if (!existsSync(testFile)) {
  console.error(
    `Compiled test file not found: ${testFile}. Run the build first.`,
  );
  process.exit(2);
}

for (let run = 1; run <= count; run += 1) {
  const args = ['--test'];
  if (namePattern) args.push(`--test-name-pattern=${namePattern}`);
  args.push(testFile);
  const result = spawnSync(process.execPath, args, { stdio: 'ignore' });
  const passed = result.status === 0 && !result.error;
  console.log(`Repeat run ${run}/${count}: ${passed ? 'PASS' : 'FAIL'}`);
  if (!passed) {
    if (result.error) console.error(result.error.message);
    process.exit(result.status ?? 1);
  }
}

console.log(`${count}/${count} repeated runs passed.`);
