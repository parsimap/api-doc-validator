import { reviewedSetConflicts } from '../evidence/operation-sets.js';
import path from 'node:path';
import type { DocumentationAcquisition } from '../acquisition.js';
import type { ClaimGroup, SourceConflict } from '../evidence/claim-groups.js';
import type { EvidenceLedgerSnapshot } from '../evidence/ledger.js';
import type { OperationSetConflict } from '../evidence/operation-sets.js';
import type { AppliedManualOverride } from '../evidence/manual-overrides.js';
import type {
  ManualContractAssociation,
  MergedCandidates,
} from '../evidence/manual-contracts.js';
import type { ExtractionResult } from '../evidence/model.js';
import type { PlanningContractProjection } from '../reconciliation/planning.js';
import { collectRedactionPolicy } from '../redact.js';
import type {
  CrawlResult,
  DocumentationContract,
  ResolvedValidatorConfig,
} from '../types.js';
import { nowIso } from '../util.js';
import { writeJson } from './write.js';
import type { CoreArtifactReferences } from './core-artifacts.js';
import { DISCOVERY_SCHEMA_PATH, discoverySchema } from './artifact-schemas.js';
import { assertValidArtifact } from '../core/artifact-validation.js';

export interface DiscoveryArtifactInput {
  config: ResolvedValidatorConfig;
  acquisitions: DocumentationAcquisition[];
  crawl: CrawlResult;
  extractionInputs: Array<{
    source: ResolvedValidatorConfig['sources'][number];
  }>;
  extractionResults: ExtractionResult[];
  manualContractResults: ExtractionResult[];
  openApiResults: Array<{
    configuredSourceId: string;
    result: ExtractionResult;
  }>;
  pluginSourceResults: Array<{
    configuredSourceId: string;
    result: ExtractionResult;
  }>;
  manualContracts: ManualContractAssociation;
  overrideApplications: AppliedManualOverride[];
  rescuedOverrideApplications: AppliedManualOverride[];
  merged: MergedCandidates;
  ledgerSnapshot: EvidenceLedgerSnapshot;
  claimGroups: ClaimGroup[];
  sourceConflicts: SourceConflict[];
  operationSetConflicts: OperationSetConflict[];
  coreArtifacts: CoreArtifactReferences;
  planningContracts: PlanningContractProjection[];
  contracts: DocumentationContract[];
}

