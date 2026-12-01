import {
  buildClaimGroups,
  findSourceConflicts,
} from '../evidence/claim-groups.js';
import { canonicalJson, operationId } from '../evidence/identity.js';
import { EvidenceLedger } from '../evidence/ledger.js';
import type { ExtractionResult } from '../evidence/model.js';
import { validateEndpointContract } from '../contracts/validate.js';
import {
  executionSafety,
  hasUnresolvedPlaceholder,
} from '../execution-safety.js';
import {
  EVIDENCE_ITEM_SCHEMA_PATH,
  SOURCE_DESCRIPTOR_SCHEMA_PATH,
} from '../output/artifact-schemas.js';
import { validateArtifact } from '../core/artifact-validation.js';
import { classificationIssues } from '../plugins/classifiers.js';
import { PluginExtensionError } from '../extension/diagnostics.js';
import {
  createPluginProbeGenerator,
  probeDefinitionIssues,
  requestSignature,
} from '../plugins/probes.js';
import { createRequestMaterializer } from '../plugins/requests.js';
import {
  defaultRequestMaterializer,
  generateVerificationCases,
} from '../probes.js';
import { projectPlanningContract } from '../reconciliation/planning.js';
import { collectRedactionPolicy, redactHeaders, redactUrl } from '../redact.js';
import type { SourceInput } from '../sources/contracts.js';
import { isLikelyWriteMethod } from '../util.js';
import type {
  DocumentationContract,
  DocumentationPage,
  MaterializedRequest,
  ResolvedValidatorConfig,
  RequestInput,
} from '../types.js';
import type {
  AcceptanceClassifierDefinition,
  AcceptanceOutcome,
  ClassifierResponse,
  DocumentationAdapterDefinition,
  EvidenceProviderDefinition,
  ProbeProviderDefinition,
  RequestBuilderDefinition,
} from '../extension/model.js';
import {
  formatIssues,
  plainDataIssues,
  validateProviderResult,
} from '../extension/validate.js';

export interface ConformanceCheck {
  name: string;
  passed: boolean;
  /** True when the inputs given could not exercise the check; a skipped check does not fail the report. */
  skipped?: boolean;
  issues: string[];
}

export interface ConformanceReport {
  subject: string;
  passed: boolean;
  checks: ConformanceCheck[];
}

/** Throws with every failed check listed; for use inside any test framework. */
export function assertConformance(report: ConformanceReport): void {
  if (report.passed) return;
  const failed = report.checks.filter((check) => !check.passed);
  throw new Error(
    `${report.subject} failed conformance:\n${failed.map((check) => `- ${check.name}: ${check.issues.join('; ')}`).join('\n')}`,
  );
}

class Checks {
  private readonly entries = new Map<string, ConformanceCheck>();

  constructor(names: readonly string[]) {
    for (const name of names)
      this.entries.set(name, { name, passed: true, issues: [] });
  }

  fail(name: string, issue: string): void {
    const check = this.entries.get(name);
    if (!check) throw new Error(`Unknown conformance check ${name}`);
    check.passed = false;
    check.issues.push(issue);
  }

  skip(name: string, reason: string): void {
    const check = this.entries.get(name);
    if (check && check.passed)
      Object.assign(check, { skipped: true, issues: [reason] });
  }

  report(subject: string): ConformanceReport {
    const checks = [...this.entries.values()];
    return { subject, passed: checks.every((check) => check.passed), checks };
  }
}

