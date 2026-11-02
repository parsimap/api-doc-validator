#!/usr/bin/env node
import fs from 'node:fs/promises';
import { writeSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs, loadConfig, HELP } from './config.js';
import { ConfigurationError } from './configuration/model.js';
import { runInspection } from './inspect.js';
import {
  acquireDocumentation,
  combineCrawls,
  documentationSourceInput,
  registerConfiguredSources,
} from './acquisition.js';
import {
  createDefaultProviderRegistry,
  postmanCollectionSource,
} from './sources/default-registry.js';
import { configuredSourceReference } from './sources/configured.js';
import { loadPostmanCollection, matchPostman } from './postman.js';
import { generateVerificationCases } from './probes.js';
import { createHttpExecutor } from './http.js';
import {
  aggregateDocumentedResponseShape,
  aggregateObservedShape,
} from './observe.js';
import { compareEvidence } from './compare.js';
import { resolveCanonicalValues } from './contract-result.js';
import { canonicalPath, pathSegments } from './path-model.js';
import { writeEndpointReport } from './report.js';
import {
  collectSecrets,
  redactHeaders,
  redactString,
  redactUrl,
} from './redact.js';
import { ensureDir, nowIso, writeJson } from './util.js';
import {
  serverOriginMismatch,
  verificationCaseSafety,
} from './execution-safety.js';
import { isOpenApiSource, isPluginSource } from './configuration/sources.js';
import { PluginDiagnostics } from './plugins/diagnostics.js';
import { extractPluginSource } from './plugins/sources.js';
import { createRequestMaterializer } from './plugins/requests.js';
import {
  createAuthenticator,
  type Authenticator,
} from './plugins/authentication.js';
import {
  EMPTY_EXTENSION_REGISTRY,
  type ExtensionRegistry,
} from './plugins/registry.js';
import { createAcceptanceClassifier } from './plugins/classifiers.js';
import { createPluginProbeGenerator } from './plugins/probes.js';
import {
  buildPluginsArtifact,
  pluginFailureDecisions,
} from './output/plugins-artifact.js';
import { extractSpecification } from './openapi/acquire.js';
import { extractDocumentationPage } from './openapi/discovered-sources.js';
import { createTextFetcher } from './openapi/fetch.js';
import { buildProbePlanArtifact, writeProbePlan } from './output/probe-plan.js';
import { endpointArtifactSlug } from './output/paths.js';
import {
  buildResponseCatalog,
  writeResponseCatalog,
  type ResponseCatalogArtifact,
} from './output/response-catalog.js';
import {
  buildOpenApiCandidate,
  writeOpenApiCandidate,
} from './output/openapi-candidate.js';
import {
  buildExtractionCoverage,
  type CoverageOperation,
} from './output/extraction-coverage.js';
import { operationId } from './evidence/identity.js';
import { evaluateExecution } from './contract-result.js';
import { compareResponseJson, responseSnapshot } from './response-diff.js';
import { evaluateApplicableAssertions } from './assertions.js';
import { normalizeDocumentedContractValues } from './value-normalization.js';
import { EvidenceLedger } from './evidence/ledger.js';
import {
  applyManualOverrideEvidence,
  rescueOperationWithManualOverride,
} from './evidence/manual-overrides.js';
import {
  associateManualContracts,
  mergeDuplicateCandidates,
} from './evidence/manual-contracts.js';
import { sha256 } from './evidence/identity.js';
import {
  configuredCredentialLocations,
  type CredentialLocations,
} from './evidence/credentials.js';
import type { ExtractionResult } from './evidence/model.js';
import {
  normalizeDecisionEvidence,
  normalizeRuntimeEvidence,
  type OperationRunEvidence,
} from './evidence/run-evidence.js';
import {
  buildClaimGroups,
  findSourceConflicts,
} from './evidence/claim-groups.js';
import {
  configuredOverridePolicy,
  executionContract,
  projectPlanningContract,
} from './reconciliation/planning.js';
import { projectResolvedContract } from './reconciliation/resolved.js';
import { configuredPolicyResolver } from './reconciliation/configured.js';
import { writeCoreArtifacts } from './output/core-artifacts.js';
import { writeRunArtifacts } from './output/run-artifacts.js';
import { assertOutputPackageIntegrity } from './output/package-integrity.js';
import type {
  DocumentationContract,
  Execution,
  PostmanCollectionEvidence,
  ResolvedValidatorConfig,
  VerificationCase,
} from './types.js';

