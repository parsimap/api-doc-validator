import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateOutputPackageReferences } from '../src/output/package-integrity.js';

async function write(
  root: string,
  reference: string,
  value: unknown = {},
): Promise<void> {
  const target = path.join(root, ...reference.split('/'));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(
    target,
    typeof value === 'string' ? value : `${JSON.stringify(value)}\n`,
    'utf8',
  );
}

async function packageFixture(root: string): Promise<void> {
  const globals = [
    'discovery.json',
    'index.json',
    'sources.json',
    'evidence-ledger.json',
    'claim-groups.json',
    'source-conflicts.json',
    'findings.json',
    'decisions.json',
    'run-review.md',
  ];
  for (const reference of globals)
    await write(
      root,
      reference,
      reference.endsWith('.md')
        ? '# Review\n'
        : reference === 'findings.json'
          ? { findings: [] }
          : reference === 'decisions.json'
            ? { decisions: [] }
            : {},
    );
  await write(root, 'schemas/manifest.schema.json');
  await write(root, 'endpoints/get-items/planning-contract.json', {
    operationId: 'operation:get:/items',
  });
  await write(root, 'endpoints/get-items/resolved-contract.json', {
    operationId: 'operation:get:/items',
  });
  await write(root, 'endpoints/get-items/openapi-input.json', {
    evidenceIndex: { baseline: 'evidence/baseline.json' },
  });
  await write(root, 'endpoints/get-items/report.json', {
    operation: { method: 'GET', path: '/items' },
    openapiInputRef: 'openapi-input.json',
    evidenceIndex: { baseline: 'evidence/baseline.json' },
    executions: [{ id: 'baseline', evidenceRef: 'evidence/baseline.json' }],
  });
  await write(root, 'endpoints/get-items/review.md', '# Endpoint\n');
  await write(root, 'endpoints/get-items/evidence/index.json', {
    executions: [
      { executionId: 'baseline', artifact: 'evidence/baseline.json' },
    ],
  });
  await write(root, 'endpoints/get-items/evidence/baseline.json', {
    id: 'baseline',
  });
  await write(root, 'inventory.json', {
    operations: [
      {
        operationId: 'operation:get:/items',
        slug: 'get-items',
        artifacts: {
          planningContract: 'endpoints/get-items/planning-contract.json',
          resolvedContract: 'endpoints/get-items/resolved-contract.json',
          openapiInput: 'endpoints/get-items/openapi-input.json',
          report: 'endpoints/get-items/report.json',
          review: 'endpoints/get-items/review.md',
          evidenceIndex: 'endpoints/get-items/evidence/index.json',
        },
      },
    ],
  });
  await write(root, 'release-readiness.json', {
    operations: [
      {
        operationId: 'operation:get:/items',
        slug: 'get-items',
        gates: [{ references: ['endpoints/get-items/report.json'] }],
      },
    ],
  });
  await write(root, 'manifest.json', {
    artifacts: {
      inventory: 'inventory.json',
      discovery: 'discovery.json',
      compatibilityIndex: 'index.json',
      sources: 'sources.json',
      evidenceLedger: 'evidence-ledger.json',
      claimGroups: 'claim-groups.json',
      sourceConflicts: 'source-conflicts.json',
      schemas: { manifest: 'schemas/manifest.schema.json' },
      findings: 'findings.json',
      decisions: 'decisions.json',
      releaseReadiness: 'release-readiness.json',
      runReview: 'run-review.md',
      planningContracts: [
        {
          operationId: 'operation:get:/items',
          artifact: 'endpoints/get-items/planning-contract.json',
        },
      ],
      resolvedContracts: [
        {
          operationId: 'operation:get:/items',
          artifact: 'endpoints/get-items/resolved-contract.json',
        },
      ],
    },
  });
}

test('accepts a complete package whose file references resolve', async (t) => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-package-'),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await packageFixture(root);
  assert.deepEqual(await validateOutputPackageReferences(root), []);
});

test('reports missing and escaping references across endpoint evidence', async (t) => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-package-broken-'),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await packageFixture(root);
  await fs.rm(path.join(root, 'endpoints/get-items/evidence/baseline.json'));
  const reportPath = path.join(root, 'endpoints/get-items/report.json');
  const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
  report.openapiInputRef = '../../../outside.json';
  await fs.writeFile(reportPath, JSON.stringify(report), 'utf8');

  const issues = await validateOutputPackageReferences(root);
  assert.ok(
    issues.some(
      (issue) =>
        issue.reference === 'evidence/baseline.json' &&
        issue.message.includes('does not exist'),
    ),
  );
  assert.ok(
    issues.some(
      (issue) =>
        issue.reference === '../../../outside.json' &&
        issue.message.includes('escapes'),
    ),
  );
});

test('reports unreadable references with their filesystem error code', async (t) => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-package-unreadable-'),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await packageFixture(root);
  const blocked = path.join(root, 'endpoints/get-items/evidence/baseline.json');
  const stat = fs.stat.bind(fs);
  t.mock.method(fs, 'stat', async (file: Parameters<typeof fs.stat>[0]) => {
    if (String(file) === blocked) {
      throw Object.assign(new Error('access denied'), { code: 'EACCES' });
    }
    return stat(file);
  });

  const issues = await validateOutputPackageReferences(root);
  assert.ok(
    issues.some(
      (issue) =>
        issue.reference === 'evidence/baseline.json' &&
        issue.message === 'Referenced artifact could not be read (EACCES)',
    ),
  );
});

test('reports catalog items whose run-level ID is not unique', async (t) => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-package-duplicate-'),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await packageFixture(root);
  const item = {
    id: 'get-items/response-type',
    reportId: 'response-type',
    operationId: 'operation:get:/items',
    endpointSlug: 'get-items',
    endpointReport: 'endpoints/get-items/report.json',
  };
  await write(root, 'findings.json', { findings: [item, { ...item }] });
  await write(root, 'decisions.json', { decisions: [item] });

  const issues = await validateOutputPackageReferences(root);
  assert.deepEqual(issues, [
    {
      artifact: 'findings.json',
      reference: 'get-items/response-type',
      message: 'Catalog item ID is not unique',
    },
  ]);
});
