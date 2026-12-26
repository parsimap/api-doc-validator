import {
  buildClaimGroups,
  findSourceConflicts,
} from '../evidence/claim-groups.js';
import { operationId } from '../evidence/identity.js';
import {
  declaredCoverage,
  findOperationSetConflicts,
  operationSupport,
} from '../evidence/operation-sets.js';
import {
  normalizeDecisionEvidence,
  normalizeRuntimeEvidence,
} from '../evidence/run-evidence.js';
import { assertOutputPackageIntegrity } from '../output/package-integrity.js';
import {
  buildOpenApiCandidate,
  writeOpenApiCandidate,
} from '../output/openapi-candidate.js';
import { writeCoreArtifacts } from '../output/core-artifacts.js';
import { buildExtractionCoverage } from '../output/extraction-coverage.js';
import { parameterProvenance } from '../output/parameter-provenance.js';
import { buildPluginsArtifact } from '../output/plugins-artifact.js';
import { reviewClaimConflicts } from '../output/review-claim-conflicts.js';
import { writeRunArtifacts } from '../output/run-artifacts.js';
import { configuredPolicyResolver } from '../reconciliation/configured.js';
import { projectResolvedContract } from '../reconciliation/resolved.js';
import { writeEndpointReview } from '../report.js';
import { nowIso } from '../util.js';
import type { ExecuteOperationsResult, RunLog } from './execute-operations.js';
import type { PlannedOperations } from './plan-operations.js';
import type { EvidenceLedgerSnapshot } from '../evidence/ledger.js';
import type { SourceConflict } from '../evidence/claim-groups.js';
import type { ResolvedContractProjection } from '../reconciliation/resolved.js';

export interface RunIdentity {
  id: string;
  startedAt: string;
}

export interface RunSummary {
  endpoints: number;
  blocked: number;
  failed: number;
  outputDir: string;
}

/** Rewrites the review of every operation that has source conflicts, now that all evidence is in. */
async function writeReviewConflicts(
  planned: PlannedOperations,
  executed: ExecuteOperationsResult,
  ledger: EvidenceLedgerSnapshot,
  sourceConflicts: readonly SourceConflict[],
  resolvedContracts: readonly ResolvedContractProjection[],
): Promise<void> {
  for (const entry of executed.entries) {
    const id = operationId(
      entry.report.operation?.method ?? '',
      entry.report.operation?.path ?? '',
    );
    const conflicts = reviewClaimConflicts(
      id,
      sourceConflicts,
      ledger,
      resolvedContracts
        .filter((candidate) => candidate.operationId === id)
        .flatMap((candidate) => candidate.reconciliationBasis),
    );
    if (!conflicts.length) continue;
    const planning = planned.planningContracts.find(
      (candidate) => candidate.operationId === id,
    );
    await writeEndpointReview(
      planned.config,
      entry,
      planning &&
        parameterProvenance(planning.contract, planned.ledgerSnapshot),
      conflicts,
    );
  }
}

/** Adds runtime evidence, resolves the final contracts, and writes the run package. */
// eslint-disable-next-line max-lines-per-function -- one explicit orchestration stage
export async function finalizeRun(
  planned: PlannedOperations,
  executed: ExecuteOperationsResult,
  run: RunIdentity,
  log: RunLog,
): Promise<RunSummary> {
  const {
    config,
    evidenceLedger,
    operationCandidates,
    planningContracts,
    crawl,
    pluginDiagnostics,
    providerResults,
    extensions,
  } = planned;
  const {
    entries,
    operationRunEvidence,
    coverageOperations,
    responseCatalogs,
    unreachableOrigins,
  } = executed;
  const evidenceContext = {
    runId: run.id,
    capturedAt: nowIso(),
    environment: config.apiBaseUrl,
  };
  for (const result of [
    normalizeRuntimeEvidence(evidenceContext, operationRunEvidence),
    normalizeDecisionEvidence(evidenceContext, operationRunEvidence),
  ]) {
    if (result.evidence.length) evidenceLedger.addProviderResult(result);
  }
  const ledgerSnapshot = evidenceLedger.snapshot();
  const claimGroups = buildClaimGroups(ledgerSnapshot.evidence);
  const sourceConflicts = findSourceConflicts(claimGroups);
  const configuredSourceIds = config.sources.map((source) => source.id);
  const operationSetConflicts = findOperationSetConflicts(
    operationSupport(ledgerSnapshot, configuredSourceIds),
    planned.fullyExaminedSourceIds,
    declaredCoverage(config.sources),
  );
  const resolvedPolicy = configuredPolicyResolver(
    config.reconciliation,
    'resolved',
    ledgerSnapshot.evidence,
    ledgerSnapshot.sources,
  );
  const resolvedContracts = operationCandidates.map((candidate) =>
    projectResolvedContract(
      candidate,
      claimGroups,
      ledgerSnapshot.evidence,
      resolvedPolicy,
    ),
  );
  const coreArtifacts = await writeCoreArtifacts({
    config,
    ledger: ledgerSnapshot,
    claimGroups,
    sourceConflicts,
    operationSetConflicts,
    planningContracts,
    resolvedContracts,
  });
  await writeReviewConflicts(
    planned,
    executed,
    ledgerSnapshot,
    sourceConflicts,
    resolvedContracts,
  );
  const openapiCandidate = config.openapiOutput?.enabled
    ? await writeOpenApiCandidate(
        config,
        buildOpenApiCandidate({
          contracts: resolvedContracts,
          catalogs: responseCatalogs,
          claimGroups,
          title: config.openapiOutput.title,
          version: config.openapiOutput.version,
          runId: run.id,
        }),
      )
    : undefined;
  const pluginFailures = pluginDiagnostics.list();
  if (pluginFailures.length)
    log(
      `[plugin] ${pluginFailures.length} recoverable plugin failure(s); see plugins.json`,
    );
  const runArtifacts = await writeRunArtifacts({
    config,
    entries,
    crawl,
    ledger: ledgerSnapshot,
    sourceConflicts,
    operationSetConflicts,
    operationExistencePolicies: planned.operationExistencePolicies,
    planningContracts,
    resolvedContracts,
    coreArtifacts,
    run: { ...run, completedAt: nowIso() },
    openapiCandidate,
    plugins: buildPluginsArtifact(
      extensions,
      pluginFailures,
      new Map(
        entries.map((entry) => [
          operationId(
            entry.report.operation?.method ?? '',
            entry.report.operation?.path ?? '',
          ),
          `endpoints/${entry.slug}/report.json`,
        ]),
      ),
    ),
    extractionCoverage: buildExtractionCoverage({
      sources: config.sources.map((source) => ({
        id: source.id,
        kind: source.kind,
        provider: source.provider,
        profiles: source.profileChain,
      })),
      results: providerResults,
      operations: coverageOperations,
    }),
    unreachableOrigins,
  });
  await assertOutputPackageIntegrity(config.outputDir);
  const operations = runArtifacts.inventory.operations;
  const summary = {
    endpoints: runArtifacts.index.endpoints.length,
    blocked: operations.filter((operation) => operation.readiness === 'blocked')
      .length,
    failed: operations.filter(
      (operation) =>
        operation.validationResult === 'fail' ||
        operation.validationResult === 'execution-error',
    ).length,
    outputDir: config.outputDir,
  };
  log(`[done] endpoints=${summary.endpoints} output=${summary.outputDir}`);
  return summary;
}
