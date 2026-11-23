import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
} from '../src/evidence/model.js';
import {
  EVIDENCE_LEDGER_SCHEMA_VERSION,
  type EvidenceLedgerSnapshot,
} from '../src/evidence/ledger.js';
import {
  PLANNING_CONTRACT_SCHEMA_VERSION,
  type PlanningContractProjection,
} from '../src/reconciliation/planning.js';
import {
  RESOLVED_CONTRACT_SCHEMA_VERSION,
  type ResolvedContractProjection,
} from '../src/reconciliation/resolved.js';
import { ENDPOINT_CONTRACT_SCHEMA_VERSION } from '../src/contracts/model.js';
import {
  buildInventory,
  writeRunArtifacts,
  type RunArtifactInput,
} from '../src/output/run-artifacts.js';
import type { CoreArtifactReferences } from '../src/output/core-artifacts.js';
import type {
  CrawlResult,
  ReportEntry,
  ResolvedValidatorConfig,
} from '../src/types.js';

function resolvedConfig(outputDir: string): ResolvedValidatorConfig {
  return {
    docsRoot: 'https://docs.example.test/',
    apiBaseUrl: 'https://api.example.test/',
    outputDir,
    postmanCollection: null,
    pages: [],
    dryRun: false,
    allowWriteMethods: false,
    maxPages: 20,
    allow: [],
    deny: [],
    request: {
      timeoutMs: 1000,
      retries: 0,
      concurrency: 1,
      minIntervalMsPerHost: 0,
      maxResponseBytes: 1000,
      userAgent: 'test',
    },
    probe: {
      maxGeneratedPerEndpoint: 2,
      testOptionalOmission: true,
      testRequiredOmission: true,
      testBooleans: true,
      testEnums: true,
      testInvalidEnums: true,
      testDocumentedBounds: true,
    },
    auth: {
      headers: { Authorization: 'Bearer runtime-secret' },
      query: { key: 'runtime-secret' },
    },
    manualOverrides: {},
    sources: [],
  };
}

const ledger: EvidenceLedgerSnapshot = {
  schemaVersion: EVIDENCE_LEDGER_SCHEMA_VERSION,
  sources: [
    {
      schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
      id: 'source:docs',
      kind: 'documentation/html',
      locator: 'https://docs.example.test/items',
      revision: { kind: 'sha256', value: 'a'.repeat(64) },
      capturedAt: '2026-10-24T10:00:00.000Z',
      provider: { name: 'html-documentation', version: '1.0.0' },
    },
  ],
  evidence: [
    {
      schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
      id: 'evidence:method',
      subject: {
        id: 'operation:get:/items#method',
        kind: 'operation',
        operationId: 'operation:get:/items',
        property: 'method',
      },
      modality: 'declared',
      state: 'supports',
      value: 'GET',
      source: { sourceId: 'source:docs' },
      provenance: {
        provider: 'html-documentation',
        adapter: 'html-semantic',
        capturedAt: '2026-10-24T10:00:00.000Z',
      },
    },
    {
      schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
      id: 'evidence:path',
      subject: {
        id: 'operation:get:/items#path',
        kind: 'operation',
        operationId: 'operation:get:/items',
        property: 'path',
      },
      modality: 'declared',
      state: 'supports',
      value: '/items',
      source: { sourceId: 'source:docs' },
      provenance: {
        provider: 'html-documentation',
        adapter: 'html-semantic',
        capturedAt: '2026-10-24T10:00:00.000Z',
      },
    },
  ],
};

const planningContract: PlanningContractProjection = {
  schemaVersion: PLANNING_CONTRACT_SCHEMA_VERSION,
  stage: 'planning',
  operationId: 'operation:get:/items',
  executable: true,
  contract: {
    schemaVersion: ENDPOINT_CONTRACT_SCHEMA_VERSION,
    stage: 'planning',
    operation: {
      id: 'operation:get:/items',
      method: 'GET',
      path: '/items',
      evidenceIds: ['evidence:method'],
    },
    service: 'Items',
    documentationUrl: 'https://docs.example.test/items',
    parameters: [],
    requestExamples: [],
    response: { examples: [], fields: [] },
    semanticAssertions: [],
    completeness: {
      parameters: { status: 'unavailable', evidenceIds: ['evidence:method'] },
      responses: { status: 'unavailable', evidenceIds: ['evidence:method'] },
      semantics: { status: 'unavailable', evidenceIds: ['evidence:method'] },
    },
    behavioralStatements: [],
    referencedUrls: [],
    sourceEvidenceIds: ['evidence:method'],
    reconciliationBasis: [],
    unresolvedClaimGroupIds: [],
  },
  sourceEvidenceIds: ['evidence:method'],
  reconciliationBasis: [],
  unresolvedClaimGroupIds: [],
};

