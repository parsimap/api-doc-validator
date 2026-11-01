import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXTENSION_API_VERSION } from '../src/index.js';

const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));

interface CliResult {
  code: number | string | null;
  /** Set when the child was killed, for example by the timeout, rather than exiting on its own. */
  signal: NodeJS.Signals | null;
  stderr: string;
  stdout: string;
}

function runCli(
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {},
): Promise<CliResult> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [cliPath, ...args],
      { encoding: 'utf8', ...options },
      (error, stdout, stderr) => {
        resolve({
          code: error && 'code' in error ? (error.code ?? 1) : 0,
          signal: error && 'signal' in error ? (error.signal ?? null) : null,
          stdout,
          stderr,
        });
      },
    );
  });
}

async function workspace(t: {
  after: (fn: () => Promise<void>) => void;
}): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fatal-output-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('fatal output uses pattern redaction before configuration loads', async () => {
  const result = await runCli(['Bearer early-secret-123']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stderr, /early-secret-123/);
  assert.match(result.stderr, /Bearer \[REDACTED\]/);
});

test('main failures redact configured credentials and their URL encodings', async (t) => {
  const root = await workspace(t);
  const secret = 'two words/';
  const encoded = encodeURIComponent(secret);
  const blockedOutput = path.join(root, encoded);
  await fs.writeFile(blockedOutput, 'not a directory');
  const configPath = path.join(root, 'validator.config.json');
  await fs.writeFile(
    configPath,
    JSON.stringify({
      docsRoot: 'https://docs.example.test/',
      outputDir: blockedOutput,
      dryRun: true,
      auth: { headers: {}, query: { key: secret } },
    }),
  );

  const result = await runCli(['--config', configPath], { cwd: root });
  assert.equal(result.code, 1);
  assert.doesNotMatch(result.stderr, new RegExp(secret.replace('/', '\\/')));
  assert.doesNotMatch(result.stderr, new RegExp(encoded, 'i'));
  assert.match(result.stderr, /\[REDACTED\]/);
  assert.match(result.stderr, /\n\s+at /);
});

async function hangingServer(t: {
  after: (fn: () => Promise<void>) => void;
}): Promise<string> {
  const server = http.createServer(() => {
    // Keep acquisition pending until the fatal fixture fires.
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/docs/`;
}

async function fatalEventFixture(
  t: { after: (fn: () => Promise<void>) => void },
  mode: 'rejection' | 'exception',
): Promise<{ result: CliResult; secret: string }> {
  const root = await workspace(t);
  const docsRoot = await hangingServer(t);
  const secret = `${mode}-credential-7f3a91`;
  const pluginPath = path.join(root, 'fatal-plugin.mjs');
  await fs.writeFile(
    pluginPath,
    `export default {
      name: 'fatal-fixture', version: '1.0.0', apiVersion: '${EXTENSION_API_VERSION}', provides: ['acceptance-classifier'],
      setup() {
        setTimeout(() => {
          const error = new Error('fatal fixture ' + process.env.FATAL_SECRET);
          if (process.env.FATAL_MODE === 'rejection') void Promise.reject(error);
          else throw error;
        }, 250);
        return { acceptanceClassifiers: [{
          name: 'fatal-fixture-classifier', version: '1.0.0',
          classify: () => ({ result: 'unknown', classification: 'fixture', reason: 'fixture' }),
        }] };
      },
    };`,
  );
  const outputDir = path.join(root, 'output');
  const configPath = path.join(root, 'validator.config.json');
  await fs.writeFile(
    configPath,
    JSON.stringify({
      docsRoot,
      outputDir,
      dryRun: true,
      request: { timeoutMs: 5_000, retries: 0, minIntervalMsPerHost: 0 },
      auth: { headers: {}, query: { key: secret } },
      plugins: [{ module: pluginPath, timeoutMs: 10 }],
    }),
  );

  const result = await runCli(['--config', configPath], {
    cwd: root,
    env: { ...process.env, FATAL_MODE: mode, FATAL_SECRET: secret },
    // Generous: on a slow machine starting the CLI alone can take several seconds. The fatal
    // event ends the run long before this; the hanging docs server only keeps it busy.
    timeout: 30_000,
  });
  return { result, secret };
}

test('an unhandled rejection uses the redacting fatal reporter', async (t) => {
  const { result, secret } = await fatalEventFixture(t, 'rejection');
  assert.equal(
    result.signal,
    null,
    'the CLI was killed instead of exiting on the fatal event',
  );
  assert.equal(result.code, 1);
  assert.doesNotMatch(result.stderr, new RegExp(secret));
  assert.match(result.stderr, /fatal fixture \[REDACTED\]/);
  assert.equal(result.stderr.match(/fatal fixture/g)?.length, 1);
});

test('an uncaught asynchronous exception uses the redacting fatal reporter', async (t) => {
  const { result, secret } = await fatalEventFixture(t, 'exception');
  assert.equal(
    result.signal,
    null,
    'the CLI was killed instead of exiting on the fatal event',
  );
  assert.equal(result.code, 1);
  assert.doesNotMatch(result.stderr, new RegExp(secret));
  assert.match(result.stderr, /fatal fixture \[REDACTED\]/);
  assert.equal(result.stderr.match(/fatal fixture/g)?.length, 1);
});
