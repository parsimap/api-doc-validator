import { reviewedSetConflicts } from '../evidence/operation-sets.js';
import path from 'node:path';
import { operationId } from '../evidence/identity.js';
import type { SourceConflict } from '../evidence/claim-groups.js';
import type { EvidenceLedgerSnapshot } from '../evidence/ledger.js';
import {
  operationSupport,
  type OperationSetConflict,
} from '../evidence/operation-sets.js';
import {
  PLANNING_CONTRACT_SCHEMA_VERSION,
  type PlanningContractProjection,
} from '../reconciliation/planning.js';
import {
  RESOLVED_CONTRACT_SCHEMA_VERSION,
  type ResolvedContractProjection,
} from '../reconciliation/resolved.js';
import { ENDPOINT_CONTRACT_SCHEMA_VERSION } from '../contracts/model.js';
import { EVIDENCE_INDEX_SCHEMA_VERSION } from './evidence-index.js';
import {
  buildRunCatalogs,
  DECISIONS_CATALOG_SCHEMA_VERSION,
  FINDINGS_CATALOG_SCHEMA_VERSION,
} from './run-catalogs.js';
import {
  applyReleaseReadiness,
  buildReleaseReadiness,
  RELEASE_READINESS_SCHEMA_VERSION,
  type ReleaseReadinessArtifact,
} from './release-readiness.js';
import { buildRunReview } from './run-review.js';
import {
  operationValidationResult,
  type OperationValidationResult,
} from './validation-result.js';
import { buildSourceMap, type SourceMapArtifact } from './source-map.js';
import type { ExtractionCoverageArtifact } from './extraction-coverage.js';
import {
  ENDPOINT_REPORT_SCHEMA_VERSION,
  EXECUTION_EVIDENCE_SCHEMA_VERSION,
  PROBE_PLAN_SCHEMA_VERSION,
  EXTRACTION_COVERAGE_SCHEMA_PATH,
  EXTRACTION_COVERAGE_SCHEMA_VERSION,
  SOURCE_MAP_SCHEMA_PATH,
  SOURCE_MAP_SCHEMA_VERSION,
  RESPONSE_CATALOG_SCHEMA_VERSION,
  OPENAPI_PROVENANCE_SCHEMA_VERSION,
  OPENAPI_UNRESOLVED_SCHEMA_VERSION,
  PLUGINS_SCHEMA_PATH,
  PLUGINS_SCHEMA_VERSION,
  MANIFEST_SCHEMA_PATH,
  INVENTORY_SCHEMA_PATH,
  FINDINGS_CATALOG_SCHEMA_PATH,
  DECISIONS_CATALOG_SCHEMA_PATH,
  RELEASE_READINESS_SCHEMA_PATH,
  INVENTORY_SCHEMA_VERSION,
  INVENTORY_OPERATION_EXISTENCE_SCHEMA_VERSION,
  MANIFEST_SCHEMA_VERSION,
} from './artifact-schemas.js';
import { assertValidArtifact } from '../core/artifact-validation.js';
import type { PluginsArtifact } from './plugins-artifact.js';
import { collectRedactionPolicy } from '../redact.js';
import type { PlanningBlock } from '../contracts/documentation-contract.js';
import type { AppliedOperationExistencePolicy } from '../reconciliation/operation-existence.js';
import type {
  CrawlResult,
  ReportEntry,
  ReportIndex,
  ResolvedValidatorConfig,
  ValidatorConfig,
} from '../types.js';
import { TOOL_NAME, TOOL_VERSION } from '../tool.js';
import { nowIso } from '../util.js';
import { writeJson, writeText } from './write.js';
import {
  CLAIM_GROUPS_ARTIFACT_VERSION,
  EVIDENCE_LEDGER_ARTIFACT_VERSION,
  SOURCE_CONFLICTS_ARTIFACT_VERSION,
  SOURCE_REGISTRY_ARTIFACT_VERSION,
  type CoreArtifactReferences,
} from './core-artifacts.js';

