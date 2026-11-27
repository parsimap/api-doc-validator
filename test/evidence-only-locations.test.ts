import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const indexUrl = pathToFileURL(
  fileURLToPath(new URL('../src/index.js', import.meta.url)),
).href;

/** A plugin source kind whose provider returns evidence only, with the parameters in `options`. */
const pluginSource = (indexHref: string) => `
import {
  createSourceDescriptor,
  declaredContractEvidence,
  defineEvidenceProvider,
  definePlugin,
} from ${JSON.stringify(indexHref)};

export default definePlugin({
  name: 'evidence-only-fixture',
  version: '1.0.0',
  apiVersion: '1.0',
  provides: ['evidence-provider'],
  configSchema: { type: 'object' },
  setup({ options }) {
    return {
      evidenceProviders: [
        defineEvidenceProvider({
          name: 'evidence-only',
          version: '1.0.0',
          sourceKinds: ['fixture/evidence-only'],
          canHandle: () => true,
          async extract(input, context) {
            const source = createSourceDescriptor({
              kind: input.kind,
              locator: input.document.locator,
              revision: { kind: 'sha256', value: input.document.revision },
              capturedAt: context.capturedAt,
              provider: { name: 'evidence-only', version: '1.0.0' },
              configuredSource: input.configuredSource,
            });
            const { evidence } = declaredContractEvidence({
              source,
              contract: {
                endpoint: { method: 'GET', path: '/evidence' },
                parameters: Array.isArray(options.parameters)
                  ? options.parameters
                  : options.parameters[input.configuredSource.id],
              },
            });
            return {
              source,
              operationCandidates: [],
              evidence,
              diagnostics: [],
              completeness: 'partial',
            };
          },
        }),
      ],
    };
  },
});
`;

/** Runs the CLI with one fixture source, or one per key when given parameters by source ID. */
async function run(parameters: unknown[] | Record<string, unknown[]>) {
  const received: string[] = [];
  const server = http.createServer((request, response) => {
    received.push(
      `${request.url} selector-header=${request.headers.selector ?? ''}`,
    );
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'evidence-only-'));
  try {
    const plugin = path.join(dir, 'plugin.mjs');
    await fs.writeFile(plugin, pluginSource(indexUrl));
    const document = path.join(dir, 'evidence.txt');
    await fs.writeFile(document, 'evidence\n');
    const outputDir = path.join(dir, 'out');
    const config = path.join(dir, 'config.json');
    await fs.writeFile(
      config,
      JSON.stringify({
        apiBaseUrl: `${origin}/`,
        outputDir,
        sources: (Array.isArray(parameters)
          ? ['fixture']
          : Object.keys(parameters)
        ).map((id) => ({
          id,
          kind: 'fixture/evidence-only',
          location: document,
        })),
        plugins: [{ module: plugin, options: { parameters } }],
        probe: { maxGeneratedPerEndpoint: 0 },
        request: { retries: 0, minIntervalMsPerHost: 0 },
      }),
    );
    await promisify(execFile)(process.execPath, [cliPath, '--config', config], {
      timeout: 60_000,
    });
    const read = async (file: string) =>
      JSON.parse(await fs.readFile(path.join(outputDir, file), 'utf8'));
    const inventory = await read('inventory.json');
    const operation = inventory.operations.find(
      (entry: Record<string, unknown>) =>
        entry.operationId === 'operation:get:/evidence',
    );
    assert.ok(operation, 'the evidence-only operation is listed');
    const planning = await read(operation.artifacts.planningContract);
    const plan = await read(operation.artifacts.probePlan);
    return { operation, planning, plan, received };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
}

// #186: one source declaring `selector` in the query and in a header declares two parameters.
test('an evidence-only operation keeps location-qualified parameters a source declares', async () => {
  const { operation, planning, plan, received } = await run([
    { name: 'selector', location: 'query', example: 'sample' },
    { name: 'selector', location: 'header', example: 'sample' },
    { name: 'filter', location: 'query', example: 'fixture' },
  ]);
  assert.equal(operation.planningBlock, undefined);
  assert.equal(planning.executable, true);
  assert.deepEqual(
    planning.contract.parameters
      .map((parameter: Record<string, unknown>) => [
        parameter.location,
        parameter.name,
      ])
      .sort(),
    [
      ['header', 'selector'],
      ['query', 'filter'],
      ['query', 'selector'],
    ],
  );
  assert.ok(plan.cases.length > 0);
  assert.equal(received.length, 1, received.join(', '));
  const url = new URL(received[0].split(' ')[0], 'http://x');
  assert.equal(url.searchParams.get('selector'), 'sample');
  assert.equal(url.searchParams.get('filter'), 'fixture');
  assert.match(received[0], /selector-header=sample$/);
});

// #186: a parameter whose location stays unsettled blocks planning, whatever value records it.
test('an unsettled parameter location blocks an evidence-only operation and sends nothing', async () => {
  const { operation, planning, plan, received } = await run([
    { name: 'selector', location: 'unknown', example: 'sample' },
    { name: 'filter', location: 'query', example: 'fixture' },
  ]);
  assert.equal(operation.planningBlock?.code, 'PARAMETER_LOCATION_UNKNOWN');
  assert.equal(planning.executable, false);
  assert.equal(
    plan.cases.filter(
      (testCase: Record<string, any>) =>
        testCase.safety?.classification !== 'blocked',
    ).length,
    0,
  );
  assert.deepEqual(received, []);
});

// #186 review: a source that states only one of the co-declared locations corroborates it.
test('a source stating a subset of co-declared locations corroborates them', async () => {
  const { operation, planning, received } = await run({
    both: [
      { name: 'selector', location: 'query', example: 'sample' },
      { name: 'selector', location: 'header', example: 'sample' },
    ],
    subset: [{ name: 'selector', location: 'query', example: 'sample' }],
  });
  assert.equal(operation.planningBlock, undefined);
  assert.deepEqual(
    planning.contract.parameters
      .map((parameter: Record<string, unknown>) =>
        [parameter.location, parameter.name].join(':'),
      )
      .sort(),
    ['header:selector', 'query:selector'],
  );
  assert.equal(received.length, 1, received.join(', '));
  assert.match(received[0], /selector=sample/);
  assert.match(received[0], /selector-header=sample$/);
});

// #186: sources that place a name in different locations leave it unsettled.
test('sources that place a parameter differently block the operation', async () => {
  const { operation, received } = await run({
    query: [{ name: 'selector', location: 'query', example: 'sample' }],
    header: [{ name: 'selector', location: 'header', example: 'sample' }],
  });
  assert.equal(operation.planningBlock?.code, 'PARAMETER_LOCATION_UNKNOWN');
  assert.deepEqual(received, []);
});
