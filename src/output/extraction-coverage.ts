import type { ExtractionResult } from '../evidence/model.js';
import type { DocumentationContract, Execution } from '../types.js';
import { EXTRACTION_COVERAGE_SCHEMA_VERSION } from './artifact-schemas.js';
import type { ProbePlanArtifact } from './probe-plan.js';

export { EXTRACTION_COVERAGE_SCHEMA_VERSION } from './artifact-schemas.js';

type Status = 'complete' | 'partial' | 'unavailable';

export interface CoverageNeed {
  code: string;
  action: string;
}

export interface OperationCoverage {
  operationId: string;
  slug: string;
  documentationUrl?: string;
  sourceIds: string[];
  parameters: { status: Status; count: number };
  responses: {
    status: Status;
    fields: number;
    explicitPaths: number;
    structuralPaths: number;
    unresolvedPaths: number;
    binary: boolean;
  };
  requestExamples: number;
  responseExamples: number;
  reproducibleBaseline: boolean;
  notRun?: { reason: 'security-unsatisfied'; schemes: string[] };
  testedClaims: { planned: number; executed: number; blocked: number };
  unsupportedStructures: string[];
  needs: CoverageNeed[];
}

export interface ExtractionCoverageArtifact {
  schemaVersion: typeof EXTRACTION_COVERAGE_SCHEMA_VERSION;
  totals: {
    sources: number;
    inputs: number;
    inputsWithOperations: number;
    inputsNeedingAttention: number;
    operations: number;
    parameters: Record<Status, number>;
    responses: Record<Status, number>;
    operationsWithRequestExamples: number;
    responseFields: {
      explicit: number;
      structural: number;
      unresolved: number;
    };
    reproducibleBaselines: number;
    operationsExecuted: number;
    operationsNeedingAttention: number;
  };
  sources: Array<{
    sourceId: string;
    kind: string;
    provider: string;
    profiles: string[];
    inputs: number;
    inputsWithOperations: number;
    operations: number;
    completeness: Record<Status, number>;
    diagnostics: Record<string, number>;
  }>;
  operations: OperationCoverage[];
  inputsNeedingAttention: Array<{
    sourceId: string;
    locator: string;
    completeness: Status;
    diagnostics: string[];
    suggestions: string[];
  }>;
}

export interface CoverageSource {
  id: string;
  kind: string;
  provider: string;
  profiles?: string[];
}

export interface CoverageOperation {
  operationId: string;
  slug: string;
  contract: DocumentationContract;
  probePlan?: ProbePlanArtifact;
  executions: Execution[];
}

export interface ExtractionCoverageInput {
  sources: readonly CoverageSource[];
  /** Provider results with the configured source each came from. */
  results: ReadonlyArray<{
    configuredSourceId: string;
    result: ExtractionResult;
  }>;
  operations: readonly CoverageOperation[];
}

function status(value: unknown): Status {
  return value === 'complete' || value === 'partial' ? value : 'unavailable';
}

function sectionStatus(
  contract: DocumentationContract,
  key: 'parameters' | 'responses',
): Status {
  const section = contract.sourceCompleteness?.[key];
  return status(
    section && typeof section === 'object' && 'status' in section
      ? section.status
      : undefined,
  );
}

function counts(values: readonly Status[]): Record<Status, number> {
  return {
    complete: values.filter((value) => value === 'complete').length,
    partial: values.filter((value) => value === 'partial').length,
    unavailable: values.filter((value) => value === 'unavailable').length,
  };
}

const STRUCTURAL = new Set([
  'structural-root',
  'structural-parent',
  'synthetic-array-item',
]);