export {
  INVENTORY_SCHEMA_VERSION,
  MANIFEST_SCHEMA_VERSION,
} from './artifact-schemas.js';
export { TOOL_VERSION };

export type InventoryValidationResult = OperationValidationResult;
export type InventoryReadiness =
  'candidate-ready' | 'review-required' | 'blocked' | 'not-evaluated';

export interface InventoryEntry {
  operationId: string;
  slug: string;
  service?: string;
  documentationUrl?: string;
  method?: string;
  path?: string;
  contributingSourceIds: string[];
  corroboration: 'single-source' | 'multiple-sources' | 'unattributed';
  validationResult: InventoryValidationResult;
  responseExtractionCompleteness: string;
  findingCount: number;
  highSeverityFindingCount: number;
  pendingDecisionCount: number;
  planningBlock?: PlanningBlock;
  operationExistencePolicy?: Omit<
    AppliedOperationExistencePolicy,
    'operationId' | 'evidenceIds' | 'supportingSourceIds'
  >;
  readiness: InventoryReadiness;
  artifacts: {
    planningContract?: string;
    planningContractCandidates?: string[];
    resolvedContract?: string;
    resolvedContractCandidates?: string[];
    evidenceIndex: string;
    openapiInput: string;
    report: string;
    review: string;
    probePlan?: string;
    sourceMap?: string;
    responseCatalog?: string;
  };
}

export interface InventoryArtifact {
  schemaVersion:
    | typeof INVENTORY_SCHEMA_VERSION
    | typeof INVENTORY_OPERATION_EXISTENCE_SCHEMA_VERSION;
  operations: InventoryEntry[];
}

export interface RunArtifactInput {
  config: ResolvedValidatorConfig;
  entries: ReportEntry[];
  crawl: CrawlResult;
  ledger: EvidenceLedgerSnapshot;
  sourceConflicts: SourceConflict[];
  operationSetConflicts: OperationSetConflict[];
  operationExistencePolicies?: AppliedOperationExistencePolicy[];
  planningContracts: PlanningContractProjection[];
  resolvedContracts: ResolvedContractProjection[];
  coreArtifacts: CoreArtifactReferences;
  run: { id: string; startedAt: string; completedAt: string };
  extractionCoverage?: ExtractionCoverageArtifact;
  /** Output-relative paths of the optional candidate OpenAPI package. */
  openapiCandidate?: {
    specification: string;
    provenance: string;
    unresolved: string;
  };
  /** The plugin registry; written as plugins.json when plugins are configured. */
  plugins?: PluginsArtifact;
  /** API origins disabled after repeated transport failures. */
  unreachableOrigins?: string[];
}

function executionOverall(entry: ReportEntry): InventoryValidationResult {
  return operationValidationResult(
    Array.isArray(entry.report.executions) ? entry.report.executions : [],
  );
}

function corroboration(
  sourceIds: readonly string[],
): InventoryEntry['corroboration'] {
  if (sourceIds.length > 1) return 'multiple-sources';
  return sourceIds.length === 1 ? 'single-source' : 'unattributed';
}

/** The inventory field for an operation listed without a contract; absent for every other operation. */
function planningBlockField(
  entry: ReportEntry,
): Pick<InventoryEntry, 'planningBlock'> {
  return entry.planningBlock
    ? { planningBlock: structuredClone(entry.planningBlock) }
    : {};
}

function operationArtifactReferences(
  entry: ReportEntry,
  operation: string,
  coreArtifacts?: CoreArtifactReferences,
): InventoryEntry['artifacts'] {
  const planning =
    coreArtifacts?.planningContracts.filter(
      (reference) => reference.operationId === operation,
    ) ?? [];
  const resolved =
    coreArtifacts?.resolvedContracts.filter(
      (reference) => reference.operationId === operation,
    ) ?? [];
  return {
    planningContract: planning.find((reference) => reference.canonical)
      ?.artifact,
    planningContractCandidates: planning.some(
      (reference) => !reference.canonical,
    )
      ? planning.map((reference) => reference.artifact)
      : undefined,
    resolvedContract: resolved.find((reference) => reference.canonical)
      ?.artifact,
    resolvedContractCandidates: resolved.some(
      (reference) => !reference.canonical,
    )
      ? resolved.map((reference) => reference.artifact)
      : undefined,
    evidenceIndex: `endpoints/${entry.slug}/evidence/index.json`,
    openapiInput: `endpoints/${entry.slug}/openapi-input.json`,
    report: `endpoints/${entry.slug}/report.json`,
    review: `endpoints/${entry.slug}/review.md`,
    probePlan: entry.probePlan,
    responseCatalog: entry.responseCatalog,
  };
}