async function attempt<T>(
  checks: Checks,
  check: string,
  label: string,
  run: () => Promise<T> | T,
): Promise<T | undefined> {
  try {
    return await run();
  } catch (error) {
    checks.fail(
      check,
      `${label}: threw ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

const CONFORMANCE_CAPTURED_AT = '2026-01-01T00:00:00.000Z';
const HTML_PROVIDER = { name: 'html-documentation', version: '1.0.0' };

function strictSchemaIssues(result: ExtractionResult): string[] {
  return [
    ...validateArtifact(SOURCE_DESCRIPTOR_SCHEMA_PATH, result.source).map(
      (issue) => `source ${issue}`,
    ),
    ...result.evidence.flatMap((item, index) =>
      validateArtifact(EVIDENCE_ITEM_SCHEMA_PATH, item).map(
        (issue) => `evidence.${index} ${issue}`,
      ),
    ),
  ];
}

function contractIssues(result: ExtractionResult): string[] {
  const groups = buildClaimGroups(result.evidence);
  const known = new Set(result.evidence.map((item) => item.id));
  return result.operationCandidates.flatMap((candidate) => {
    const projection = projectPlanningContract(
      candidate,
      groups,
      undefined,
      result.evidence,
    );
    return validateEndpointContract(projection.contract, known).map(
      (issue) => `${candidate.id} ${issue.path}: ${issue.message}`,
    );
  });
}

function completenessIssues(result: ExtractionResult): string[] {
  const issues: string[] = [];
  if (
    !result.operationCandidates.length &&
    result.completeness !== 'unavailable'
  )
    issues.push('a result without operations must be unavailable');
  if (
    result.operationCandidates.length &&
    result.completeness === 'unavailable'
  )
    issues.push('a result with operations cannot be unavailable');
  if (
    result.completeness === 'complete' &&
    result.diagnostics.some((diagnostic) => diagnostic.severity !== 'info')
  )
    issues.push('a complete result cannot carry warning or error diagnostics');
  return issues;
}

export interface DocumentationAdapterFixture {
  page: DocumentationPage;
  /** Operation IDs the page documents, such as `operation:get:/items`. */
  expectedOperations?: string[];
}

/**
 * Checks a documentation adapter: deterministic extraction, valid evidence and contracts,
 * multiple-operation support, provenance, completeness and diagnostics, and plain-data output.
 */
export async function checkDocumentationAdapterConformance(
  adapter: DocumentationAdapterDefinition,
  fixtures: readonly DocumentationAdapterFixture[],
): Promise<ConformanceReport> {
  const checks = new Checks([
    'claims-fixtures',
    'deterministic',
    'valid-output',
    'valid-contracts',
    'expected-operations',
    'multiple-operations',
    'provenance',
    'completeness',
    'configured-source',
    'no-object-leakage',
  ]);
  if (!fixtures.length)
    checks.fail('claims-fixtures', 'provide at least one fixture page');
  for (const fixture of fixtures) {
    const label = fixture.page.url;
    const context = {
      capturedAt: CONFORMANCE_CAPTURED_AT,
      provider: HTML_PROVIDER,
    };
    const claimed = await attempt(checks, 'claims-fixtures', label, () =>
      adapter.canHandle(structuredClone(fixture.page)),
    );
    if (!claimed)
      checks.fail(
        'claims-fixtures',
        `${label}: canHandle does not claim the fixture`,
      );
    const first = await attempt(checks, 'valid-output', label, () =>
      adapter.extract(structuredClone(fixture.page), structuredClone(context)),
    );
    const second = await attempt(checks, 'deterministic', label, () =>
      adapter.extract(structuredClone(fixture.page), structuredClone(context)),
    );
    if (!first) continue;
    const leakage = plainDataIssues(first);
    if (leakage.length) {
      checks.fail('no-object-leakage', `${label}: ${formatIssues(leakage)}`);
      continue;
    }
    if (second && canonicalJson(first) !== canonicalJson(second))
      checks.fail(
        'deterministic',
        `${label}: two extractions of the same page differ`,
      );
    // Schema checks read the result's evidence, so they run only once its boundary shape is valid.
    const issues = validateProviderResult(first, {
      provider: HTML_PROVIDER,
      adapter: adapter.name,
      kind: 'documentation/html',
    }).map((issue) => `${issue.path}: ${issue.message}`);
    if (!issues.length) issues.push(...strictSchemaIssues(first));
    for (const issue of issues)
      checks.fail('valid-output', `${label}: ${issue}`);
    if (issues.length) continue;
    for (const issue of contractIssues(first))
      checks.fail('valid-contracts', `${label}: ${issue}`);
    const operations = first.operationCandidates
      .map((candidate) => candidate.id)
      .sort();
    if (
      fixture.expectedOperations &&
      canonicalJson(operations) !==
        canonicalJson([...fixture.expectedOperations].sort())
    ) {
      checks.fail(
        'expected-operations',
        `${label}: extracted ${operations.join(', ') || 'nothing'}, expected ${fixture.expectedOperations.join(', ')}`,
      );
    }
    for (const item of first.evidence) {
      if (item.source.locator !== fixture.page.url)
        checks.fail(
          'provenance',
          `${label}: evidence ${item.id} does not point at the page`,
        );
    }
    for (const issue of completenessIssues(first))
      checks.fail('completeness', `${label}: ${issue}`);
    const configured = await attempt(checks, 'configured-source', label, () =>
      adapter.extract(structuredClone(fixture.page), {
        ...structuredClone(context),
        configuredSource: { id: 'conformance-source' },
      }),
    );
    if (
      configured &&
      !configured.source?.lineage?.some(
        (entry) =>
          entry.relation === 'member-of' &&
          entry.sourceId === 'conformance-source',
      )
    ) {
      checks.fail(
        'configured-source',
        `${label}: the source must keep member-of lineage to the configured source (use createSourceDescriptor)`,
      );
    }
  }
  if (
    !fixtures.some((fixture) => (fixture.expectedOperations?.length ?? 0) > 1)
  )
    checks.skip(
      'multiple-operations',
      'no fixture documents more than one operation',
    );
  else {
    for (const fixture of fixtures.filter(
      (candidate) => (candidate.expectedOperations?.length ?? 0) > 1,
    )) {
      const result = await Promise.resolve()
        .then(() =>
          adapter.extract(structuredClone(fixture.page), {
            capturedAt: CONFORMANCE_CAPTURED_AT,
            provider: HTML_PROVIDER,
          }),
        )
        .catch((): undefined => undefined);
      if ((result?.operationCandidates?.length ?? 0) < 2)
        checks.fail(
          'multiple-operations',
          `${fixture.page.url}: a multi-operation page produced fewer than two candidates`,
        );
    }
  }
  return checks.report(`documentation adapter ${adapter.name}`);
}

export interface EvidenceProviderConformanceOptions {
  /** Inputs the provider must claim; each must use one of its source kinds. */
  inputs: readonly SourceInput[];
  /** Results of other providers (HTML, OpenAPI, collections, runtime) the provider must coexist with. */
  coexisting?: readonly ExtractionResult[];
}

/**
 * Checks an evidence provider: deterministic output, stable and unique source identity, valid
 * subjects, modalities, provenance, and derivations, no implicit authority, and coexistence with
 * other provider kinds in one ledger without suppressing their claims.
 */
export async function checkEvidenceProviderConformance(
  provider:
    | EvidenceProviderDefinition
    | (Omit<EvidenceProviderDefinition, 'sourceKinds'> & {
        sourceKinds?: string[];
      }),
  options: EvidenceProviderConformanceOptions,
): Promise<ConformanceReport> {
  const checks = new Checks([
    'claims-inputs',
    'deterministic',
    'valid-output',
    'stable-source-identity',
    'unique-source-identity',
    'valid-subjects',
    'no-implicit-authority',
    'coexistence',
  ]);
  const identity = { name: provider.name, version: provider.version };
  const results: Array<{ input: SourceInput; result: ExtractionResult }> = [];
  if (!options.inputs.length)
    checks.fail('claims-inputs', 'provide at least one input');
  for (const [index, input] of options.inputs.entries()) {
    const label = `input ${index}`;
    if (provider.sourceKinds && !provider.sourceKinds.includes(input.kind))
      checks.fail(
        'claims-inputs',
        `${label}: kind ${input.kind} is not one of the provider's source kinds`,
      );
    if (
      !(await attempt(checks, 'claims-inputs', label, () =>
        provider.canHandle(structuredClone(input)),
      ))
    )
      checks.fail(
        'claims-inputs',
        `${label}: canHandle does not claim the input`,
      );
    const first = await attempt(checks, 'valid-output', label, () =>
      provider.extract(structuredClone(input), {
        capturedAt: CONFORMANCE_CAPTURED_AT,
      }),
    );
    const second = await attempt(checks, 'deterministic', label, () =>
      provider.extract(structuredClone(input), {
        capturedAt: CONFORMANCE_CAPTURED_AT,
      }),
    );
    if (!first) continue;
    const issues = [
      ...validateProviderResult(first, {
        provider: identity,
        kind: input.kind,
      }).map((issue) => `${issue.path}: ${issue.message}`),
    ];
    if (!issues.length) issues.push(...strictSchemaIssues(first));
    for (const issue of issues)
      checks.fail('valid-output', `${label}: ${issue}`);
    if (issues.length) continue;
    if (second && canonicalJson(first) !== canonicalJson(second))
      checks.fail(
        'deterministic',
        `${label}: two extractions of the same input differ`,
      );
    if (second && first.source.id !== second.source.id)
      checks.fail(
        'stable-source-identity',
        `${label}: the source ID changes between extractions`,
      );
    const later = await attempt(checks, 'stable-source-identity', label, () =>
      provider.extract(structuredClone(input), {
        capturedAt: '2026-06-01T00:00:00.000Z',
      }),
    );
    if (later && later.source.id !== first.source.id)
      checks.fail(
        'stable-source-identity',
        `${label}: the source ID depends on capture time`,
      );
    for (const item of first.evidence) {
      if (
        item.subject.operationId !== undefined &&
        !/^operation:[a-z]+:.+/.test(item.subject.operationId)
      )
        checks.fail(
          'valid-subjects',
          `${label}: subject ${item.subject.id} has a malformed operationId`,
        );
      if (
        item.subject.operationId &&
        !item.subject.id.startsWith(`${item.subject.operationId}#`)
      )
        checks.fail(
          'valid-subjects',
          `${label}: subject ${item.subject.id} does not start with its operation identity`,
        );
    }
    for (const candidate of first.operationCandidates) {
      const endpoint = candidate.contract.endpoint;
      if (
        endpoint &&
        candidate.id !== operationId(endpoint.method, endpoint.path)
      )
        checks.fail(
          'valid-subjects',
          `${label}: candidate ${candidate.id} does not match its endpoint`,
        );
    }
    for (const item of first.evidence) {
      for (const key of Object.keys(item.metadata ?? {})) {
        if (/(?:^|:)(?:authority|priority|precedence|rank)$/i.test(key))
          checks.fail(
            'no-implicit-authority',
            `${label}: evidence metadata ${key} implies source authority; use reconciliation policies instead`,
          );
      }
    }
    results.push({ input, result: first });
  }
  const documents = new Map<string, string>();
  for (const { input, result } of results) {
    const key = canonicalJson({
      kind: input.kind,
      document: input.document ?? null,
      configuredSource: input.configuredSource ?? null,
      other: { ...input, document: undefined, configuredSource: undefined },
    });
    const previous = documents.get(result.source.id);
    if (previous !== undefined && previous !== key)
      checks.fail(
        'unique-source-identity',
        `different inputs produced the same source ID ${result.source.id}`,
      );
    documents.set(result.source.id, key);
  }
  if (results.length) {
    try {
      const ledger = new EvidenceLedger();
      for (const result of options.coexisting ?? [])
        ledger.addProviderResult(result);
      for (const { result } of results) ledger.addProviderResult(result);
      const snapshot = ledger.snapshot();
      const groups = buildClaimGroups(snapshot.evidence);
      findSourceConflicts(groups);
      const ownSources = new Set(results.map(({ result }) => result.source.id));
      for (const result of options.coexisting ?? []) {
        for (const item of result.evidence) {
          if (!snapshot.evidence.some((entry) => entry.id === item.id))
            checks.fail(
              'coexistence',
              `coexisting evidence ${item.id} was lost`,
            );
        }
      }
      for (const group of groups) {
        const ids = new Set(group.evidenceIds ?? []);
        const own = snapshot.evidence.filter(
          (item) => ids.has(item.id) && ownSources.has(item.source.sourceId),
        );
        const others = (options.coexisting ?? [])
          .flatMap((result) => result.evidence)
          .filter((item) => item.subject.id === group.subject.id);
        if (own.length && others.some((item) => !ids.has(item.id)))
          checks.fail(
            'coexistence',
            `claim group ${group.subject.id} dropped coexisting evidence`,
          );
      }
      if (!(options.coexisting ?? []).length)
        checks.skip('coexistence', 'no coexisting provider results were given');
    } catch (error) {
      checks.fail(
        'coexistence',
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  return checks.report(`evidence provider ${provider.name}`);
}

function conformanceConfig(
  overrides: Partial<ResolvedValidatorConfig> = {},
): ResolvedValidatorConfig {
  return {
    docsRoot: 'https://docs.conformance.test/',
    apiBaseUrl: 'https://api.conformance.test/',
    outputDir: 'conformance',
    postmanCollection: null,
    pages: [],
    dryRun: false,
    allowWriteMethods: false,
    maxPages: 1,
    allow: [],
    deny: [],
    request: {
      timeoutMs: 1000,
      retries: 0,
      concurrency: 1,
      minIntervalMsPerHost: 0,
      maxResponseBytes: 1000,
      userAgent: 'conformance-agent',
    },
    probe: {
      maxGeneratedPerEndpoint: 12,
      testOptionalOmission: true,
      testRequiredOmission: true,
      testBooleans: true,
      testEnums: true,
      testInvalidEnums: true,
      testDocumentedBounds: true,
      maxProbesPerProvider: 4,
    },
    manualOverrides: {},
    sources: [],
    auth: { headers: {}, query: {} },
    ...overrides,
  } as ResolvedValidatorConfig;
}

const CANARY = 'conformance-canary-credential-7d1f';
const plugin = { name: 'conformance', version: '0.0.0', apiVersion: '1.0' };

export interface RequestBuilderCase {
  contract: DocumentationContract;
  example?: RequestInput;
}

/**
 * Checks a request builder through the core materializer: valid URL, method, headers, and body;
 * resolved placeholders; redaction of credentials it carries; and the write-method policy.
 */
export async function checkRequestBuilderConformance(
  builder: RequestBuilderDefinition,
  cases: readonly RequestBuilderCase[],
): Promise<ConformanceReport> {
  const checks = new Checks([
    'claims-cases',
    'valid-request',
    'deterministic',
    'placeholders-resolved',
    'redaction',
    'write-methods-blocked',
  ]);
  const config = conformanceConfig({
    auth: {
      headers: { authorization: `Bearer ${CANARY}` },
      query: { api_key: CANARY },
    },
  });
  const materialize = createRequestMaterializer(config, {
    requestBuilders: [{ definition: builder, plugin }],
  });
  if (!cases.length) checks.fail('claims-cases', 'provide at least one case');
  for (const [index, testCase] of cases.entries()) {
    const label = `case ${index} ${testCase.contract.endpoint?.method ?? '?'} ${testCase.contract.endpoint?.path ?? '?'}`;
    if (
      !(await attempt(checks, 'claims-cases', label, () =>
        builder.canBuild(structuredClone(testCase.contract)),
      ))
    )
      checks.fail('claims-cases', `${label}: canBuild does not claim the case`);
    let first: MaterializedRequest | null = null;
    let second: MaterializedRequest | null = null;
    try {
      first = materialize(testCase.contract, testCase.example ?? null);
      second = materialize(testCase.contract, testCase.example ?? null);
    } catch (error) {
      checks.fail(
        'valid-request',
        `${label}: ${error instanceof PluginExtensionError ? error.diagnostic.message : error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    if (!first || !second) {
      checks.fail('valid-request', `${label}: no request was built`);
      continue;
    }
    if (canonicalJson(first) !== canonicalJson(second))
      checks.fail('deterministic', `${label}: two builds differ`);
    if (hasUnresolvedPlaceholder(first))
      checks.fail(
        'placeholders-resolved',
        `${label}: the request still contains a placeholder`,
      );
    const secrets = collectRedactionPolicy(config);
    const persisted = JSON.stringify({
      url: redactUrl(first.url, secrets),
      headers: redactHeaders(first.headers, secrets),
    });
    if (persisted.includes(CANARY))
      checks.fail(
        'redaction',
        `${label}: a configured credential survives redaction`,
      );
    if (
      !first.url.includes('api_key=') ||
      !Object.keys(first.headers).some(
        (name) => name.toLowerCase() === 'authorization',
      )
    )
      checks.fail(
        'redaction',
        `${label}: configured credentials were not applied`,
      );
    if (
      isLikelyWriteMethod(first.method) &&
      executionSafety(first, config).code !== 'write-method-blocked'
    )
      checks.fail(
        'write-methods-blocked',
        `${label}: ${first.method} was not blocked`,
      );
  }
  return checks.report(`request builder ${builder.name}`);
}

export interface ClassifierSample {
  response: Partial<ClassifierResponse> & { status: number };
  expected?: AcceptanceOutcome;
}

const MALFORMED: ReadonlyArray<{
  label: string;
  response: ClassifierResponse;
}> = [
  {
    label: 'non-JSON body',
    response: {
      status: 200,
      headers: { 'content-type': 'text/html' },
      contentType: 'text/html',
      bodyText: '<html>error</html>',
    },
  },
  { label: 'empty body', response: { status: 200, headers: {}, bodyText: '' } },
  {
    label: 'JSON null',
    response: { status: 200, headers: {}, json: null, bodyText: 'null' },
  },
  {
    label: 'JSON array',
    response: { status: 200, headers: {}, json: [1, 2], bodyText: '[1,2]' },
  },
  {
    label: 'JSON string',
    response: { status: 200, headers: {}, json: 'ok', bodyText: '"ok"' },
  },
  {
    label: 'server error',
    response: { status: 503, headers: {}, bodyText: 'unavailable' },
  },
  {
    label: 'truncated body',
    response: {
      status: 200,
      headers: {},
      bodyText: '{"result":',
      bodyTruncated: true,
    },
  },
];

/**
 * Checks an acceptance classifier: expected outcomes over the samples, coverage of accepted,
 * rejected, and unknown, canonical vocabulary with compact evidence, determinism, and graceful
 * handling of malformed and non-JSON responses.
 */
export async function checkAcceptanceClassifierConformance(
  classifier: AcceptanceClassifierDefinition,
  samples: readonly ClassifierSample[],
  contract: DocumentationContract = {
    endpoint: { method: 'GET', path: '/conformance' },
  },
): Promise<ConformanceReport> {
  const checks = new Checks([
    'expected-outcomes',
    'outcome-coverage',
    'vocabulary-and-evidence',
    'deterministic',
    'malformed-responses',
  ]);
  const operation = {
    id: contract.endpoint
      ? operationId(contract.endpoint.method, contract.endpoint.path)
      : '',
    method: contract.endpoint?.method ?? '',
    path: contract.endpoint?.path ?? '',
  };
  const run = (response: ClassifierResponse) =>
    classifier.classify({
      operation,
      contract: structuredClone(contract),
      response: structuredClone(response),
    });
  const seen = new Set<string>();
  for (const [index, sample] of samples.entries()) {
    const response: ClassifierResponse = { headers: {}, ...sample.response };
    const label = `sample ${index}`;
    const first = await attempt(checks, 'expected-outcomes', label, () =>
      run(response),
    );
    if (!first) continue;
    const issues = classificationIssues(first);
    for (const issue of issues)
      checks.fail('vocabulary-and-evidence', `${label}: ${issue}`);
    if (issues.length) continue;
    seen.add(first.result);
    if (sample.expected && first.result !== sample.expected)
      checks.fail(
        'expected-outcomes',
        `${label}: classified ${first.result}, expected ${sample.expected}`,
      );
    const second = await attempt(checks, 'deterministic', label, () =>
      run(response),
    );
    if (second && canonicalJson(first) !== canonicalJson(second))
      checks.fail('deterministic', `${label}: two classifications differ`);
  }
  for (const outcome of ['accepted', 'rejected', 'unknown'])
    if (!seen.has(outcome))
      checks.fail('outcome-coverage', `no sample produced ${outcome}`);
  for (const { label, response } of MALFORMED) {
    const result = await attempt(checks, 'malformed-responses', label, () =>
      run(response),
    );
    if (result)
      for (const issue of classificationIssues(result))
        checks.fail('malformed-responses', `${label}: ${issue}`);
  }
  return checks.report(`acceptance classifier ${classifier.name}`);
}

export interface ProbeProviderCase {
  contract: DocumentationContract;
}

/**
 * Checks a probe provider: stable identifiers, bounded output, documented basis and safety,
 * deduplication against built-in probes, and fair selection under the global cap.
 */
export async function checkProbeProviderConformance(
  provider: ProbeProviderDefinition,
  cases: readonly ProbeProviderCase[],
  limits: { maxProbesPerProvider?: number } = {},
): Promise<ConformanceReport> {
  const checks = new Checks([
    'produces-probes',
    'stable-identifiers',
    'bounded',
    'valid-probes',
    'deduplicated',
    'fair-selection',
  ]);
  const maxProbesPerProvider = limits.maxProbesPerProvider ?? 4;
  const config = conformanceConfig();
  const materialize = defaultRequestMaterializer(config);
  let produced = 0;
  for (const [index, testCase] of cases.entries()) {
    const label = `case ${index} ${testCase.contract.endpoint?.method ?? '?'} ${testCase.contract.endpoint?.path ?? '?'}`;
    const baseline = materialize(
      testCase.contract,
      testCase.contract.sampleRequests?.[0] ?? null,
    );
    if (!baseline) {
      checks.fail(
        'produces-probes',
        `${label}: the contract has no reproducible baseline`,
      );
      continue;
    }
    const input = {
      operation: {
        id: operationId(
          testCase.contract.endpoint?.method ?? 'GET',
          testCase.contract.endpoint?.path ?? '/',
        ),
        method: testCase.contract.endpoint?.method ?? 'GET',
        path: testCase.contract.endpoint?.path ?? '/',
      },
      contract: structuredClone(testCase.contract),
      baseline: structuredClone(baseline),
    };
    const first = await attempt(checks, 'valid-probes', label, () =>
      provider.generate(structuredClone(input)),
    );
    const second = await attempt(checks, 'stable-identifiers', label, () =>
      provider.generate(structuredClone(input)),
    );
    if (!Array.isArray(first)) {
      if (first !== undefined)
        checks.fail('valid-probes', `${label}: generate must return an array`);
      continue;
    }
    produced += first.length;
    for (const issue of first.flatMap((probe) =>
      probeDefinitionIssues(probe, testCase.contract, baseline),
    ))
      checks.fail('valid-probes', `${label}: ${issue}`);
    if (
      Array.isArray(second) &&
      canonicalJson(first.map((probe) => [probe.id, probe.change])) !==
        canonicalJson(second.map((probe) => [probe.id, probe.change]))
    ) {
      checks.fail(
        'stable-identifiers',
        `${label}: two generations differ in identifiers or changes`,
      );
    }
    if (provider.maxProbes !== undefined && first.length > provider.maxProbes)
      checks.fail(
        'bounded',
        `${label}: returned ${first.length} probes, above its own maxProbes ${provider.maxProbes}`,
      );

    const generator = createPluginProbeGenerator(
      [{ definition: provider, plugin }],
      maxProbesPerProvider,
    );
    const plan = generateVerificationCases(testCase.contract, config, {
      materialize,
      pluginProbes: generator,
    });
    const pluginCases = plan.cases.filter(
      (planned) => planned.rule === `plugin:${provider.name}`,
    );
    if (pluginCases.length > maxProbesPerProvider)
      checks.fail(
        'bounded',
        `${label}: ${pluginCases.length} probes selected above the per-provider limit`,
      );
    const signatures = plan.cases.map((planned) =>
      requestSignature(planned.request),
    );
    if (new Set(signatures).size !== signatures.length)
      checks.fail(
        'deduplicated',
        `${label}: the plan sends the same request twice`,
      );

    const families = new Set(
      plan.cases
        .filter((planned) => planned.rule !== 'documented-example')
        .map((planned) => planned.rule),
    );
    if (pluginCases.length && families.size > 1) {
      const capped = generateVerificationCases(
        testCase.contract,
        {
          ...config,
          probe: { ...config.probe, maxGeneratedPerEndpoint: families.size },
        },
        { materialize, pluginProbes: generator },
      );
      if (
        !capped.cases.some(
          (planned) => planned.rule === `plugin:${provider.name}`,
        )
      )
        checks.fail(
          'fair-selection',
          `${label}: the provider received no share of a cap equal to the number of families`,
        );
      if (
        capped.cases.filter((planned) => planned.rule !== 'documented-example')
          .length > families.size
      )
        checks.fail('fair-selection', `${label}: the global cap was exceeded`);
    }
  }
  if (!produced) checks.fail('produces-probes', 'no case produced a probe');
  return checks.report(`probe provider ${provider.name}`);
}
