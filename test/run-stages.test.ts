import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { mapLimit } from '../src/run/execute-operations.js';
import { runValidation } from '../src/run/run-validation.js';

test('mapLimit preserves input order while bounding active work', async () => {
  let active = 0;
  let maximum = 0;
  const result = await mapLimit([3, 1, 2], 2, async (value) => {
    active += 1;
    maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, value));
    active -= 1;
    return value * 2;
  });
  assert.deepEqual(result, [6, 2, 4]);
  assert.equal(maximum, 2);
});

test('runValidation executes every stage directly without spawning the CLI', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'validator-stages-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const contract = path.join(root, 'contract.json');
  const outputDir = path.join(root, 'output');
  const configPath = path.join(root, 'validator.config.json');
  await fs.writeFile(
    contract,
    JSON.stringify({
      schemaVersion: '1.0.0',
      operations: [{ endpoint: { method: 'GET', path: '/v1/ping' } }],
    }),
  );
  await fs.writeFile(
    configPath,
    JSON.stringify({
      outputDir,
      dryRun: true,
      apiBaseUrl: 'https://api.example.test/',
      sources: [{ id: 'manual', kind: 'manual/contract', location: contract }],
    }),
  );
  const config = await loadConfig(configPath, {});
  const messages: string[] = [];
  const summary = await runValidation(config, {
    log: (message) => messages.push(message),
  });
  assert.equal(summary.endpoints, 1);
  assert.equal(summary.outputDir, outputDir);
  assert.ok(messages.some((message) => message.startsWith('[contract]')));
  assert.ok(messages.some((message) => message.startsWith('[done]')));
  assert.equal(
    JSON.parse(await fs.readFile(path.join(outputDir, 'manifest.json'), 'utf8'))
      .execution.mode,
    'dry-run',
  );
});

test('operation-existence policy keeps every operation but blocks one outside its reference union', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'validator-existence-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const docsContract = path.join(root, 'docs-contract.json');
  const collectionContract = path.join(root, 'collection-contract.json');
  const outputDir = path.join(root, 'output');
  const configPath = path.join(root, 'validator.config.json');
  await fs.writeFile(
    docsContract,
    JSON.stringify({
      schemaVersion: '1.0.0',
      operations: [{ endpoint: { method: 'GET', path: '/documented' } }],
    }),
  );
  await fs.writeFile(
    collectionContract,
    JSON.stringify({
      schemaVersion: '1.0.0',
      operations: [
        { endpoint: { method: 'GET', path: '/documented' } },
        { endpoint: { method: 'POST', path: '/collection-only' } },
      ],
    }),
  );
  await fs.writeFile(
    configPath,
    JSON.stringify({
      outputDir,
      dryRun: true,
      apiBaseUrl: 'https://api.example.test/',
      sources: [
        { id: 'docs', kind: 'manual/contract', location: docsContract },
        {
          id: 'collection',
          kind: 'manual/contract',
          location: collectionContract,
        },
      ],
      reconciliation: {
        operationExistence: [
          {
            id: 'documented-operations',
            referenceSources: ['docs'],
            outsideReferenceSources: 'do-not-plan',
          },
        ],
      },
    }),
  );

  const config = await loadConfig(configPath, {});
  await runValidation(config);
  const inventory = JSON.parse(
    await fs.readFile(path.join(outputDir, 'inventory.json'), 'utf8'),
  );
  assert.equal(inventory.schemaVersion, '1.4.0');
  assert.deepEqual(
    inventory.operations.map(
      (operation: {
        operationId: string;
        planningBlock?: { code?: string };
        operationExistencePolicy?: { membership?: string };
      }) => [
        operation.operationId,
        operation.planningBlock?.code ?? null,
        operation.operationExistencePolicy?.membership,
      ],
    ),
    [
      ['operation:get:/documented', null, 'inside-reference-set'],
      [
        'operation:post:/collection-only',
        'OUTSIDE_REFERENCE_SOURCES',
        'outside-reference-set',
      ],
    ],
  );
});