function inventoryEntry(
  entry: ReportEntry,
  supportingSources: ReadonlyMap<string, string[]>,
  coreArtifacts?: CoreArtifactReferences,
  operationExistence?: ReadonlyMap<string, AppliedOperationExistencePolicy>,
): InventoryEntry {
  const method = entry.report.operation?.method;
  const endpointPath = entry.report.operation?.path;
  const id =
    method && endpointPath
      ? operationId(method, endpointPath)
      : `operation:unknown:${entry.slug}`;
  const contributingSourceIds = supportingSources.get(id) ?? [];
  const policy = operationExistence?.get(id);
  return {
    operationId: id,
    slug: entry.slug,
    service: entry.report.service,
    documentationUrl: entry.report.documentationUrl,
    method,
    path: endpointPath,
    contributingSourceIds,
    corroboration: corroboration(contributingSourceIds),
    validationResult: executionOverall(entry),
    responseExtractionCompleteness:
      entry.report.sourceCompleteness?.responses?.status ?? 'unknown',
    findingCount: entry.report.findings?.length ?? 0,
    highSeverityFindingCount: (entry.report.findings ?? []).filter(
      (finding) => finding.severity === 'high',
    ).length,
    pendingDecisionCount: (entry.report.decisions ?? []).filter(
      (decision) => decision.status === 'pending',
    ).length,
    ...planningBlockField(entry),
    ...(policy
      ? {
          operationExistencePolicy: {
            ruleId: policy.ruleId,
            referenceSourceIds: policy.referenceSourceIds,
            disposition: policy.disposition,
            membership: policy.membership,
            ...(policy.unexaminedReferenceSourceIds?.length
              ? {
                  unexaminedReferenceSourceIds: [
                    ...policy.unexaminedReferenceSourceIds,
                  ],
                }
              : {}),
          },
        }
      : {}),
    readiness: 'not-evaluated',
    artifacts: operationArtifactReferences(entry, id, coreArtifacts),
  };
}

function manifestReconciliation(
  config: ResolvedValidatorConfig,
): NonNullable<ResolvedValidatorConfig['reconciliation']> {
  return {
    policies: config.reconciliation?.policies ?? [],
    ...(config.reconciliation?.operationExistence
      ? { operationExistence: config.reconciliation.operationExistence }
      : {}),
  };
}

export function buildInventory(
  entries: ReportEntry[],
  planningContracts: PlanningContractProjection[] = [],
  ledger: EvidenceLedgerSnapshot = {
    schemaVersion: '1.0.0',
    sources: [],
    evidence: [],
  },
  coreArtifacts?: CoreArtifactReferences,
  configuredSourceIds: readonly string[] = [],
  operationExistencePolicies: readonly AppliedOperationExistencePolicy[] = [],
): InventoryArtifact {
  const supportingSources = new Map(
    operationSupport(ledger, configuredSourceIds).map((support) => [
      support.operationId,
      support.sourceIds,
    ]),
  );
  const operationExistence = new Map(
    operationExistencePolicies.map((decision) => [
      decision.operationId,
      decision,
    ]),
  );
  return {
    schemaVersion: operationExistencePolicies.length
      ? INVENTORY_OPERATION_EXISTENCE_SCHEMA_VERSION
      : INVENTORY_SCHEMA_VERSION,
    operations: entries.map((entry) =>
      inventoryEntry(
        entry,
        supportingSources,
        coreArtifacts,
        operationExistence,
      ),
    ),
  };
}

