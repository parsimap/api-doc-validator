import { applyAcceptancePolicy } from '../acceptance.js';
import { registerConfiguredSources } from '../acquisition.js';
import {
  configuredCredentialLocations,
  type CredentialLocations,
} from '../evidence/credentials.js';
import {
  buildClaimGroups,
  findSourceConflicts,
  type ClaimGroup,
  type SourceConflict,
} from '../evidence/claim-groups.js';
import type { EvidenceLedgerSnapshot } from '../evidence/ledger.js';
import {
  declaredCoverage,
  fullyExaminedSourceIds,
  findOperationSetConflicts,
  operationSupport,
  type OperationSetConflict,
} from '../evidence/operation-sets.js';
import {
  associateManualContracts,
  mergeDuplicateCandidates,
  type ManualContractAssociation,
  type MergedCandidates,
} from '../evidence/manual-contracts.js';
import {
  applyManualOverrideEvidence,
  rescueOperationWithManualOverride,
  type AppliedManualOverride,
} from '../evidence/manual-overrides.js';
import type { EvidenceItem, OperationCandidate } from '../evidence/model.js';
import type { ResolvedValidatorConfig } from '../configuration/model.js';
import { uncoveredIdentityCandidates } from './uncovered-identities.js';
import {
  declaredRoutes,
  identifyingSources,
  planningBlockFor,
  type PathSegmentEvidence,
} from './planning-blocks.js';
import {
  EMPTY_EXTENSION_REGISTRY,
  type ExtensionRegistry,
} from '../plugins/registry.js';
import {
  configuredOverridePolicy,
  executionContract,
  projectPlanningContract,
  type PlanningContractProjection,
} from '../reconciliation/planning.js';
import { configuredPolicyResolver } from '../reconciliation/configured.js';
import { collectSensitiveParameterValues } from '../redact.js';
import {
  applyOperationExistencePlanningPolicy,
  operationExistenceDecisions,
  type AppliedOperationExistencePolicy,
} from '../reconciliation/operation-existence.js';
import { extractConfiguredOperationSource } from './configured-operation-source.js';
import type {
  DocumentationContract,
  PostmanCollectionEvidence,
} from '../types.js';
import { normalizeDocumentedContractValues } from '../value-normalization.js';
import {
  writeCoreArtifacts,
  type CoreArtifactReferences,
} from '../output/core-artifacts.js';
import {
  buildDiscoveryArtifact,
  writeDiscoveryArtifact,
} from '../output/discovery.js';
import type { CollectedEvidence } from './collect-evidence.js';
import type { RunLog } from './execute-operations.js';

function runCredentialLocations(
  config: CollectedEvidence['config'],
  extensions: ExtensionRegistry,
): CredentialLocations {
  const locations: CredentialLocations[] = [
    {
      headers: (config.redaction?.sensitiveNames ?? []).map((name) =>
        name.toLowerCase(),
      ),
      query: (config.redaction?.sensitiveNames ?? []).map((name) =>
        name.toLowerCase(),
      ),
    },
    configuredCredentialLocations(
      config.auth,
      config.auth.type === 'plugin'
        ? extensions.authenticationProviders.find(
            ({ definition }) => definition.name === config.auth.provider,
          )?.definition.credentialNames
        : undefined,
    ),
  ];
  for (const source of Object.values(config.auth.securitySchemes ?? {})) {
    if (source === 'configured') continue;
    if ('plugin' in source) {
      locations.push(
        configuredCredentialLocations(
          undefined,
          extensions.authenticationProviders.find(
            ({ definition }) => definition.name === source.plugin,
          )?.definition.credentialNames,
        ),
      );
    } else {
      locations.push(configuredCredentialLocations(source));
    }
  }
  return {
    headers: [...new Set(locations.flatMap((item) => item.headers))],
    query: [...new Set(locations.flatMap((item) => item.query))],
  };
}

export interface PlannedOperations extends CollectedEvidence {
  manualContracts: ManualContractAssociation;
  overrideApplications: AppliedManualOverride[];
  rescuedOverrideApplications: AppliedManualOverride[];
  merged: MergedCandidates;
  operationCandidates: OperationCandidate[];
  postmanCollections: PostmanCollectionEvidence[];
  ledgerSnapshot: EvidenceLedgerSnapshot;
  claimGroups: ClaimGroup[];
  sourceConflicts: SourceConflict[];
  operationSetConflicts: OperationSetConflict[];
  /** Configured sources that can establish that an operation is missing. */
  fullyExaminedSourceIds: string[];
  operationExistencePolicies: AppliedOperationExistencePolicy[];
  planningContracts: PlanningContractProjection[];
  coreArtifacts: CoreArtifactReferences;
  contracts: DocumentationContract[];
}

