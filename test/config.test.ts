import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { HELP, parseArgs } from '../src/config.js';
import { ConfigurationError } from '../src/configuration/model.js';

const execFileAsync = promisify(execFile);

test('--env selects an optional environment file and replaces --env-file', () => {
  assert.equal(parseArgs(['--env', 'custom.env']).envFile, 'custom.env');
  assert.throws(() => parseArgs(['--env']), /--env: requires a value/);
  assert.throws(
    () => parseArgs(['--env-file', 'custom.env']),
    /--env-file: unknown argument/,
  );
  assert.match(HELP, /--env <file>/);
  assert.match(HELP, /Breaking change: --env replaces --env-file/);
});

test('supports repeatable explicit page selection', () => {
  const args = parseArgs([
    '--page',
    '/docs/a/',
    '--page',
    'https://docs.example.test/docs/b/',
  ]);
  assert.deepEqual(args.pages, [
    '/docs/a/',
    'https://docs.example.test/docs/b/',
  ]);
});

test('--all clears explicit page selection for site crawl mode', () => {
  const args = parseArgs(['--page', '/docs/a/', '--all']);
  assert.equal(args.allSite, true);
  assert.deepEqual(args.pages, []);
});

test('unknown and incomplete flags are configuration errors with a suggestion', () => {
  assert.throws(
    () => parseArgs(['--config', 'x.json', '--dryrun']),
    (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.match(
        error.message,
        /--dryrun: unknown argument \(Did you mean "--dry-run"\? Run with --help/,
      );
      return true;
    },
  );
  assert.throws(
    () => parseArgs(['--frobnicate']),
    /--frobnicate: unknown argument \(Run with --help to list every option\)/,
  );
  assert.throws(
    () => parseArgs(['--config']),
    (error: unknown) =>
      error instanceof ConfigurationError &&
      /--config: requires a value/.test(error.message),
  );
});

test('the CLI reports a mistyped flag concisely, without a stack trace or any network use', async () => {
  const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const result = await execFileAsync(process.execPath, [
    cliPath,
    '--api',
    'http://127.0.0.1:9/',
    '--dryrun',
  ]).then(
    () => assert.fail('expected a non-zero exit'),
    (error: { code: number; stderr: string; stdout: string }) => error,
  );
  assert.equal(result.code, 1);
  assert.match(
    result.stderr,
    /Invalid command-line arguments:\s+- --dryrun: unknown argument \(Did you mean "--dry-run"\?/,
  );
  assert.doesNotMatch(result.stderr, /\n\s+at /);
  assert.equal(result.stdout, '');
});