export function buildCompatibilityIndex(
  config: ValidatorConfig,
  inventory: InventoryArtifact,
  crawl: CrawlResult,
  generatedAt = nowIso(),
): ReportIndex {
  return {
    schemaVersion: 6,
    generatedAt,
    documentationRoot: config.docsRoot,
    apiBaseUrl: config.apiBaseUrl,
    dryRun: config.dryRun,
    discoveryMode: crawl.mode,
    selectedPages: config.pages ?? [],
    crawl: crawl.stats,
    crawlTruncated: crawl.truncated,
    crawlFailures: crawl.failures,
    endpoints: inventory.operations.map((operation) => ({
      slug: operation.slug,
      service: operation.service,
      documentationUrl: operation.documentationUrl,
      method: operation.method,
      path: operation.path,
      responseExtractionCompleteness: operation.responseExtractionCompleteness,
      findingCount: operation.findingCount,
      highSeverityFindingCount: operation.highSeverityFindingCount,
      pendingDecisionCount: operation.pendingDecisionCount,
      openapiInput: operation.artifacts.openapiInput,
      report: operation.artifacts.report,
      review: operation.artifacts.review,
    })),
  };
}

function manifestWarnings(
  input: RunArtifactInput,
  readiness: ReleaseReadinessArtifact,
): Array<{ code: string; count: number }> {
  return [
    input.config.unresolvedCredentials?.length
      ? {
          code: 'UNRESOLVED_CREDENTIALS',
          count: input.config.unresolvedCredentials.length,
        }
      : null,
    input.crawl.truncated ? { code: 'CRAWL_TRUNCATED', count: 1 } : null,
    input.crawl.failures.length
      ? { code: 'CRAWL_FAILURES', count: input.crawl.failures.length }
      : null,
    input.unreachableOrigins?.length
      ? {
          code: 'ORIGIN_UNREACHABLE',
          count: input.unreachableOrigins.length,
        }
      : null,
    input.sourceConflicts.length +
    reviewedSetConflicts(input.operationSetConflicts)
      ? {
          code: 'SOURCE_CONFLICTS',
          count:
            input.sourceConflicts.length +
            reviewedSetConflicts(input.operationSetConflicts),
        }
      : null,
    input.coreArtifacts.planningContracts.some(
      (reference) => !reference.canonical,
    )
      ? {
          code: 'AMBIGUOUS_PLANNING_CANDIDATES',
          count: input.coreArtifacts.planningContracts.filter(
            (reference) => !reference.canonical,
          ).length,
        }
      : null,
    readiness.outcome === 'blocked'
      ? {
          code: 'RELEASE_BLOCKED',
          count:
            readiness.operations.filter(
              (operation) => operation.outcome === 'blocked',
            ).length || 1,
        }
      : null,
    readiness.outcome === 'review-required'
      ? {
          code: 'RELEASE_REVIEW_REQUIRED',
          count: readiness.operations.filter(
            (operation) => operation.outcome === 'review-required',
          ).length,
        }
      : null,
    readiness.unusedExceptions.length
      ? {
          code: 'UNUSED_READINESS_EXCEPTIONS',
          count: readiness.unusedExceptions.length,
        }
      : null,
    input.plugins?.diagnostics.length
      ? { code: 'PLUGIN_FAILURES', count: input.plugins.diagnostics.length }
      : null,
  ].filter((warning): warning is { code: string; count: number } =>
    Boolean(warning),
  );
}

