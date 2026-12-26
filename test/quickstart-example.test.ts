import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const example = path.resolve('examples', 'quickstart');
const cli = path.resolve('dist', 'src', 'cli.js');

test('the quick-start example reports what the getting-started guide says', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'quickstart-'));
  const server = spawn(
    process.execPath,
    [path.join(example, 'server.mjs')],
    // Port 0 keeps the test independent of whatever uses the documented port.
    {
      env: { ...process.env, PORT: '0' },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  t.after(async () => {
    const closed = once(server, 'close');
    server.kill();
    await closed;
    await fs.rm(directory, { recursive: true, force: true });
  });
  const [banner] = await once(server.stdout, 'data');
  const origin = String(banner).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(origin);

  const localized = async (name: string) =>
    (await fs.readFile(path.join(example, name), 'utf8')).replaceAll(
      'http://127.0.0.1:4010',
      origin,
    );
  const specification = path.join(directory, 'openapi.json');
  await fs.writeFile(specification, await localized('openapi.json'));
  const config = JSON.parse(await localized('validator.config.json'));
  assert.equal(config.sources[1].location, 'examples/quickstart/openapi.json');
  config.sources[1].location = specification;
  const configFile = path.join(directory, 'config.json');
  await fs.writeFile(configFile, JSON.stringify(config));

  const validate = async (name: string, ...options: string[]) => {
    const output = path.join(directory, name);
    await run(
      process.execPath,
      [cli, '--config', configFile, '--out', output, ...options],
      { cwd: directory },
    );
    return async (file: string) =>
      JSON.parse(await fs.readFile(path.join(output, file), 'utf8'));
  };

  const dry = await validate('dry', '--dry-run');
  const plan = await dry('endpoints/get-items/probe-plan.json');
  assert.deepEqual(
    plan.cases.map((entry: { safety: { code: string } }) => entry.safety.code),
    ['dry-run', 'dry-run', 'dry-run', 'dry-run'],
  );

  const live = await validate('live');
  const { findings } = await live('findings.json');
  assert.deepEqual(
    findings.map((finding: { summary: string }) => finding.summary),
    [
      'Documented and observed primitive types disagree at canonical path items[].price.',
    ],
  );
  const review = await fs.readFile(
    path.join(directory, 'live', 'endpoints', 'get-items', 'review.md'),
    'utf8',
  );
  // README.md and the guide quote this section.
  assert.ok(
    review.includes(
      [
        '- **`limit` (query parameter), default**',
        '  - `20`: guide',
        '  - `50`: openapi',
        '- **`items[].price` (response field), type**',
        '  - `"number"`: guide, openapi',
        '  - `"string"`: API responses',
        '',
      ].join('\n'),
    ),
    review,
  );
  const omitted = await live('endpoints/get-items/evidence/omit-limit.json');
  assert.equal(JSON.stringify(omitted).match(/"price":/g)?.length, 20);
  const { operations } = await live('inventory.json');
  assert.equal(operations[0].validationResult, 'pass');
  assert.equal(
    (await live('release-readiness.json')).outcome,
    'review-required',
  );
});