const resolvedContract: ResolvedContractProjection = {
  schemaVersion: RESOLVED_CONTRACT_SCHEMA_VERSION,
  stage: 'resolved',
  operationId: planningContract.operationId,
  publicationCandidate: true,
  contract: {
    ...structuredClone(planningContract.contract),
    stage: 'resolved',
    resolutionStatus: 'resolved',
  },
  sourceEvidenceIds: [...planningContract.sourceEvidenceIds],
  reconciliationBasis: [],
  unresolvedClaimGroupIds: [],
};

const coreArtifacts: CoreArtifactReferences = {
  sources: 'sources.json',
  evidenceLedger: 'evidence-ledger.json',
  claimGroups: 'claim-groups.json',
  sourceConflicts: 'source-conflicts.json',
  schemas: {
    sourceDescriptor: 'schemas/source-descriptor.schema.json',
    evidenceItem: 'schemas/evidence-item.schema.json',
    sourceRegistry: 'schemas/source-registry.schema.json',
    evidenceLedger: 'schemas/evidence-ledger.schema.json',
    claimGroup: 'schemas/claim-group.schema.json',
    claimGroups: 'schemas/claim-groups.schema.json',
    sourceConflict: 'schemas/source-conflict.schema.json',
    sourceConflicts: 'schemas/source-conflicts.schema.json',
    endpointContract: 'schemas/endpoint-contract.schema.json',
    planningContract: 'schemas/planning-contract.schema.json',
    resolvedContract: 'schemas/resolved-contract.schema.json',
    manifest: 'schemas/manifest.schema.json',
    inventory: 'schemas/inventory.schema.json',
    findings: 'schemas/findings.schema.json',
    decisions: 'schemas/decisions.schema.json',
    releaseReadiness: 'schemas/release-readiness.schema.json',
    evidenceIndex: 'schemas/evidence-index.schema.json',
    endpointReport: 'schemas/endpoint-report.schema.json',
    executionEvidence: 'schemas/execution-evidence.schema.json',
    manualContract: 'schemas/manual-contract.schema.json',
    probePlan: 'schemas/probe-plan.schema.json',
    extractionCoverage: 'schemas/extraction-coverage.schema.json',
    sourceMap: 'schemas/source-map.schema.json',
    inspectionReport: 'schemas/inspection-report.schema.json',
    responseCatalog: 'schemas/response-catalog.schema.json',
    openapiProvenance: 'schemas/openapi-provenance.schema.json',
    openapiUnresolved: 'schemas/openapi-unresolved.schema.json',
    plugins: 'schemas/plugins.schema.json',
    discovery: 'schemas/discovery.schema.json',
  },
  planningContracts: [
    {
      operationId: 'operation:get:/items',
      artifact: 'endpoints/get-items/planning-contract.json',
      canonical: true,
    },
  ],
  resolvedContracts: [
    {
      operationId: 'operation:get:/items',
      artifact: 'endpoints/get-items/resolved-contract.json',
      canonical: true,
    },
  ],
};

function entry(): ReportEntry {
  return {
    slug: 'get-items',
    dir: 'ignored',
    report: {
      schemaVersion: 6,
      service: 'Items',
      documentationUrl: 'https://docs.example.test/items',
      operation: { method: 'GET', path: '/items' },
      sourceCompleteness: { responses: { status: 'complete' } },
      executions: [{ result: { overall: 'pass' } }],
      findings: [
        { id: 'finding:one', category: 'test', severity: 'high', evidence: [] },
      ],
      decisions: [{ id: 'decision:one', status: 'pending' }],
    },
    openapiInput: {},
  };
}

