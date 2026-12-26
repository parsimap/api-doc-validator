import { evaluateApplicableAssertions } from '../assertions.js';
import { compareEvidence } from '../compare.js';
import { evaluateExecution } from '../contract-result.js';
import { verificationCaseSafety } from '../execution-safety.js';
import { operationId } from '../evidence/identity.js';
import type { OperationRunEvidence } from '../evidence/run-evidence.js';
import { createHttpExecutor, type ResponseEvaluator } from '../http.js';
import {
  aggregateDocumentedResponseShape,
  aggregateObservedShape,
} from '../observe.js';
import type { CoverageOperation } from '../output/extraction-coverage.js';
import { endpointArtifactSlug } from '../output/paths.js';
import { pluginFailureDecisions } from '../output/plugins-artifact.js';
import {
  buildProbePlanArtifact,
  writeProbePlan,
} from '../output/probe-plan.js';
import {
  buildResponseCatalog,
  writeResponseCatalog,
  type ResponseCatalogArtifact,
} from '../output/response-catalog.js';
import type { ReportEntry } from '../types.js';
import { createAcceptanceClassifier } from '../plugins/classifiers.js';
import {
  createAuthenticator,
  type Authenticator,
} from '../plugins/authentication.js';
import type { PluginDiagnostics } from '../extension/diagnostics.js';
import { createPluginProbeGenerator } from '../plugins/probes.js';
import { createRequestMaterializer } from '../plugins/requests.js';
import type { ExtensionRegistry } from '../plugins/registry.js';
import { matchPostman } from '../postman.js';
import { generateVerificationCases } from '../probes.js';
import { resolveOperationSecurity } from '../security-requirements.js';
import type { PlanningContractProjection } from '../reconciliation/planning.js';
import { collectRedactionPolicy, redactHeaders, redactUrl } from '../redact.js';
import { createResponseEvaluator } from './evaluate-response.js';
import { compareResponseJson, responseSnapshot } from '../response-diff.js';
import { nowIso } from '../util.js';
import { writeEndpointReport } from '../report.js';
import { parameterProvenance } from '../output/parameter-provenance.js';
import type { EvidenceLedgerSnapshot } from '../evidence/ledger.js';
import {
  operationExistenceFinding,
  type AppliedOperationExistencePolicy,
} from '../reconciliation/operation-existence.js';
import type {
  DocumentationContract,
  Execution,
  PostmanCollectionEvidence,
  ResolvedValidatorConfig,
  VerificationCase,
} from '../types.js';

export type RunLog = (message: string) => void;