/** The configured base path and concrete-segment patterns that the concrete-path rule uses. */
function configuredPathEvidence(
  config: ResolvedValidatorConfig,
): Omit<PathSegmentEvidence, 'declaredRoutes'> {
  let basePath: string | undefined;
  try {
    basePath = config.apiBaseUrl
      ? new URL(config.apiBaseUrl).pathname
      : undefined;
  } catch {
    basePath = undefined;
  }
  return {
    basePath,
    concreteSegmentPatterns: (
      config.planning?.concretePathSegmentPatterns ?? []
    ).map((pattern) => new RegExp(pattern)),
  };
}

/**
 * The execution contract with the planning block the same rules give every operation: a concrete
 * path is never probed, and a contract projected from evidence alone must also settle its parameter
 * locations and need no request body.
 */
function withPlanningBlock(
  contract: DocumentationContract,
  operationId: string,
  evidenceOnly: boolean,
  evidence: readonly EvidenceItem[],
  pathEvidence: Omit<PathSegmentEvidence, 'declaredRoutes'>,
  log: RunLog,
): DocumentationContract {
  const planningBlock = planningBlockFor(contract, {
    evidenceOnly,
    identifiedBy: identifyingSources(operationId, evidence),
    pathEvidence: {
      ...pathEvidence,
      declaredRoutes: declaredRoutes(operationId, evidence),
    },
  });
  if (!planningBlock || planningBlock === contract.planningBlock)
    return contract;
  log(`[planning] ${operationId} not planned: ${planningBlock.code}`);
  return { ...contract, planningBlock };
}