function operationNeeds(
  coverage: Omit<OperationCoverage, 'needs'>,
): CoverageNeed[] {
  const needs: CoverageNeed[] = [];
  if (coverage.parameters.status === 'unavailable') {
    needs.push({
      code: 'PARAMETERS_UNAVAILABLE',
      action:
        'Configure parameter table-column or heading aliases, or supply an explicit contract file.',
    });
  }
  if (coverage.responses.status === 'unavailable') {
    needs.push({
      code: 'RESPONSE_SCHEMA_UNAVAILABLE',
      action:
        'Configure response heading or table-column aliases, supply an explicit contract file, or use a provider for this format.',
    });
  } else if (coverage.responses.unresolvedPaths > 0) {
    needs.push({
      code: 'RESPONSE_PATHS_UNRESOLVED',
      action:
        'Document explicit field paths or nested list structure, or declare paths in an explicit contract file.',
    });
  }
  if (coverage.notRun?.reason === 'security-unsatisfied') {
    needs.push({
      code: 'SECURITY_UNSATISFIED',
      action: `Configure credentials for a satisfiable declared security alternative (${coverage.notRun.schemes.join(', ')}), or opt in to unauthenticated negative probes.`,
    });
  } else if (!coverage.reproducibleBaseline) {
    needs.push({
      code: 'NO_REPRODUCIBLE_BASELINE',
      action:
        'Document an executable request example or example values for required parameters.',
    });
  }
  if (coverage.unsupportedStructures.length) {
    needs.push({
      code: 'EXTRACTION_WARNINGS',
      action:
        'Review the listed extraction diagnostics; adjust the profile or selectors, or register an adapter.',
    });
  }
  return needs;
}

function setFor(map: Map<string, Set<string>>, key: string): Set<string> {
  let set = map.get(key);
  if (!set) map.set(key, (set = new Set()));
  return set;
}

/**
 * Reports concrete extraction-coverage dimensions per source, input, and operation. It never
 * reduces quality to a single score; every count can be traced to contracts and diagnostics.
 */