export async function mapLimit<T, R>(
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

export function skippedExecution(
  testCase: VerificationCase,
  config: ResolvedValidatorConfig,
  reason: string,
): Execution {
  const secrets = collectRedactionPolicy(config);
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

export async function executeCases(
  cases: VerificationCase[],
  config: ResolvedValidatorConfig,
  executor: ReturnType<typeof createHttpExecutor>,
  operation: string,
  authenticator?: Authenticator | readonly Authenticator[],
  evaluate?: ResponseEvaluator,
): Promise<Execution[]> {
  const authenticators = authenticator
    ? Array.isArray(authenticator)
      ? authenticator
      : [authenticator]
    : [];
  return mapLimit(cases, config.request.concurrency, async (testCase) => {
    const safety = verificationCaseSafety(testCase, config);
    if (!safety.executable)
      return skippedExecution(testCase, config, safety.reason ?? 'blocked');
    let request = testCase.request;
    for (const provider of authenticators) {
      const authenticated = await provider.authenticate(request, operation);
      if (authenticated.ok === false)
        return skippedExecution(testCase, config, authenticated.reason);
      request = authenticated.request;
    }
    return executor.execute(request, testCase, evaluate);
  });
}

export function enrichExecutionEvidence(
  contract: DocumentationContract,
  executions: Execution[],
): Execution[] {
  const baseline = executions.find(
    (execution) =>
      execution.rule === 'documented-example' &&
      execution.validation?.acceptance?.result === 'accepted' &&
      execution.response?.json !== undefined,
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
    const maskedTypes = execution.responseObservations?.maskedTypes;
    const masked =
      maskedTypes && Object.keys(maskedTypes).length ? { maskedTypes } : {};
    const snapshot = acceptedJson
      ? responseSnapshot(execution.response.json)
      : null;
    return {
      ...execution,
      responseObservations: snapshot
        ? { ...masked, arrayLengths: snapshot.arrayLengths }
        : {},
      structuralComparison,
      semanticValidation:
        execution.semanticValidation ??
        evaluateApplicableAssertions(
          contract.semanticAssertions ?? [],
          execution,
        ),
    };
  });
}

export interface ExecuteOperationsInput {
  config: ResolvedValidatorConfig;
  extensions: ExtensionRegistry;
  pluginDiagnostics: PluginDiagnostics;
  contracts: DocumentationContract[];
  planningContracts: PlanningContractProjection[];
  operationExistencePolicies?: AppliedOperationExistencePolicy[];
  /** Evidence and sources, to attribute parameter values in `review.md`. */
  ledgerSnapshot?: Pick<EvidenceLedgerSnapshot, 'sources' | 'evidence'>;
  postmanCollections: PostmanCollectionEvidence[];
  documentationRootByPage: Map<string, string>;
  log: RunLog;
}

export interface ExecuteOperationsResult {
  entries: ReportEntry[];
  operationRunEvidence: OperationRunEvidence[];
  coverageOperations: CoverageOperation[];
  responseCatalogs: Map<string, ResponseCatalogArtifact>;
  unreachableOrigins: string[];
}

// eslint-disable-next-line complexity,max-lines-per-function -- one operation-level orchestration stage
export async function executeOperations(
  input: ExecuteOperationsInput,
): Promise<ExecuteOperationsResult> {
  const {
    config,
    extensions,
    pluginDiagnostics,
    contracts,
    planningContracts,
    operationExistencePolicies = [],
    ledgerSnapshot,
    postmanCollections,
    documentationRootByPage,
    log,
  } = input;
  config.runtimeSecrets ??= new Set();
  const executor = createHttpExecutor(config);
  const authenticators = new Map(
    extensions.authenticationProviders.map((provider) => [
      provider.definition.name,
      createAuthenticator(
        provider,
        config.runtimeSecrets!,
        pluginDiagnostics,
        undefined,
        config.request.timeoutMs,
      ),
    ]),
  );
  const authenticationProviders = {
    names: new Set(authenticators.keys()),
    credentialNames: new Map(
      [...authenticators].map(([name, authenticator]) => [
        name,
        authenticator.credentialNames,
      ]),
    ),
  };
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
  const entries: ReportEntry[] = [];
  const operationRunEvidence: OperationRunEvidence[] = [];
  const coverageOperations: CoverageOperation[] = [];
  const responseCatalogs = new Map<string, ResponseCatalogArtifact>();
  const existenceByOperation = new Map(
    operationExistencePolicies.map((decision) => [
      decision.operationId,
      decision,
    ]),
  );

  for (let index = 0; index < contracts.length; index++) {
    const contract = contracts[index];
    log(
      `[endpoint ${index + 1}/${contracts.length}] ${contract.endpoint?.method} ${contract.endpoint?.path}`,
    );
    if (!contract.endpoint) continue;
    const postmanMatches = postmanCollections.flatMap((collection) =>
      matchPostman(contract.endpoint!, collection),
    );
    const security = resolveOperationSecurity(
      contract,
      config,
      authenticationProviders,
    );
    const operationAuthenticators = security.pluginProviders.flatMap((name) => {
      const provider = authenticators.get(name);
      return provider ? [provider] : [];
    });
    const credentialNames = {
      headers: [
        ...new Set(
          operationAuthenticators.flatMap(
            (provider) => provider.credentialNames.headers,
          ),
        ),
      ],
      query: [
        ...new Set(
          operationAuthenticators.flatMap(
            (provider) => provider.credentialNames.query,
          ),
        ),
      ],
    };
    const probeConfig = {
      ...config,
      auth: security.authentication,
      docsRoot:
        documentationRootByPage.get(contract.documentationUrl ?? '') ??
        config.docsRoot,
    };
    const probePlan = generateVerificationCases(contract, probeConfig, {
      materialize: createRequestMaterializer(
        probeConfig,
        extensions,
        credentialNames,
        pluginDiagnostics,
      ),
      pluginProbes,
      credentialNames,
      authenticationProviders,
      security,
    });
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
          operationAuthenticators,
          createResponseEvaluator(contract, config, classify),
        )
      : [];
    executions = executions.map((execution) => ({
      ...execution,
      // A case that was not sent has no response to judge before redaction.
      validation:
        execution.validation ??
        evaluateExecution(contract, execution, classify),
    }));
    executions = enrichExecutionEvidence(contract, executions);
    const observedShape = aggregateObservedShape(executions, contract);
    const documentedShape = aggregateDocumentedResponseShape(
      contract.sampleResponses ?? [],
      contract.documentedResponseFields ?? [],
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
    const existence = existenceByOperation.get(
      operationId(contract.endpoint.method, contract.endpoint.path),
    );
    const existenceFinding = operationExistenceFinding(existence);
    if (existenceFinding) comparison.findings.push(existenceFinding);
    if (probePlan.blockedReason)
      comparison.unknowns.unshift(probePlan.blockedReason);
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
      parameterProvenance: ledgerSnapshot
        ? parameterProvenance(planningContracts[index].contract, ledgerSnapshot)
        : undefined,
      probeSummary: {
        generatedTotal: probePlan.generatedTotal ?? 0,
        generatedSelected: probePlan.generatedSelected ?? 0,
        blockedReason: probePlan.blockedReason,
        plannedCases: probePlan.cases.map((testCase) => ({
          id: testCase.id,
          rule: testCase.rule,
          expectation: testCase.expectation,
        })),
      },
    });
    entry.probePlan = probePlanReference;
    if (contract.planningBlock)
      entry.planningBlock = structuredClone(contract.planningBlock);
    const responseCatalog = buildResponseCatalog(
      probePlanArtifact.operationId,
      planningContracts[index].contract,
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
  const unreachableOrigins = executor.unreachableOrigins();
  if (unreachableOrigins.length)
    log(
      `[runtime] ${unreachableOrigins.length} API origin(s) marked unreachable after repeated transport failures; remaining cases were not run`,
    );
  return {
    entries,
    operationRunEvidence,
    coverageOperations,
    responseCatalogs,
    unreachableOrigins,
  };
}