const crawl: CrawlResult = {
  pages: [],
  failures: [],
  truncated: false,
  mode: 'selected-pages',
  stats: { visited: 1, fetched: 1 },
};

test('writes manifest and inventory while projecting the compatibility index from inventory', async (t) => {
  const outputDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-run-artifacts-'),
  );
  t.after(() => fs.rm(outputDir, { recursive: true, force: true }));
  const input: RunArtifactInput = {
    config: {
      ...resolvedConfig(outputDir),
      // The ledger's documentation source is a configured source of this run.
      sources: [
        {
          id: 'source:docs',
          kind: 'documentation/html',
          location: 'https://docs.example.test/',
          configuredLocation: 'https://docs.example.test/',
          provider: 'html-documentation',
        },
      ],
    },
    entries: [entry()],
    crawl,
    ledger,
    sourceConflicts: [],
    operationSetConflicts: [],
    planningContracts: [planningContract],
    resolvedContracts: [resolvedContract],
    coreArtifacts,
    unreachableOrigins: ['https://api.example.test'],
    run: {
      id: 'run:test',
      startedAt: '2026-10-24T10:00:00.000Z',
      completedAt: '2026-10-24T10:01:00.000Z',
    },
  };
  const result = await writeRunArtifacts(input);

  assert.equal(result.inventory.schemaVersion, '1.2.0');
  assert.equal(
    result.inventory.operations[0].operationId,
    'operation:get:/items',
  );
  assert.deepEqual(result.inventory.operations[0].contributingSourceIds, [
    'source:docs',
  ]);
  assert.equal(result.inventory.operations[0].corroboration, 'single-source');
  assert.equal(result.inventory.operations[0].validationResult, 'pass');
  assert.equal(result.inventory.operations[0].readiness, 'blocked');
  assert.equal(
    result.inventory.operations[0].artifacts.planningContract,
    'endpoints/get-items/planning-contract.json',
  );
  assert.equal(
    result.inventory.operations[0].artifacts.resolvedContract,
    'endpoints/get-items/resolved-contract.json',
  );
  assert.equal(
    result.inventory.operations[0].artifacts.evidenceIndex,
    'endpoints/get-items/evidence/index.json',
  );
  assert.equal(
    result.index.endpoints[0].report,
    result.inventory.operations[0].artifacts.report,
  );
  assert.equal(
    result.index.endpoints[0].findingCount,
    result.inventory.operations[0].findingCount,
  );
  assert.equal(result.index.generatedAt, input.run.completedAt);

  const manifestText = await fs.readFile(
    path.join(outputDir, 'manifest.json'),
    'utf8',
  );
  assert.ok(!manifestText.includes('runtime-secret'));
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.schemaVersion, '1.1.0');
  assert.deepEqual(manifest.plugins, []);
  assert.equal(manifest.artifacts.plugins, undefined);
  assert.equal(manifest.run.status, 'completed-with-warnings');
  assert.deepEqual(
    manifest.warnings.find(
      (warning: { code: string }) => warning.code === 'ORIGIN_UNREACHABLE',
    ),
    { code: 'ORIGIN_UNREACHABLE', count: 1 },
  );
  assert.deepEqual(manifest.adapters, ['html-semantic']);
  assert.deepEqual(manifest.configuration.authentication, {
    type: 'static',
    headerNames: ['Authorization'],
    queryNames: ['key'],
  });
  assert.equal(manifest.artifacts.inventory, 'inventory.json');
  assert.equal(manifest.schemaVersions.evidenceIndex, '1.0.0');
  assert.equal(manifest.schemaVersions.endpointReport, 6);
  assert.equal(manifest.schemaVersions.executionEvidence, '1.0.0');
  assert.equal(manifest.schemaVersions.findings, '2.0.0');
  assert.equal(manifest.schemaVersions.decisions, '2.0.0');
  assert.equal(manifest.schemaVersions.releaseReadiness, '1.2.0');
  assert.equal(manifest.artifacts.findings, 'findings.json');
  assert.equal(manifest.artifacts.decisions, 'decisions.json');
  assert.equal(manifest.artifacts.releaseReadiness, 'release-readiness.json');
  assert.equal(manifest.artifacts.runReview, 'run-review.md');
  assert.deepEqual(manifest.artifacts.schemas, coreArtifacts.schemas);
  assert.equal(manifest.statistics.findings, 1);
  assert.equal(manifest.statistics.pendingDecisions, 1);
  assert.deepEqual(
    manifest.artifacts.resolvedContracts,
    coreArtifacts.resolvedContracts,
  );
  await fs.access(path.join(outputDir, 'inventory.json'));
  await fs.access(path.join(outputDir, 'index.json'));
  const findings = JSON.parse(
    await fs.readFile(path.join(outputDir, 'findings.json'), 'utf8'),
  );
  const decisions = JSON.parse(
    await fs.readFile(path.join(outputDir, 'decisions.json'), 'utf8'),
  );
  assert.equal(findings.findings[0].operationId, 'operation:get:/items');
  assert.equal(
    findings.findings[0].endpointReport,
    'endpoints/get-items/report.json',
  );
  assert.equal(decisions.decisions[0].operationId, 'operation:get:/items');
  assert.equal(result.readiness.outcome, 'blocked');
  assert.ok(
    result.readiness.operations[0].gates.some(
      (gate) =>
        gate.id === 'high-severity-findings' && gate.outcome === 'blocked',
    ),
  );
  const runReview = await fs.readFile(
    path.join(outputDir, 'run-review.md'),
    'utf8',
  );
  assert.match(runReview, /Release readiness: \*\*blocked\*\*/);
  assert.match(runReview, /GET \/items/);
  assert.match(runReview, /\[open\]\(endpoints\/get-items\/review\.md\)/);
  assert.ok(!runReview.includes('runtime-secret'));
});