let fatalConfig: ResolvedValidatorConfig | undefined;
let fatalReported = false;

function fatalReasonText(reason: unknown): string {
  if (reason instanceof ConfigurationError) return reason.message;
  if (reason instanceof Error) return reason.stack || reason.message;
  return String(reason);
}

/** Writes one redacted fatal diagnostic. Process-level callers terminate immediately afterward. */
function reportFatal(reason: unknown): void {
  if (fatalReported) return;
  fatalReported = true;
  let text = 'Unexpected fatal error';
  try {
    const secrets = fatalConfig ? collectSecrets(fatalConfig) : [];
    text = redactString(fatalReasonText(reason), secrets);
  } catch {
    // The last-resort reporter must never recurse into another fatal error.
  }
  try {
    writeSync(2, `${text}\n`);
  } catch {
    // There is no safe output fallback when stderr itself cannot be written.
  }
  process.exitCode = 1;
}

function terminateOnFatalEvent(reason: unknown): never {
  reportFatal(reason);
  process.exit(1);
}

function matchingStatusPaths(
  contract: DocumentationContract,
  paths: string[] = [],
): string[] {
  const documentedPaths = new Set(
    (contract.documentedResponseFields ?? []).flatMap((field) =>
      field.path ? [canonicalPath(field.path)] : [],
    ),
  );
  return paths
    .map(canonicalPath)
    .filter(
      (path) =>
        documentedPaths.has(path) ||
        (contract.sampleResponses ?? []).some(
          (sample) => resolveCanonicalValues(sample.value, path).length > 0,
        ),
    );
}