/** Builds the compatibility discovery artifact without performing I/O. */
// eslint-disable-next-line max-lines-per-function -- mirrors the complete published artifact
export function buildDiscoveryArtifact(input: DiscoveryArtifactInput) {
  const {
    config,
    acquisitions,
    crawl,
    extractionInputs,
    extractionResults,
    manualContractResults,
    openApiResults,
    pluginSourceResults,
    manualContracts,
    overrideApplications,
    rescuedOverrideApplications,
    merged,
    ledgerSnapshot,
    claimGroups,
    sourceConflicts,
    operationSetConflicts,
    coreArtifacts,
    planningContracts,
    contracts,
  } = input;
  const rescuedDocumentationUrls = new Set(
    rescuedOverrideApplications.map((application) => application.matchedKey),
  );
  return {
    generatedAt: nowIso(),
    docsRoot: config.docsRoot,
    mode: crawl.mode,
    selectedPages: config.pages ?? [],
    stats: crawl.stats,
    truncated: crawl.truncated,
    failures: crawl.failures,
    sources: config.sources.map((source) => {
      const acquisition = acquisitions.find(
        (candidate) => candidate.source.id === source.id,
      );
      const results = extractionResults.filter(
        (_, index) => extractionInputs[index].source.id === source.id,
      );
      return {
        id: source.id,
        kind: source.kind,
        provider: source.provider,
        adapter: source.adapter,
        profiles: source.profileChain ?? [],
        location: source.configuredLocation,
        acquisition: acquisition
          ? {
              mode: acquisition.crawl.mode,
              selectedPages: source.pages ?? [],
              stats: acquisition.crawl.stats,
              truncated: acquisition.crawl.truncated,
              failures: acquisition.crawl.failures,
            }
          : undefined,
        pagesWithOperations: results.filter(
          (result) => result.operationCandidates.length > 0,
        ).length,
        operationCandidates: results.reduce(
          (total, result) => total + result.operationCandidates.length,
          0,
        ),
      };
    }),
    extraction: extractionResults.map((result, index) => ({
      configuredSourceId: extractionInputs[index].source.id,
      sourceId: result.source.id,
      sourceKind: result.source.kind,
      provider: result.source.provider,
      completeness: result.completeness,
      operationCandidates: result.operationCandidates.map(
        (candidate) => candidate.id,
      ),
      diagnostics: result.diagnostics,
    })),
    manualContracts: manualContractResults.map((result) => ({
      sourceId: result.source.id,
      locator: result.source.locator,
      operationCandidates: result.operationCandidates.map(
        (candidate) => candidate.id,
      ),
      diagnostics: [
        ...result.diagnostics,
        ...manualContracts.diagnostics.filter(
          (diagnostic) => diagnostic.sourceId === result.source.id,
        ),
      ],
    })),
    specifications: openApiResults.map(({ configuredSourceId, result }) => ({
      configuredSourceId,
      sourceId: result.source.id,
      locator: result.source.locator,
      lineage: result.source.lineage ?? [],
      completeness: result.completeness,
      operationCandidates: result.operationCandidates.map(
        (candidate) => candidate.id,
      ),
      diagnostics: result.diagnostics,
    })),
    pluginSources: pluginSourceResults.map(
      ({ configuredSourceId, result }) => ({
        configuredSourceId,
        sourceId: result.source.id,
        locator: result.source.locator,
        provider: result.source.provider,
        plugin: result.source.plugin,
        completeness: result.completeness,
        operationCandidates: result.operationCandidates.map(
          (candidate) => candidate.id,
        ),
        diagnostics: result.diagnostics,
      }),
    ),
    configuredOverrides: overrideApplications.flatMap((application) =>
      application.result
        ? [
            {
              matchedKey: application.matchedKey,
              sourceId: application.result.source.id,
              operationId: application.candidate.id,
              evidenceItems: application.result.evidence.length,
              diagnostics: application.result.diagnostics,
            },
          ]
        : [],
    ),
    reconciliation: {
      ledgerSchemaVersion: ledgerSnapshot.schemaVersion,
      sources: ledgerSnapshot.sources.length,
      evidenceItems: ledgerSnapshot.evidence.length,
      claimGroups: claimGroups.length,
      conflicts:
        sourceConflicts.length + reviewedSetConflicts(operationSetConflicts),
      artifacts: coreArtifacts,
      planningContracts: planningContracts.map((projection) => ({
        schemaVersion: projection.schemaVersion,
        operationId: projection.operationId,
        executable: projection.executable,
        selectedClaims: projection.reconciliationBasis.filter(
          (resolution) => resolution.status === 'selected',
        ).length,
        unresolvedClaimGroupIds: projection.unresolvedClaimGroupIds,
      })),
    },
    endpointPages: contracts.map((contract) => ({
      service: contract.service,
      documentationUrl: contract.documentationUrl,
      endpoint: contract.endpoint,
    })),
    duplicateEndpointPages: merged.duplicates,
    mergedFactConflicts: merged.conflicts,
    nonEndpointPages: extractionResults.filter(
      (result) =>
        result.operationCandidates.length === 0 &&
        !rescuedDocumentationUrls.has(result.source.locator) &&
        !manualContracts.rescuedLocators.has(result.source.locator),
    ).length,
  };
}

export async function writeDiscoveryArtifact(
  config: ResolvedValidatorConfig,
  artifact: ReturnType<typeof buildDiscoveryArtifact>,
): Promise<void> {
  assertValidArtifact(DISCOVERY_SCHEMA_PATH, artifact, 'discovery.json');
  await Promise.all([
    writeJson(
      path.join(config.outputDir, 'discovery.json'),
      artifact,
      collectRedactionPolicy(config),
    ),
    writeJson(
      path.join(config.outputDir, DISCOVERY_SCHEMA_PATH),
      discoverySchema,
      collectRedactionPolicy(config),
    ),
  ]);
}