test('writes structurally valid empty-run entry points with explicit warnings', async (t) => {
  const outputDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-empty-run-'),
  );
  t.after(() => fs.rm(outputDir, { recursive: true, force: true }));
  const result = await writeRunArtifacts({
    config: { ...resolvedConfig(outputDir), dryRun: true },
    entries: [],
    crawl: {
      pages: [],
      failures: [{ url: 'https://docs.example.test/missing' }],
      truncated: false,
      mode: 'site-crawl',
      stats: { visited: 1, failed: 1 },
    },
    ledger: {
      schemaVersion: EVIDENCE_LEDGER_SCHEMA_VERSION,
      sources: [],
      evidence: [],
    },
    sourceConflicts: [],
    operationSetConflicts: [],
    planningContracts: [],
    resolvedContracts: [],
    coreArtifacts: { ...coreArtifacts, planningContracts: [] },
    run: {
      id: 'run:empty',
      startedAt: '2026-10-24T10:00:00.000Z',
      completedAt: '2026-10-24T10:01:00.000Z',
    },
  });

  assert.deepEqual(result.inventory.operations, []);
  assert.deepEqual(result.index.endpoints, []);
  assert.equal(result.manifest.run.status, 'completed-with-warnings');
  assert.equal(result.manifest.execution.mode, 'dry-run');
  assert.equal(result.readiness.outcome, 'blocked');
  assert.deepEqual(
    JSON.parse(await fs.readFile(path.join(outputDir, 'findings.json'), 'utf8'))
      .findings,
    [],
  );
  assert.deepEqual(
    JSON.parse(
      await fs.readFile(path.join(outputDir, 'decisions.json'), 'utf8'),
    ).decisions,
    [],
  );
  assert.match(
    await fs.readFile(path.join(outputDir, 'run-review.md'), 'utf8'),
    /No operations were discovered/,
  );
});

test('cases skipped as origin-unreachable never make an operation pass', () => {
  const entry = (slug: string, overalls: string[]) =>
    ({
      slug,
      report: {
        operation: { method: 'GET', path: `/${slug}` },
        executions: overalls.map((overall) => ({ result: { overall } })),
      },
    }) as unknown as ReportEntry;

  const inventory = buildInventory([
    entry('all-skipped', ['not-run', 'not-run']),
    entry('partly-skipped', ['pass', 'not-run']),
    entry('all-passed', ['pass']),
  ]);

  assert.deepEqual(
    inventory.operations.map((operation) => operation.validationResult),
    ['not-run', 'indeterminate', 'pass'],
  );
});