function applyAcceptancePolicy(
  contract: DocumentationContract,
  config: ResolvedValidatorConfig,
): DocumentationContract {
  const configured = config.acceptance?.applicationStatus;
  if (!configured) return contract;

  const fieldNames = (configured.fieldNames ?? ['status']).map((x) =>
    String(x).toLowerCase(),
  );
  const documentedField = (contract.documentedResponseFields ?? []).find(
    (field) => {
      const segments = pathSegments(field.path ?? field.name);
      return (
        segments.length === 1 &&
        segments[0].kind === 'field' &&
        fieldNames.includes(String(field.name ?? '').toLowerCase())
      );
    },
  );
  const existing = contract.successCriteria?.applicationStatus;
  const fieldPaths = matchingStatusPaths(contract, configured.fieldPaths);

  // Global paths apply only to endpoints whose documentation contains those paths.
  if (!existing && !documentedField && !fieldPaths.length) return contract;

  const documentedSuccessValues =
    existing?.successValues ?? existing?.acceptedValues ?? [];
  const successValues = [
    ...new Set(
      (documentedSuccessValues.length
        ? documentedSuccessValues
        : (configured.successValues ?? [])
      ).map(String),
    ),
  ];
  const failureValues = [
    ...new Set(
      [
        ...(existing?.failureValues ?? []),
        ...(configured.failureValues ?? []),
      ].map(String),
    ),
  ];

  return {
    ...contract,
    successCriteria: {
      ...(contract.successCriteria ?? {}),
      applicationStatus: {
        ...(existing ?? {}),
        path: fieldPaths.length
          ? null
          : (existing?.path ?? documentedField?.path ?? null),
        fieldPaths: fieldPaths.length ? fieldPaths : existing?.fieldPaths,
        name:
          existing?.name ??
          documentedField?.name ??
          configured.fieldNames?.[0] ??
          'status',
        pathConfidence:
          existing?.pathConfidence ??
          documentedField?.pathConfidence ??
          'unresolved',
        successValues,
        failureValues,
        evidence: existing?.evidence ??
          documentedField?.evidence ?? {
            class: 'configured',
            source: 'acceptance.applicationStatus',
          },
      },
    },
  };
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function run(): Promise<void> {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(
    Array.from(
      { length: Math.max(1, Math.min(limit, items.length || 1)) },
      run,
    ),
  );
  return results;
}

function skippedExecution(
  testCase: VerificationCase,
  config: ResolvedValidatorConfig,
  reason: string,
): Execution {
  const secrets = collectSecrets(config);
  return {
    id: testCase.id,
    rule: testCase.rule,
    source: testCase.source,
    expectation: testCase.expectation,
    expectedAcceptance: testCase.expectedAcceptance,
    probe: testCase.probe,
    request: {
      method: testCase.request.method,
      url: redactUrl(testCase.request.url, secrets),
      headers: redactHeaders(testCase.request.headers, secrets),
      body: testCase.request.body ? '[REDACTED_OR_NOT_EXECUTED]' : undefined,
    },
    attempts: [] as Execution['attempts'],
    response: {
      skipped: true,
      reason,
      status: 0,
      ok: false,
      completedAt: nowIso(),
    },
  };
}

async function executeCases(
  cases: VerificationCase[],
  config: ResolvedValidatorConfig,
  executor: ReturnType<typeof createHttpExecutor>,
  operation: string,
  authenticator?: Authenticator,
): Promise<Execution[]> {
  return mapLimit(cases, config.request.concurrency, async (testCase) => {
    const safety = verificationCaseSafety(testCase, config);
    if (!safety.executable)
      return skippedExecution(testCase, config, safety.reason ?? 'blocked');
    // Plugin credentials are acquired only for requests that passed the shared safety decision.
    if (!authenticator) return executor.execute(testCase.request, testCase);
    const authenticated = await authenticator.authenticate(
      testCase.request,
      operation,
    );
    if (authenticated.ok === false)
      return skippedExecution(testCase, config, authenticated.reason);
    return executor.execute(authenticated.request, testCase);
  });
}

function enrichExecutionEvidence(
  contract: DocumentationContract,
  executions: Execution[],
): Execution[] {
  const baseline = executions.find(
    (e) =>
      e.rule === 'documented-example' &&
      e.validation?.acceptance?.result === 'accepted' &&
      e.response?.json !== undefined,
  );
  return executions.map((execution) => {
    const acceptedJson =
      execution.validation?.acceptance?.result === 'accepted' &&
      execution.response?.json !== undefined;
    const structuralComparison =
      baseline && execution.id !== baseline.id && acceptedJson
        ? {
            baseline: baseline.id,
            ...compareResponseJson(
              baseline.response.json,
              execution.response.json,
            ),
          }
        : {
            completed: false,
            reason:
              execution.id === baseline?.id
                ? 'baseline'
                : 'No accepted JSON baseline/probe pair was available.',
          };
    const snapshot = acceptedJson
      ? responseSnapshot(execution.response.json)
      : null;
    const responseObservations = snapshot
      ? { arrayLengths: snapshot.arrayLengths }
      : {};
    const semanticValidation = evaluateApplicableAssertions(
      contract.semanticAssertions ?? [],
      execution,
    );
    return {
      ...execution,
      responseObservations,
      structuralComparison,
      semanticValidation,
    };
  });
}

/** Where this run's authentication puts credentials, including a plugin provider's declared names. */
function runCredentialLocations(
  config: ResolvedValidatorConfig,
  extensions: ExtensionRegistry,
): CredentialLocations {
  const provider =
    config.auth.type === 'plugin'
      ? extensions.authenticationProviders.find(
          ({ definition }) => definition.name === config.auth.provider,
        )
      : undefined;
  return configuredCredentialLocations(
    config.auth,
    provider?.definition.credentialNames,
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(HELP);
    return;
  }

  if (args.command === 'inspect') {
    // Inspection is read-only: it reads documentation and local source files and never calls the API.
    const config = await loadConfig(args.configPath, { ...args, dryRun: true });
    fatalConfig = config;
    const { text } = await runInspection(config, {
      reportPath: args.reportPath,
      fixturesDir: args.fixturesDir,
    });
    process.stdout.write(text);
    return;
  }

  const config = await loadConfig(args.configPath, args);
  fatalConfig = config;
  config.runtimeSecrets = new Set();
  for (const credential of config.unresolvedCredentials ?? []) {
    console.warn(
      `[warn] ${credential}; no API request will be sent. Set the variable, or set it to an empty value to send no credential deliberately.`,
    );
  }
  const extensions = config.extensions ?? EMPTY_EXTENSION_REGISTRY;
  await ensureDir(config.outputDir);
  const run = { id: randomUUID(), startedAt: nowIso() };

  const acquisitions = await acquireDocumentation(
    config,
    (source, { visited, url }) => {
      if (visited === 1)
        console.log(
          `[discover] source=${source.id} mode=${source.pages?.length ? 'selected-pages' : 'site-crawl'} root=${source.location}`,
        );
      if (visited === 1 || visited % 20 === 0)
        console.log(`[crawl] source=${source.id} visited=${visited} ${url}`);
    },
  );
  const crawl = combineCrawls(acquisitions);
  const documentationRootByPage = new Map(
    acquisitions.flatMap(({ source, crawl: sourceCrawl }) =>
      sourceCrawl.pages.map((page) => [page.url, source.location] as const),
    ),
  );

  console.log(`[extract] parsing ${crawl.pages.length} fetched HTML pages`);
  const pluginDiagnostics = new PluginDiagnostics();
  const providerRegistry = createDefaultProviderRegistry(
    config.extensions,
    pluginDiagnostics,
  );
  const extractionCapturedAt = nowIso();
  const extractionInputs = acquisitions.flatMap(
    ({ source, crawl: sourceCrawl }) =>
      sourceCrawl.pages.map((page) => ({ source, page })),
  );
  const fetchText = createTextFetcher({
    timeoutMs: config.request.timeoutMs,
    userAgent: config.request.userAgent,
  });
  const pageExtractions = await Promise.all(
    extractionInputs.map(({ source, page }) =>
      extractDocumentationPage(
        source,
        page,
        documentationSourceInput(source, page, config.apiBaseUrl),
        providerRegistry,
        fetchText,
        extractionCapturedAt,
      ),
    ),
  );
  const extractionResults = pageExtractions.map(
    (extraction) => extraction.page,
  );
  const openApiResults: Array<{
    configuredSourceId: string;
    result: ExtractionResult;
  }> = pageExtractions.flatMap((extraction, index) =>
    extraction.specifications.map((result) => ({
      configuredSourceId: extractionInputs[index].source.id,
      result,
    })),
  );
  for (const { result } of openApiResults)
    console.log(
      `[openapi] discovered ${result.source.locator} with ${result.operationCandidates.length} operations`,
    );
  const evidenceLedger = new EvidenceLedger();
  for (const result of extractionResults)
    evidenceLedger.addProviderResult(result);
  const providerResults: Array<{
    configuredSourceId: string;
    result: ExtractionResult;
  }> = extractionResults.map((result, index) => ({
    configuredSourceId: extractionInputs[index].source.id,
    result,
  }));
  const manualContractResults: ExtractionResult[] = [];
  for (const source of config.sources.filter(
    (candidate) => candidate.kind === 'manual/contract',
  )) {
    const text = await fs.readFile(source.location, 'utf8');
    const result = await providerRegistry.extract(
      {
        kind: 'manual/contract',
        manualContract: {
          locator: source.configuredLocation,
          revision: sha256(text),
          document: JSON.parse(text),
        },
        configuredSource: configuredSourceReference(source),
      },
      extractionCapturedAt,
    );
    console.log(
      `[contract] source=${source.id} loaded ${result.operationCandidates.length} explicit operations`,
    );
    evidenceLedger.addProviderResult(result);
    manualContractResults.push(result);
    providerResults.push({ configuredSourceId: source.id, result });
  }
  for (const source of config.sources.filter(isOpenApiSource)) {
    const result = await extractSpecification(
      {
        location: source.location,
        locator: source.configuredLocation,
        settings: source.openapi,
        configuredSource: configuredSourceReference(source),
      },
      providerRegistry,
      fetchText,
      extractionCapturedAt,
    );
    console.log(
      `[openapi] source=${source.id} loaded ${result.operationCandidates.length} operations`,
    );
    openApiResults.push({ configuredSourceId: source.id, result });
  }
  for (const entry of openApiResults) {
    for (const candidate of entry.result.operationCandidates) {
      const mismatch = serverOriginMismatch(
        candidate.contract.servers,
        config.apiBaseUrl,
      );
      if (!mismatch) continue;
      entry.result.diagnostics.push({
        code: 'SERVER_ORIGIN_MISMATCH',
        severity: 'warning',
        message: `${mismatch.reason}; probe cases will be blocked.`,
        sourceId: entry.result.source.id,
        operationId: candidate.id,
        suggestion:
          'Validate this operation in a separate source or run whose apiBaseUrl uses the documented server origin.',
        details: {
          documentedOrigins: mismatch.documentedOrigins,
          apiBaseUrl: config.apiBaseUrl,
        },
      });
    }
    evidenceLedger.addProviderResult(entry.result);
    providerResults.push(entry);
  }
  // Plugin source kinds are read by the core and mapped by their plugin provider; a failing
  // provider leaves its source unavailable without stopping the run.
  const pluginSourceResults: Array<{
    configuredSourceId: string;
    result: ExtractionResult;
  }> = [];
  for (const source of config.sources.filter(isPluginSource)) {
    const { result, failure } = await extractPluginSource(
      source,
      providerRegistry,
      fetchText,
      extractionCapturedAt,
      pluginDiagnostics,
    );
    console.log(
      failure
        ? `[plugin] source=${source.id} provider=${source.provider} failed; continuing without it`
        : `[plugin] source=${source.id} provider=${source.provider} loaded ${result.operationCandidates.length} operations`,
    );
    evidenceLedger.addProviderResult(result);
    pluginSourceResults.push({ configuredSourceId: source.id, result });
    providerResults.push({ configuredSourceId: source.id, result });
  }
  const manualContracts = associateManualContracts(
    extractionResults.flatMap((result) => result.operationCandidates),
    extractionResults,
    manualContractResults,
  );
  // Specification operations are ordinary candidates; same-operation candidates merge below without precedence.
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
  const operationCandidates = merged.candidates;
  const postmanCollections: PostmanCollectionEvidence[] = [];
  const operationTargets = operationCandidates.flatMap((candidate) =>
    candidate.contract.endpoint ? [candidate.contract.endpoint] : [],
  );
  const credentialLocations = runCredentialLocations(config, extensions);
  for (const source of config.sources.filter(
    (candidate) => candidate.kind === 'collection/postman',
  )) {
    const collection = await loadPostmanCollection(
      source.location,
      credentialLocations,
    );
    // A credential saved in the collection is redacted from every artifact, like a configured one.
    for (const literal of collection.credentialLiterals ?? [])
      config.runtimeSecrets.add(literal);
    console.log(
      `[postman] source=${source.id} loaded ${collection.requests.length} requests from ${collection.name}`,
    );
    postmanCollections.push(collection);
    const result = await providerRegistry.extract(
      {
        ...postmanCollectionSource(collection, operationTargets),
        configuredSource: configuredSourceReference(source),
      },
      extractionCapturedAt,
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
  let ledgerSnapshot = evidenceLedger.snapshot();
  let claimGroups = buildClaimGroups(ledgerSnapshot.evidence);
  let sourceConflicts = findSourceConflicts(claimGroups);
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
  let coreArtifacts = await writeCoreArtifacts({
    config,
    ledger: ledgerSnapshot,
    claimGroups,
    sourceConflicts,
    planningContracts,
  });
  // One canonical candidate per operation; probes and comparisons use its reconciled planning values.
  const contracts = operationCandidates.map((candidate, index) =>
    applyAcceptancePolicy(
      executionContract(candidate.contract, planningContracts[index]),
      config,
    ),
  );
  const rescuedDocumentationUrls = new Set(
    rescuedOverrideApplications.map((application) => application.matchedKey),
  );

  await writeJson(
    path.join(config.outputDir, 'discovery.json'),
    {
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
        conflicts: sourceConflicts.length,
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
      endpointPages: contracts.map((c) => ({
        service: c.service,
        documentationUrl: c.documentationUrl,
        endpoint: c.endpoint,
      })),
      duplicateEndpointPages: merged.duplicates,
      mergedFactConflicts: merged.conflicts,
      nonEndpointPages: extractionResults.filter(
        (result) =>
          result.operationCandidates.length === 0 &&
          !rescuedDocumentationUrls.has(result.source.locator) &&
          !manualContracts.rescuedLocators.has(result.source.locator),
      ).length,
    },
    collectSecrets(config),
  );

  const executor = createHttpExecutor(config);
  const authenticationProvider =
    config.auth.type === 'plugin'
      ? extensions.authenticationProviders.find(
          ({ definition }) => definition.name === config.auth.provider,
        )
      : undefined;
  const authenticator = authenticationProvider
    ? createAuthenticator(
        authenticationProvider,
        config.runtimeSecrets,
        pluginDiagnostics,
        undefined,
        config.request.timeoutMs,
      )
    : undefined;
  const classify = createAcceptanceClassifier(
    config.acceptance,
    extensions,
    pluginDiagnostics,
  );
  const pluginProbes = extensions.probeProviders.length
    ? createPluginProbeGenerator(
        extensions.probeProviders,
        config.probe.maxProbesPerProvider,
        pluginDiagnostics,
      )
    : undefined;
  const entries = [];
  const operationRunEvidence: OperationRunEvidence[] = [];
  const coverageOperations: CoverageOperation[] = [];
  const responseCatalogs = new Map<string, ResponseCatalogArtifact>();

  for (let i = 0; i < contracts.length; i++) {
    const contract = contracts[i];
    console.log(
      `[endpoint ${i + 1}/${contracts.length}] ${contract.endpoint.method} ${contract.endpoint.path}`,
    );
    const postmanMatches = postmanCollections.flatMap((collection) =>
      matchPostman(contract.endpoint, collection),
    );
    const probeConfig = {
      ...config,
      docsRoot:
        documentationRootByPage.get(contract.documentationUrl ?? '') ??
        config.docsRoot,
    };
    const probePlan = generateVerificationCases(contract, probeConfig, {
      materialize: createRequestMaterializer(
        probeConfig,
        extensions,
        authenticator?.credentialNames,
        pluginDiagnostics,
      ),
      pluginProbes,
      credentialNames: authenticator?.credentialNames,
    });
    // The plan is validated and persisted before any request is sent, so proposed network activity
    // is reviewable even if the run is interrupted.
    const probePlanArtifact = buildProbePlanArtifact(
      operationId(contract.endpoint.method, contract.endpoint.path),
      probePlan,
      config,
    );
    const probePlanReference = await writeProbePlan(
      config,
      endpointArtifactSlug(contract),
      probePlanArtifact,
    );
    let executions = probePlan.cases.length
      ? await executeCases(
          probePlan.cases,
          config,
          executor,
          probePlanArtifact.operationId,
          authenticator,
        )
      : [];
    executions = executions.map((execution) => ({
      ...execution,
      validation: evaluateExecution(contract, execution, classify),
    }));
    executions = enrichExecutionEvidence(contract, executions);
    const observedShape = aggregateObservedShape(executions, contract);
    const documentedShape = aggregateDocumentedResponseShape(
      contract.sampleResponses,
      contract.documentedResponseFields,
      contract.sourceCompleteness,
    );
    const comparison = compareEvidence({
      contract,
      postmanMatches,
      postmanAvailable: postmanCollections.length > 0,
      executions,
      observedShape,
      documentedShape,
    });

    if (probePlan.blockedReason)
      comparison.unknowns.unshift(probePlan.blockedReason);
    // A recoverable plugin failure that touched this operation becomes a pending review decision.
    comparison.unknowns.push(
      ...pluginFailureDecisions(
        probePlanArtifact.operationId,
        contract.documentationUrl,
        pluginDiagnostics.list(),
      ),
    );

    const entry = await writeEndpointReport({
      config,
      contract,
      postmanMatches,
      postmanAvailable: postmanCollections.length > 0,
      executions,
      observedShape,
      documentedShape,
      findings: comparison.findings,
      unknowns: comparison.unknowns,
      probeSummary: {
        generatedTotal: probePlan.generatedTotal ?? 0,
        generatedSelected: probePlan.generatedSelected ?? 0,
        blockedReason: probePlan.blockedReason,
        plannedCases: probePlan.cases.map((c) => ({
          id: c.id,
          rule: c.rule,
          expectation: c.expectation,
        })),
      },
    });
    entry.probePlan = probePlanReference;
    const responseCatalog = buildResponseCatalog(
      probePlanArtifact.operationId,
      planningContracts[i].contract,
      executions,
    );
    responseCatalogs.set(responseCatalog.operationId, responseCatalog);
    entry.responseCatalog = await writeResponseCatalog(
      config,
      entry.slug,
      responseCatalog,
    );
    coverageOperations.push({
      operationId: probePlanArtifact.operationId,
      slug: entry.slug,
      contract,
      probePlan: probePlanArtifact,
      executions,
    });
    entries.push(entry);
    operationRunEvidence.push({
      contract,
      executions,
      observedShape,
      decisions: entry.report.decisions ?? [],
    });
  }

  const evidenceCapturedAt = nowIso();
  const evidenceContext = {
    runId: run.id,
    capturedAt: evidenceCapturedAt,
    environment: config.apiBaseUrl,
  };
  for (const result of [
    normalizeRuntimeEvidence(evidenceContext, operationRunEvidence),
    normalizeDecisionEvidence(evidenceContext, operationRunEvidence),
  ]) {
    if (result.evidence.length) evidenceLedger.addProviderResult(result);
  }
  ledgerSnapshot = evidenceLedger.snapshot();
  claimGroups = buildClaimGroups(ledgerSnapshot.evidence);
  sourceConflicts = findSourceConflicts(claimGroups);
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
  coreArtifacts = await writeCoreArtifacts({
    config,
    ledger: ledgerSnapshot,
    claimGroups,
    sourceConflicts,
    planningContracts,
    resolvedContracts,
  });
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
    console.log(
      `[plugin] ${pluginFailures.length} recoverable plugin failure(s); see plugins.json`,
    );
  const runArtifacts = await writeRunArtifacts({
    config,
    entries,
    crawl,
    ledger: ledgerSnapshot,
    sourceConflicts,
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
  });
  await assertOutputPackageIntegrity(config.outputDir);
  console.log(
    `[done] endpoints=${runArtifacts.index.endpoints.length} output=${config.outputDir}`,
  );
}

process.on('unhandledRejection', terminateOnFatalEvent);
process.on('uncaughtException', terminateOnFatalEvent);
main().catch(reportFatal);