function manifest(
  input: RunArtifactInput,
  inventory: InventoryArtifact,
  readiness: ReleaseReadinessArtifact,
) {
  const warnings = manifestWarnings(input, readiness);
  const providers = [
    ...new Map(
      input.ledger.sources.map((source) => [
        `${source.provider.name}@${source.provider.version}`,
        source.provider,
      ]),
    ).values(),
  ];
  const adapters = [
    ...new Set(
      input.ledger.evidence
        .map((item) => item.provenance.adapter)
        .filter((adapter): adapter is string => Boolean(adapter)),
    ),
  ].sort();
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    tool: { name: TOOL_NAME, version: TOOL_VERSION },
    run: {
      id: input.run.id,
      startedAt: input.run.startedAt,
      completedAt: input.run.completedAt,
      status: warnings.length ? 'completed-with-warnings' : 'completed',
    },
    execution: {
      mode: input.config.dryRun ? 'dry-run' : 'live',
      allowWriteMethods: input.config.allowWriteMethods,
    },
    configuration: {
      documentationRoot: input.config.docsRoot,
      apiBaseUrl: input.config.apiBaseUrl,
      discoveryMode: input.crawl.mode,
      sources: (input.config.sources ?? []).map((source) => ({
        id: source.id,
        kind: source.kind,
        location: source.configuredLocation,
        label: source.label,
        revision: source.revision,
        environment: source.environment,
        provider: source.provider,
        adapter: source.adapter,
        profiles: source.profileChain,
        legacy: source.legacy,
      })),
      referencedSources: (input.config.referencedSources ?? []).map(
        (source) => ({
          id: source.id,
          kind: source.kind,
          location: source.configuredLocation,
          revision: source.revision,
          acquired: false,
        }),
      ),
      reconciliation: manifestReconciliation(input.config),
      readiness: input.config.readiness ?? {},
      selectedPages: input.config.pages,
      maxPages: input.config.maxPages,
      request: input.config.request,
      probe: input.config.probe,
      acceptance: {
        classifier: input.config.acceptance?.classifier ?? 'application-status',
      },
      authentication: {
        type: input.config.auth.type ?? 'static',
        provider: input.config.auth.provider,
        headerNames: Object.keys(input.config.auth.headers).sort(),
        queryNames: Object.keys(input.config.auth.query).sort(),
      },
    },
    providers,
    adapters,
    plugins: (input.plugins?.plugins ?? []).map((plugin) => ({
      name: plugin.name,
      version: plugin.version,
      apiVersion: plugin.apiVersion,
    })),
    schemaVersions: {
      manifest: MANIFEST_SCHEMA_VERSION,
      inventory: inventory.schemaVersion,
      sources: SOURCE_REGISTRY_ARTIFACT_VERSION,
      evidenceLedger: EVIDENCE_LEDGER_ARTIFACT_VERSION,
      claimGroups: CLAIM_GROUPS_ARTIFACT_VERSION,
      sourceConflicts: SOURCE_CONFLICTS_ARTIFACT_VERSION,
      endpointContract: ENDPOINT_CONTRACT_SCHEMA_VERSION,
      planningContract: PLANNING_CONTRACT_SCHEMA_VERSION,
      resolvedContract: RESOLVED_CONTRACT_SCHEMA_VERSION,
      evidenceIndex: EVIDENCE_INDEX_SCHEMA_VERSION,
      endpointReport: ENDPOINT_REPORT_SCHEMA_VERSION,
      executionEvidence: EXECUTION_EVIDENCE_SCHEMA_VERSION,
      probePlan: PROBE_PLAN_SCHEMA_VERSION,
      extractionCoverage: EXTRACTION_COVERAGE_SCHEMA_VERSION,
      sourceMap: SOURCE_MAP_SCHEMA_VERSION,
      responseCatalog: RESPONSE_CATALOG_SCHEMA_VERSION,
      openapiProvenance: OPENAPI_PROVENANCE_SCHEMA_VERSION,
      openapiUnresolved: OPENAPI_UNRESOLVED_SCHEMA_VERSION,
      findings: FINDINGS_CATALOG_SCHEMA_VERSION,
      decisions: DECISIONS_CATALOG_SCHEMA_VERSION,
      releaseReadiness: RELEASE_READINESS_SCHEMA_VERSION,
      plugins: PLUGINS_SCHEMA_VERSION,
      compatibilityIndex: 6,
    },
    statistics: {
      sources: input.ledger.sources.length,
      evidenceItems: input.ledger.evidence.length,
      operations: inventory.operations.length,
      sourceConflicts:
        input.sourceConflicts.length +
        reviewedSetConflicts(input.operationSetConflicts),
      findings: inventory.operations.reduce(
        (total, operation) => total + operation.findingCount,
        0,
      ),
      decisions: input.entries.reduce(
        (total, entry) => total + (entry.report.decisions?.length ?? 0),
        0,
      ),
      pendingDecisions: inventory.operations.reduce(
        (total, operation) => total + operation.pendingDecisionCount,
        0,
      ),
      readiness: Object.fromEntries(
        ['candidate-ready', 'review-required', 'blocked'].map((outcome) => [
          outcome,
          inventory.operations.filter(
            (operation) => operation.readiness === outcome,
          ).length,
        ]),
      ),
      crawl: input.crawl.stats,
    },
    warnings,
    artifacts: {
      inventory: 'inventory.json',
      discovery: 'discovery.json',
      compatibilityIndex: 'index.json',
      sources: input.coreArtifacts.sources,
      evidenceLedger: input.coreArtifacts.evidenceLedger,
      claimGroups: input.coreArtifacts.claimGroups,
      sourceConflicts: input.coreArtifacts.sourceConflicts,
      schemas: input.coreArtifacts.schemas,
      findings: 'findings.json',
      decisions: 'decisions.json',
      releaseReadiness: 'release-readiness.json',
      runReview: 'run-review.md',
      extractionCoverage: input.extractionCoverage
        ? 'extraction-coverage.json'
        : undefined,
      openapiCandidateSpecification: input.openapiCandidate?.specification,
      openapiCandidateProvenance: input.openapiCandidate?.provenance,
      openapiCandidateUnresolved: input.openapiCandidate?.unresolved,
      plugins: input.plugins?.plugins.length ? 'plugins.json' : undefined,
      planningContracts: input.coreArtifacts.planningContracts,
      resolvedContracts: input.coreArtifacts.resolvedContracts,
    },
  };
}