/** Reconciles extracted evidence and creates executable operation contracts. */
// eslint-disable-next-line max-lines-per-function -- one explicit orchestration stage
export async function planOperations(
  collected: CollectedEvidence,
  log: RunLog,
): Promise<PlannedOperations> {
  const {
    config,
    acquisitions,
    extractionCapturedAt,
    extractionResults,
    manualContractResults,
    openApiResults,
    pluginSourceResults,
    evidenceLedger,
    providerRegistry,
    providerResults,
  } = collected;
  const extensions = config.extensions ?? EMPTY_EXTENSION_REGISTRY;
  const manualContracts = associateManualContracts(
    extractionResults.flatMap((result) => result.operationCandidates),
    extractionResults,
    manualContractResults,
  );
  const extractedCandidates = [
    ...manualContracts.candidates,
    ...openApiResults.flatMap(({ result }) => result.operationCandidates),
    ...pluginSourceResults.flatMap(({ result }) => result.operationCandidates),
  ];
  const candidateOverrideApplications = extractedCandidates.map((candidate) =>
    applyManualOverrideEvidence(
      candidate,
      config.manualOverrides,
      extractionCapturedAt,
    ),
  );
  const rescuedOverrideApplications = extractionResults
    .filter(
      (result) => !manualContracts.rescuedLocators.has(result.source.locator),
    )
    .flatMap((result) => {
      const rescued = rescueOperationWithManualOverride(
        result,
        config.manualOverrides,
        extractionCapturedAt,
      );
      return rescued ? [rescued] : [];
    });
  const overrideApplications = [
    ...candidateOverrideApplications,
    ...rescuedOverrideApplications,
  ];
  for (const application of overrideApplications) {
    if (application.result)
      evidenceLedger.addProviderResult(application.result);
  }
  const merged = mergeDuplicateCandidates(
    overrideApplications.map((application) => ({
      ...application.candidate,
      contract: normalizeDocumentedContractValues(
        application.candidate.contract,
      ),
    })),
  );
  const documentedCandidates = merged.candidates;

  const postmanCollections: PostmanCollectionEvidence[] = [];
  const operationTargets = documentedCandidates.flatMap(({ contract }) => {
    if (!contract.endpoint) return [];
    const { method, path } = contract.endpoint;
    return [{ method, path }];
  });
  const credentialLocations = runCredentialLocations(config, extensions);
  const runtimeSecrets = (config.runtimeSecrets ??= new Set());
  for (const source of config.sources) {
    if (!providerRegistry.requiresOperationTargets(source.provider)) continue;
    const { result, postmanCollection } =
      await extractConfiguredOperationSource(source, {
        registry: providerRegistry,
        fetchText: collected.fetchText,
        capturedAt: extractionCapturedAt,
        pluginDiagnostics: collected.pluginDiagnostics,
        credentialLocations,
        operationTargets,
        runtimeSecrets,
      });
    if (postmanCollection) postmanCollections.push(postmanCollection);
    log(
      `[evidence] source=${source.id} provider=${source.provider} contributed ${result.evidence.length} facts`,
    );
    evidenceLedger.addProviderResult(result);
    providerResults.push({ configuredSourceId: source.id, result });
  }
  registerConfiguredSources(
    evidenceLedger,
    [...config.sources, ...(config.referencedSources ?? [])],
    providerRegistry,
    extractionCapturedAt,
  );
  const ledgerSnapshot = evidenceLedger.snapshot();
  collectSensitiveParameterValues(ledgerSnapshot.evidence, config);
  // Any source can identify an operation without supplying its contract; list it rather than drop it.
  const uncoveredCandidates = uncoveredIdentityCandidates(
    ledgerSnapshot.evidence,
    ledgerSnapshot.sources,
    documentedCandidates,
  );
  for (const candidate of uncoveredCandidates)
    log(
      `[planning] ${candidate.id} has no candidate from any source; its contract is projected from evidence`,
    );
  const operationCandidates = [...documentedCandidates, ...uncoveredCandidates];
  const claimGroups = buildClaimGroups(ledgerSnapshot.evidence);
  const sourceConflicts = findSourceConflicts(claimGroups);
  const configuredSourceIds = config.sources.map((source) => source.id);
  const support = operationSupport(ledgerSnapshot, configuredSourceIds);
  const incompleteCrawls = new Set(
    acquisitions
      .filter(({ crawl }) => crawl.truncated || crawl.failures.length > 0)
      .map(({ source }) => source.id),
  );
  const examined = fullyExaminedSourceIds(
    providerResults,
    configuredSourceIds.filter((id) => !incompleteCrawls.has(id)),
  );
  const operationSetConflicts = findOperationSetConflicts(
    support,
    examined,
    declaredCoverage(config.sources),
  );
  const operationExistencePolicies = operationExistenceDecisions(
    config.reconciliation?.operationExistence,
    operationCandidates.map((candidate) => candidate.id),
    support,
    examined,
  );
  const existenceByOperation = new Map(
    operationExistencePolicies.map((decision) => [
      decision.operationId,
      decision,
    ]),
  );
  const planningPolicy = configuredOverridePolicy(
    ledgerSnapshot.evidence,
    configuredPolicyResolver(
      config.reconciliation,
      'planning',
      ledgerSnapshot.evidence,
      ledgerSnapshot.sources,
    ),
  );
  const planningContracts = operationCandidates.map((candidate) =>
    projectPlanningContract(
      candidate,
      claimGroups,
      [planningPolicy],
      ledgerSnapshot.evidence,
    ),
  );
  const uncoveredIds = new Set(
    uncoveredCandidates.map((candidate) => candidate.id),
  );
  const pathEvidence = configuredPathEvidence(config);
  const contracts = operationCandidates.map((candidate, index) => {
    let contract = applyAcceptancePolicy(
      executionContract(candidate.contract, planningContracts[index]),
      config,
    );
    const existence = existenceByOperation.get(candidate.id);
    contract = applyOperationExistencePlanningPolicy(contract, existence);
    return withPlanningBlock(
      contract,
      candidate.id,
      uncoveredIds.has(candidate.id),
      ledgerSnapshot.evidence,
      pathEvidence,
      log,
    );
  });
  // A planning block is a planning decision, so the published projection must not call it executable.
  const publishedPlanningContracts = planningContracts.map(
    (projection, index) =>
      contracts[index].planningBlock && projection.executable
        ? { ...projection, executable: false }
        : projection,
  );
  const coreArtifacts = await writeCoreArtifacts({
    config,
    ledger: ledgerSnapshot,
    claimGroups,
    sourceConflicts,
    operationSetConflicts,
    planningContracts: publishedPlanningContracts,
  });
  const planned: PlannedOperations = {
    ...collected,
    manualContracts,
    overrideApplications,
    rescuedOverrideApplications,
    merged,
    operationCandidates,
    postmanCollections,
    ledgerSnapshot,
    claimGroups,
    sourceConflicts,
    operationSetConflicts,
    fullyExaminedSourceIds: examined,
    operationExistencePolicies,
    planningContracts: publishedPlanningContracts,
    coreArtifacts,
    contracts,
  };
  await writeDiscoveryArtifact(config, buildDiscoveryArtifact(planned));
  return planned;
}