export function buildExtractionCoverage(
  input: ExtractionCoverageInput,
): ExtractionCoverageArtifact {
  const operationSources = new Map<string, Set<string>>();
  const operationDiagnostics = new Map<string, Set<string>>();
  for (const { configuredSourceId, result } of input.results) {
    const pageWarnings = result.diagnostics
      .filter(
        (diagnostic) =>
          diagnostic.severity !== 'info' && !diagnostic.operationId,
      )
      .map((diagnostic) => diagnostic.code);
    for (const candidate of result.operationCandidates) {
      setFor(operationSources, candidate.id).add(configuredSourceId);
      const diagnostics = setFor(operationDiagnostics, candidate.id);
      pageWarnings.forEach((code) => diagnostics.add(code));
    }
    for (const diagnostic of result.diagnostics) {
      if (diagnostic.operationId && diagnostic.severity !== 'info') {
        setFor(operationDiagnostics, diagnostic.operationId).add(
          diagnostic.code,
        );
      }
    }
  }

  const operations: OperationCoverage[] = input.operations.map((operation) => {
    const fields = operation.contract.documentedResponseFields ?? [];
    const plan = operation.probePlan;
    const executed = operation.executions.filter(
      (execution) => !execution.response?.skipped,
    ).length;
    const base = {
      operationId: operation.operationId,
      slug: operation.slug,
      documentationUrl: operation.contract.documentationUrl,
      sourceIds: [
        ...(operationSources.get(operation.operationId) ?? []),
      ].sort(),
      parameters: {
        status: sectionStatus(operation.contract, 'parameters'),
        count: operation.contract.parameters?.length ?? 0,
      },
      responses: {
        status: sectionStatus(operation.contract, 'responses'),
        fields: fields.length,
        explicitPaths: fields.filter(
          (field) => field.pathConfidence === 'explicit',
        ).length,
        structuralPaths: fields.filter((field) =>
          STRUCTURAL.has(String(field.pathConfidence)),
        ).length,
        unresolvedPaths: fields.filter(
          (field) =>
            !field.synthetic &&
            (!field.path || field.pathConfidence === 'unresolved'),
        ).length,
        binary: Boolean(operation.contract.documentedResponse),
      },
      requestExamples: operation.contract.sampleRequests?.length ?? 0,
      responseExamples: operation.contract.sampleResponses?.length ?? 0,
      reproducibleBaseline: Boolean(plan?.baseline),
      notRun: plan?.notRun
        ? { reason: plan.notRun.reason, schemes: [...plan.notRun.schemes] }
        : undefined,
      testedClaims: {
        planned: plan?.counts.planned ?? operation.executions.length,
        executed,
        blocked: plan?.counts.blocked ?? operation.executions.length - executed,
      },
      unsupportedStructures: [
        ...(operationDiagnostics.get(operation.operationId) ?? []),
      ].sort(),
    };
    return { ...base, needs: operationNeeds(base) };
  });

  const inputsNeedingAttention = input.results.flatMap(
    ({ configuredSourceId, result }) => {
      const warnings = result.diagnostics.filter(
        (diagnostic) => diagnostic.severity !== 'info',
      );
      if (!warnings.length) return [];
      return [
        {
          sourceId: configuredSourceId,
          locator: result.source.locator,
          completeness: result.completeness,
          diagnostics: [
            ...new Set(warnings.map((diagnostic) => diagnostic.code)),
          ].sort(),
          suggestions: [
            ...new Set(
              warnings.flatMap((diagnostic) =>
                diagnostic.suggestion ? [diagnostic.suggestion] : [],
              ),
            ),
          ],
        },
      ];
    },
  );

  const sources = input.sources.map((source) => {
    const results = input.results
      .filter((entry) => entry.configuredSourceId === source.id)
      .map((entry) => entry.result);
    const diagnostics: Record<string, number> = {};
    for (const diagnostic of results.flatMap((result) => result.diagnostics)) {
      if (diagnostic.severity !== 'info')
        diagnostics[diagnostic.code] = (diagnostics[diagnostic.code] ?? 0) + 1;
    }
    return {
      sourceId: source.id,
      kind: source.kind,
      provider: source.provider,
      profiles: source.profiles ?? [],
      inputs: results.length,
      inputsWithOperations: results.filter(
        (result) => result.operationCandidates.length > 0,
      ).length,
      operations: results.reduce(
        (total, result) => total + result.operationCandidates.length,
        0,
      ),
      completeness: counts(results.map((result) => result.completeness)),
      diagnostics,
    };
  });

  return {
    schemaVersion: EXTRACTION_COVERAGE_SCHEMA_VERSION,
    totals: {
      sources: sources.length,
      inputs: input.results.length,
      inputsWithOperations: input.results.filter(
        ({ result }) => result.operationCandidates.length > 0,
      ).length,
      inputsNeedingAttention: inputsNeedingAttention.length,
      operations: operations.length,
      parameters: counts(
        operations.map((operation) => operation.parameters.status),
      ),
      responses: counts(
        operations.map((operation) => operation.responses.status),
      ),
      operationsWithRequestExamples: operations.filter(
        (operation) => operation.requestExamples > 0,
      ).length,
      responseFields: {
        explicit: operations.reduce(
          (total, operation) => total + operation.responses.explicitPaths,
          0,
        ),
        structural: operations.reduce(
          (total, operation) => total + operation.responses.structuralPaths,
          0,
        ),
        unresolved: operations.reduce(
          (total, operation) => total + operation.responses.unresolvedPaths,
          0,
        ),
      },
      reproducibleBaselines: operations.filter(
        (operation) => operation.reproducibleBaseline,
      ).length,
      operationsExecuted: operations.filter(
        (operation) => operation.testedClaims.executed > 0,
      ).length,
      operationsNeedingAttention: operations.filter(
        (operation) => operation.needs.length > 0,
      ).length,
    },
    sources,
    operations,
    inputsNeedingAttention,
  };
}