export async function writeCompatibilityIndex(
  config: ValidatorConfig & { outputDir: string },
  entries: ReportEntry[],
  crawl: CrawlResult,
): Promise<ReportIndex> {
  const inventory = buildInventory(entries);
  const index = buildCompatibilityIndex(config, inventory, crawl);
  await writeJson(
    path.join(config.outputDir, 'index.json'),
    index,
    collectRedactionPolicy(config),
  );
  return index;
}

function sourceMaps(
  input: RunArtifactInput,
  inventory: InventoryArtifact,
): Array<{ reference: string; artifact: SourceMapArtifact }> {
  return inventory.operations.flatMap((operation) => {
    const planning = input.planningContracts.filter(
      (projection) => projection.operationId === operation.operationId,
    );
    const resolved = input.resolvedContracts.filter(
      (projection) => projection.operationId === operation.operationId,
    );
    if (!planning.length && !resolved.length) return [];
    return [
      {
        reference: `endpoints/${operation.slug}/source-map.json`,
        artifact: buildSourceMap(
          operation.operationId,
          planning,
          resolved,
          input.ledger,
          input.coreArtifacts,
        ),
      },
    ];
  });
}

export async function writeRunArtifacts(input: RunArtifactInput): Promise<{
  manifest: ReturnType<typeof manifest>;
  inventory: InventoryArtifact;
  index: ReportIndex;
  readiness: ReleaseReadinessArtifact;
}> {
  let inventory = buildInventory(
    input.entries,
    input.planningContracts,
    input.ledger,
    input.coreArtifacts,
    (input.config.sources ?? []).map((source) => source.id),
    input.operationExistencePolicies,
  );
  const maps = sourceMaps(input, inventory);
  const mapByOperation = new Map(
    maps.map((entry) => [entry.artifact.operationId, entry.reference]),
  );
  inventory = {
    ...inventory,
    operations: inventory.operations.map((operation) => ({
      ...operation,
      artifacts: {
        ...operation.artifacts,
        sourceMap: mapByOperation.get(operation.operationId),
      },
    })),
  };
  const readiness = buildReleaseReadiness(
    inventory,
    input.resolvedContracts,
    input.sourceConflicts,
    {
      configuration: input.config.readiness,
      baselines: input.extractionCoverage
        ? new Map(
            input.extractionCoverage.operations.map((operation) => [
              operation.operationId,
              operation.reproducibleBaseline,
            ]),
          )
        : undefined,
      notRun: input.extractionCoverage
        ? new Map(
            input.extractionCoverage.operations.flatMap((operation) =>
              operation.notRun
                ? [[operation.operationId, operation.notRun] as const]
                : [],
            ),
          )
        : undefined,
      operationSetConflicts: input.operationSetConflicts,
    },
  );
  inventory = applyReleaseReadiness(inventory, readiness);
  const index = buildCompatibilityIndex(
    input.config,
    inventory,
    input.crawl,
    input.run.completedAt,
  );
  const catalogs = buildRunCatalogs(input.entries);
  const runReview = buildRunReview({
    inventory,
    readiness,
    findings: catalogs.findings,
    decisions: catalogs.decisions,
    crawl: input.crawl,
    coverage: input.extractionCoverage,
    operationSetConflicts: input.operationSetConflicts,
  });
  const runManifest = manifest(input, inventory, readiness);
  assertValidArtifact(MANIFEST_SCHEMA_PATH, runManifest, 'manifest.json');
  assertValidArtifact(INVENTORY_SCHEMA_PATH, inventory, 'inventory.json');
  assertValidArtifact(
    FINDINGS_CATALOG_SCHEMA_PATH,
    catalogs.findings,
    'findings.json',
  );
  assertValidArtifact(
    DECISIONS_CATALOG_SCHEMA_PATH,
    catalogs.decisions,
    'decisions.json',
  );
  assertValidArtifact(
    RELEASE_READINESS_SCHEMA_PATH,
    readiness,
    'release-readiness.json',
  );
  for (const entry of maps)
    assertValidArtifact(
      SOURCE_MAP_SCHEMA_PATH,
      entry.artifact,
      entry.reference,
    );
  if (input.extractionCoverage)
    assertValidArtifact(
      EXTRACTION_COVERAGE_SCHEMA_PATH,
      input.extractionCoverage,
      'extraction-coverage.json',
    );
  const writePlugins = Boolean(input.plugins?.plugins.length);
  if (writePlugins)
    assertValidArtifact(PLUGINS_SCHEMA_PATH, input.plugins, 'plugins.json');
  const secrets = collectRedactionPolicy(input.config);
  await Promise.all([
    writeJson(
      path.join(input.config.outputDir, 'manifest.json'),
      runManifest,
      secrets,
    ),
    writeJson(
      path.join(input.config.outputDir, 'inventory.json'),
      inventory,
      secrets,
    ),
    writeJson(path.join(input.config.outputDir, 'index.json'), index, secrets),
    writeJson(
      path.join(input.config.outputDir, 'findings.json'),
      catalogs.findings,
      secrets,
    ),
    writeJson(
      path.join(input.config.outputDir, 'decisions.json'),
      catalogs.decisions,
      secrets,
    ),
    writeJson(
      path.join(input.config.outputDir, 'release-readiness.json'),
      readiness,
      secrets,
    ),
    writeText(
      path.join(input.config.outputDir, 'run-review.md'),
      runReview,
      secrets,
    ),
    ...maps.map((entry) =>
      writeJson(
        path.join(input.config.outputDir, ...entry.reference.split('/')),
        entry.artifact,
        secrets,
      ),
    ),
    ...(input.extractionCoverage
      ? [
          writeJson(
            path.join(input.config.outputDir, 'extraction-coverage.json'),
            input.extractionCoverage,
            secrets,
          ),
        ]
      : []),
    ...(writePlugins
      ? [
          writeJson(
            path.join(input.config.outputDir, 'plugins.json'),
            input.plugins,
            secrets,
          ),
        ]
      : []),
  ]);
  return { manifest: runManifest, inventory, index, readiness };
}
