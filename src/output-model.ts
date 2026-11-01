import { isHttpSuccess, sha256, slugify, unique } from './util.js';
import { normalizeDocumentedValue } from './value-normalization.js';
import { responseSnapshot } from './response-diff.js';
import { executionEvidenceArtifact } from './output/evidence-index.js';
import {
  ENDPOINT_REPORT_SCHEMA_VERSION,
  EXECUTION_EVIDENCE_SCHEMA_VERSION,
} from './output/artifact-schemas.js';
import type {
  ApplicationStatusPolicy,
  BuildOutputModelsInput,
  Decision,
  DocumentationContract,
  EvidenceComparison,
  Execution,
  ExecutionResponse,
  Finding,
  JsonValue,
  OptionalJsonValue,
  OutputModels,
  ParameterContract,
  PostmanRequestEvidence,
  ResponseField,
  ResponseShape,
  SemanticAssertion,
  SemanticValidation,
  ShapeField,
  StructuralComparison,
} from './types.js';

interface CompactParameter {
  name: string;
  in?: string;
  required?: boolean;
  type?: string;
  description?: string;
  example?: JsonValue;
  default?: JsonValue;
  enum?: JsonValue[];
  minimum?: JsonValue;
  maximum?: JsonValue;
}
interface ConditionalField {
  path: string;
  condition?: SemanticAssertion['when'];
  conditionRef?: string;
  priority?: number;
}
interface VariantFieldAccumulator {
  path: string;
  types: Set<string>;
  observedIn: number;
}
interface SourceConflict {
  id?: string;
  parameter?: string;
  documentation?: unknown;
  postman?: unknown;
  postmanOnly?: unknown;
  onlyInPostman?: unknown;
  onlyInDocumentation?: unknown;
  summary?: string;
  evidence?: string[];
}

const AUTH_PARAMETER =
  /^(?:key|api[-_]?key|access[-_]?token|token|authorization)$/i;

function compactObject<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => {
      if (item === undefined) return false;
      if (Array.isArray(item) && item.length === 0) return false;
      if (
        item &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        Object.keys(item).length === 0
      )
        return false;
      return true;
    }),
  ) as Partial<T>;
}

function isDescendantPath(path: string, ancestor: string): boolean {
  return (
    path !== ancestor &&
    (path.startsWith(`${ancestor}.`) || path.startsWith(`${ancestor}[]`))
  );
}

export function collapseDescendantPaths(paths: string[] = []): string[] {
  const roots: string[] = [];
  for (const candidate of unique(paths).sort(
    (a, b) => a.length - b.length || a.localeCompare(b),
  )) {
    if (!roots.some((root) => isDescendantPath(candidate, root)))
      roots.push(candidate);
  }
  return roots;
}

function summarizeScalar(value: OptionalJsonValue): JsonValue {
  if (typeof value !== 'string' || value.length <= 120) return value;
  return {
    type: 'string',
    length: value.length,
    sha256: sha256(value),
    prefix: value.slice(0, 40),
  };
}

function summarizeValues(
  values: OptionalJsonValue[] = [],
): JsonValue[] | Partial<{ count: number; samples: JsonValue[] }> {
  const scalars = values.filter(
    (value) => value === null || typeof value !== 'object',
  );
  const hasLongString = scalars.some(
    (value) => typeof value === 'string' && value.length > 120,
  );
  if (scalars.length <= 5 && scalars.length === values.length && !hasLongString)
    return scalars;
  return compactObject({
    count: values.length,
    samples: scalars.slice(0, 2).map(summarizeScalar),
  });
}

export function compactStructuralComparison(comparison: StructuralComparison) {
  if (!comparison?.completed) return undefined;
  return compactObject({
    baseline: comparison.baseline,
    sameStructure: comparison.sameStructure,
    addedSubtrees: collapseDescendantPaths(comparison.addedPaths),
    removedSubtrees: collapseDescendantPaths(comparison.removedPaths),
    typeChanges: comparison.typeChanges,
    arrayLengthChanges: comparison.arrayLengthChanges,
    changedValues: (comparison.changedValuePaths ?? []).map((change) =>
      compactObject({
        path: change.path,
        baseline: summarizeValues(change.baseline),
        probe: summarizeValues(change.probe),
      }),
    ),
  });
}

function compactSemanticValidation(semanticValidation?: SemanticValidation) {
  const assertions = (semanticValidation?.assertions ?? []).map((assertion) =>
    compactObject({
      id: assertion.id,
      operation: assertion.operation ?? assertion.assertion?.operation,
      path: assertion.path ?? assertion.assertion?.path,
      result: assertion.result,
      expected: assertion.expected,
    }),
  );
  if (!assertions.length) return undefined;
  return { result: semanticValidation.result, assertions };
}

export function compactExecution(execution: import('./types.js').Execution) {
  const validation = execution.validation ?? {};
  const acceptance = validation.acceptance ?? {};
  const result = compactObject({
    execution: validation.execution?.result,
    httpStatus: validation.execution?.httpStatus ?? execution.response?.status,
    acceptance: acceptance.result,
    classification: acceptance.classification,
    applicationStatus: acceptance.evidence?.observed,
    expectedAcceptance: execution.expectedAcceptance,
    expectation: validation.expectation?.result,
    basicContract: validation.basicContract?.result,
    overall: validation.result,
    reason:
      validation.result && validation.result !== 'pass'
        ? validation.reason
        : undefined,
  });
  return compactObject({
    id: execution.id,
    rule: execution.rule,
    probe: execution.probe,
    result,
    semanticValidation: compactSemanticValidation(execution.semanticValidation),
    structuralChanges: compactStructuralComparison(
      execution.structuralComparison,
    ),
    arrayLengths: Object.keys(
      execution.responseObservations?.arrayLengths ?? {},
    ).length
      ? execution.responseObservations.arrayLengths
      : undefined,
    evidenceRef: executionEvidenceArtifact(String(execution.id ?? 'execution')),
  });
}

function compactParameter(parameter: ParameterContract): CompactParameter {
  return compactObject({
    name: parameter.name,
    in: parameter.location,
    required: parameter.required,
    type: parameter.type,
    description: parameter.description,
    example: parameter.example,
    default: parameter.default,
    enum: parameter.allowedValues,
    minimum: parameter.min,
    maximum: parameter.max,
  }) as CompactParameter;
}

function sameOrDescendantPath(path: string, ancestor: string): boolean {
  return path === ancestor || isDescendantPath(path, ancestor);
}

function positivePresenceCondition(
  assertion: SemanticAssertion,
): SemanticAssertion['when'] {
  if (assertion.assert?.operation === 'fieldPresent') return assertion.when;
  if (
    assertion.assert?.operation === 'fieldAbsent' &&
    typeof assertion.when?.equals === 'boolean'
  ) {
    return { ...assertion.when, equals: !assertion.when.equals };
  }
  return assertion.when;
}

function conditionalResponseFields(
  assertions: SemanticAssertion[] = [],
): Array<Omit<ConditionalField, 'priority'>> {
  const byPath = new Map<string, ConditionalField>();
  for (const assertion of assertions) {
    const path = assertion.assert?.path;
    const operation = assertion.assert?.operation;
    if (!path || !['fieldPresent', 'fieldAbsent'].includes(operation)) continue;
    const candidate = {
      path,
      condition: positivePresenceCondition(assertion),
      conditionRef: assertion.id,
      priority: operation === 'fieldPresent' ? 1 : 0,
    };
    if (!byPath.has(path) || candidate.priority > byPath.get(path).priority)
      byPath.set(path, candidate);
  }
  return [...byPath.values()]
    .map(({ priority: _priority, ...field }) => field)
    .sort((a, b) => a.path.localeCompare(b.path));
}

function conditionForPath(
  path: string,
  conditionalFields: Array<Omit<ConditionalField, 'priority'>>,
): Omit<ConditionalField, 'priority'> | undefined {
  return conditionalFields
    .filter((field) => sameOrDescendantPath(path, field.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
}

function responseFieldPresence(
  field: ResponseField,
  observed: Map<string, ShapeField>,
  conditionalFields: Array<Omit<ConditionalField, 'priority'>>,
) {
  if (field.path) {
    const conditional = conditionForPath(field.path, conditionalFields);
    if (conditional)
      return {
        presence: 'conditional',
        conditionRef: conditional.conditionRef,
      };
  }
  if (field.required === true) return { presence: 'required' };
  if (field.required === false) return { presence: 'optional' };
  const runtime = field.path ? observed.get(field.path) : undefined;
  if (
    runtime?.totalExecutions > 0 &&
    runtime.observedIn === runtime.totalExecutions
  )
    return { presence: 'always-observed' };
  return { presence: 'unknown' };
}

function compactResponseFields(
  fields: ResponseField[] = [],
  observedShape: ResponseShape = { fields: [] },
  conditionalFields: Array<Omit<ConditionalField, 'priority'>> = [],
) {
  const synthetic = new Map(
    fields
      .filter((field) => field.synthetic && field.path)
      .map((field) => [field.path, field]),
  );
  const observed = new Map(
    (observedShape.fields ?? []).map((field) => [field.path, field]),
  );
  return fields
    .filter((field) => !field.synthetic)
    .map((field) => {
      const item =
        field.type === 'array' && field.path
          ? synthetic.get(`${field.path}[]`)
          : undefined;
      return compactObject({
        path: field.path ?? null,
        name: field.path ? undefined : field.name,
        type: field.type,
        itemsType: item?.type,
        enum: field.allowedValues,
        description: field.description,
        example: field.example,
        pathConfidence: field.pathConfidence,
        ...responseFieldPresence(field, observed, conditionalFields),
      });
    });
}

function assertionVerification(
  assertion: SemanticAssertion,
  executions: Execution[],
) {
  const matches: Array<{ execution?: string; result?: string }> = [];
  for (const execution of executions) {
    for (const evaluated of execution.semanticValidation?.assertions ?? []) {
      if (evaluated.id === assertion.id)
        matches.push({ execution: execution.id, result: evaluated.result });
    }
  }
  if (!matches.length) return { verification: 'not-tested', evidence: [] };
  if (matches.some((match) => match.result === 'contradicted'))
    return {
      verification: 'contradicted',
      evidence: matches.map((match) => match.execution),
    };
  if (matches.every((match) => match.result === 'confirmed'))
    return {
      verification: 'confirmed',
      evidence: matches.map((match) => match.execution),
    };
  return {
    verification: 'partial',
    evidence: matches.map((match) => match.execution),
  };
}

function compactConditionalBehavior(
  assertions: SemanticAssertion[] = [],
  executions: Execution[] = [],
) {
  return assertions.map((assertion) => {
    const verification = assertionVerification(assertion, executions);
    const operation = assertion.assert?.operation;
    const effectValue =
      assertion.assert?.value === undefined
        ? assertion.assert?.path
        : { path: assertion.assert?.path, value: assertion.assert.value };
    return compactObject({
      id: assertion.id,
      when: assertion.when,
      effect: operation ? { [operation]: effectValue } : undefined,
      verification: verification.verification,
      evidence: verification.evidence,
    });
  });
}

function claimForExecution(execution: Execution): string | undefined {
  const parameter = execution.expectation?.parameter ?? execution.parameter;
  const value = execution.expectation?.value;
  switch (execution.rule) {
    case 'documented-example':
      return 'Documented example is accepted';
    case 'required-omission':
      return `${parameter} is required`;
    case 'optional-omission':
      return `${parameter} is optional`;
    case 'boolean-toggle':
      return `${parameter} accepts ${value}`;
    case 'documented-enum':
      return `${parameter} accepts documented value ${value}`;
    case 'invalid-enum':
      return `${parameter} rejects the tested value outside its documented enum`;
    case 'documented-boundary':
      return `${parameter} accepts documented ${execution.expectation?.bound} ${value}`;
    default:
      return undefined;
  }
}

function verifiedBehavior(executions: Execution[] = []) {
  return executions
    .filter(
      (execution) => execution.validation?.expectation?.result === 'confirmed',
    )
    .map((execution) =>
      compactObject({
        claim: claimForExecution(execution),
        result: 'confirmed',
        evidence: [execution.id],
      }),
    )
    .filter((item) => item.claim);
}

function normalizeDecision(item: string | Decision, index: number): Decision {
  if (typeof item === 'string') {
    return {
      id: `unresolved-${index + 1}-${slugify(item)}`,
      status: 'pending',
      question: item,
      resolution: null,
    };
  }
  const resolution = item.resolution ?? null;
  return compactObject({
    ...item,
    status: resolution == null ? 'pending' : 'resolved',
    resolution,
  }) as Decision;
}

function mergeDecisions(
  unknowns: EvidenceComparison['unknowns'],
  humanDecisions: Decision[] = [],
): Decision[] {
  const merged: Map<string, Decision> = new Map(
    unknowns.map((item, index) => {
      const decision = normalizeDecision(item, index);
      return [decision.id, decision];
    }),
  );
  for (const human of humanDecisions) {
    const prior = merged.get(human.id) ?? {};
    const decision = normalizeDecision({ ...prior, ...human }, merged.size);
    merged.set(decision.id, decision);
  }
  return [...merged.values()];
}

function decisionParameter(decision: Decision): string | undefined {
  return (
    decision.parameter ??
    String(decision.id ?? '').match(/^resolve-postman-enum-(.+)$/)?.[1]
  );
}

function applyResolvedDecisions(
  parameters: CompactParameter[],
  decisions: Decision[],
): CompactParameter[] {
  return parameters.map((parameter) => {
    const decision = decisions.find(
      (item) =>
        decisionParameter(item) === parameter.name &&
        Array.isArray(item.resolution?.publicValues),
    );
    return decision
      ? {
          ...parameter,
          enum: unique(
            decision.resolution.publicValues.map((value) =>
              normalizeDocumentedValue(value, parameter.type),
            ),
          ),
        }
      : parameter;
  });
}

function compactFindings(findings: Finding[] = []) {
  return findings
    .filter((finding) => finding.category !== 'source-conflict')
    .map((finding) =>
      compactObject({
        id: finding.id,
        severity: finding.severity,
        category: finding.category,
        parameter: finding.details?.parameter,
        probeValue: finding.details?.probeValue ?? finding.details?.value,
        requestAccepted: finding.details?.requestAccepted,
        behaviorRelativeToBaseline: finding.details?.behaviorRelativeToBaseline,
        summary: finding.summary,
        interpretation: finding.details?.interpretation,
        details:
          finding.details &&
          !finding.details.parameter &&
          !finding.details.interpretation
            ? finding.details
            : undefined,
        evidence: finding.evidence,
      }),
    );
}

function sourceConflicts(findings: Finding[] = []): SourceConflict[] {
  return findings
    .filter((finding) => finding.category === 'source-conflict')
    .map((finding) => {
      const details = finding.details ?? {};
      if (details.parameter) {
        return compactObject({
          id: finding.id,
          parameter: details.parameter,
          documentation: details.documentedValues,
          postman: details.postmanObservedValues,
          postmanOnly: details.postmanOnlyValues,
          summary: finding.summary,
          evidence: finding.evidence,
        }) as SourceConflict;
      }
      return compactObject({
        id: finding.id,
        summary: finding.summary,
        ...details,
        evidence: finding.evidence,
      }) as SourceConflict;
    });
}

function buildResponseObservations(
  contract: DocumentationContract,
  observedShape: ResponseShape = { fields: [] },
  findings: Finding[],
  conditionalFields: Array<Omit<ConditionalField, 'priority'>>,
) {
  const observedPaths = new Set(
    (observedShape.fields ?? []).map((field) => field.path),
  );
  const unobservedDocumentedFields =
    observedShape.successfulJsonExecutions > 0
      ? (contract.documentedResponseFields ?? [])
          .filter((field) => field.path && !field.synthetic)
          .filter((field) => !observedPaths.has(field.path))
          .filter((field) => !conditionForPath(field.path, conditionalFields))
          .map((field) => ({ path: field.path }))
      : [];
  const typeConflicts = findings
    .filter((finding) => finding.category === 'response-interface')
    .map((finding) =>
      compactObject({
        path: finding.details?.path,
        documentedTypes: finding.details?.documentedTypes,
        observedTypes: finding.details?.observedTypes,
        evidence: finding.evidence,
      }),
    );
  const undocumentedFields = findings
    .filter((finding) => finding.category === 'undocumented-output')
    .map((finding) =>
      compactObject({
        path: finding.details?.path,
        types: finding.details?.types,
        evidence: finding.evidence,
      }),
    );
  return compactObject({
    typeConflicts,
    undocumentedFields,
    unobservedDocumentedFields,
    conditionalFields,
  });
}

function compactVariantFields(executions: Execution[]) {
  const jsonExecutions = executions.filter(
    (execution) => execution.response?.json !== undefined,
  );
  if (!jsonExecutions.length) return [];
  const fields = new Map<string, VariantFieldAccumulator>();
  for (const execution of jsonExecutions) {
    const snapshot = responseSnapshot(execution.response.json);
    for (const path of snapshot.paths.filter(
      (candidate) => candidate !== '$',
    )) {
      if (!fields.has(path))
        fields.set(path, { path, types: new Set(), observedIn: 0 });
      const field = fields.get(path);
      for (const type of snapshot.types[path] ?? []) field.types.add(type);
      field.observedIn += 1;
    }
  }
  const syntheticItems = new Map(
    [...fields.values()]
      .filter((field) => field.path.endsWith('[]'))
      .map((field) => [field.path, field]),
  );
  return [...fields.values()]
    .filter((field) => !field.path.endsWith('[]'))
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((field) => {
      const types = [...field.types].sort();
      const item = types.includes('array')
        ? syntheticItems.get(`${field.path}[]`)
        : undefined;
      const itemTypes = item ? [...item.types].sort() : [];
      return compactObject({
        path: field.path,
        type: types.length === 1 ? types[0] : undefined,
        types: types.length > 1 ? types : undefined,
        itemsType: itemTypes.length === 1 ? itemTypes[0] : undefined,
        itemsTypes: itemTypes.length > 1 ? itemTypes : undefined,
        required: field.observedIn === jsonExecutions.length,
      });
    });
}

function compactHttpStatuses(executions: Execution[]) {
  const statuses = unique(
    executions
      .map((execution) => execution.response?.status)
      .filter((status) => status !== undefined),
  );
  return statuses.length === 1
    ? { httpStatus: statuses[0] }
    : { httpStatuses: statuses };
}

function observedApplicationStatuses(executions: Execution[]) {
  return unique(
    executions
      .map((execution) => execution.validation?.acceptance?.evidence?.observed)
      .filter((status) => status !== undefined && status !== null),
  );
}

function buildResponseVariants(
  contract: DocumentationContract,
  executions: Execution[],
  applicationStatus?: Partial<ApplicationStatusPolicy>,
) {
  const accepted = executions.filter(
    (execution) =>
      execution.validation?.acceptance?.result === 'accepted' &&
      execution.response?.json !== undefined,
  );
  const applicationErrors = executions.filter(
    (execution) =>
      execution.validation?.acceptance?.result === 'rejected' &&
      isHttpSuccess(execution.response?.status) &&
      execution.response?.json !== undefined,
  );
  return compactObject({
    success: accepted.length
      ? compactObject({
          ...compactHttpStatuses(accepted),
          applicationStatus: applicationStatus?.successValues,
          schemaRef: 'success',
          evidence: accepted.map((execution) => execution.id),
        })
      : undefined,
    applicationError: applicationErrors.length
      ? compactObject({
          ...compactHttpStatuses(applicationErrors),
          documentedStatuses: applicationStatus?.failureValues,
          observedStatuses: observedApplicationStatuses(applicationErrors),
          observedSchema: { fields: compactVariantFields(applicationErrors) },
          evidence: applicationErrors.map((execution) => execution.id),
        })
      : undefined,
  });
}

function compactAuthentication(
  contract: DocumentationContract,
  parameters: CompactParameter[],
) {
  const authenticationParameters = parameters.filter((parameter) =>
    AUTH_PARAMETER.test(parameter.name),
  );
  const soleParameter =
    authenticationParameters.length === 1
      ? authenticationParameters[0]
      : undefined;
  const supportedLocation = ['query', 'header', 'cookie'].includes(
    soleParameter?.in,
  )
    ? soleParameter.in
    : undefined;
  return compactObject({
    required: authenticationParameters.length
      ? authenticationParameters.some(
          (parameter) => parameter.required === true,
        )
      : undefined,
    scheme:
      soleParameter && supportedLocation
        ? {
            type: 'apiKey',
            in: supportedLocation,
            name: soleParameter.name,
          }
        : undefined,
    parameters:
      soleParameter && supportedLocation
        ? undefined
        : authenticationParameters.map((parameter) => parameter.name),
    description: contract.authentication,
  });
}

function compactPostman(
  contract: DocumentationContract,
  matches: PostmanRequestEvidence[],
  available: boolean,
  conflicts: ReturnType<typeof sourceConflicts>,
) {
  return compactObject({
    available,
    matched: matches.length > 0,
    matchCount: matches.length,
    rawPaths: unique(matches.map((match) => match.path).filter(Boolean)),
    resolvedPath: matches.length ? contract.endpoint?.path : undefined,
    matchedOperation: matches.length
      ? `${contract.endpoint?.method} ${contract.endpoint?.path}`
      : undefined,
    parameterDifferences: conflicts.map((conflict) =>
      compactObject({
        parameter: conflict.parameter,
        postmanValues: conflict.postman,
        onlyInPostman: conflict.onlyInPostman,
        onlyInDocumentation: conflict.onlyInDocumentation,
      }),
    ),
  });
}

function compactApplicationStatus(
  contract: DocumentationContract,
): Partial<ApplicationStatusPolicy> | undefined {
  const status = contract.successCriteria?.applicationStatus;
  if (!status) return undefined;
  return compactObject({
    path: status.path ?? null,
    name: status.path ? undefined : status.name,
    pathConfidence: status.pathConfidence,
    successValues: status.successValues ?? status.acceptedValues,
    failureValues: status.failureValues,
  });
}

export function buildOutputModels({
  contract,
  postmanMatches,
  postmanAvailable,
  executions,
  observedShape,
  findings,
  unknowns,
  probeSummary,
}: BuildOutputModelsInput): OutputModels {
  const decisions = mergeDecisions(
    unknowns,
    contract.humanDecisions ?? contract.decisions ?? [],
  );
  const conflicts = sourceConflicts(findings);
  const parameters = applyResolvedDecisions(
    (contract.parameters ?? []).map(compactParameter),
    decisions,
  );
  const evidenceIndex = Object.fromEntries(
    executions.map((execution) => [
      execution.id,
      `evidence/${slugify(execution.id)}.json`,
    ]),
  );
  const applicationStatus = compactApplicationStatus(contract);
  const authentication = compactAuthentication(contract, parameters);
  const conditionalFields = conditionalResponseFields(
    contract.semanticAssertions,
  );
  const responseFields = compactResponseFields(
    contract.documentedResponseFields,
    observedShape,
    conditionalFields,
  );
  const responseBody = contract.documentedResponse
    ? compactObject({
        kind: contract.documentedResponse.kind,
        type: contract.documentedResponse.type,
        format: contract.documentedResponse.format,
        mediaTypes: contract.documentedResponse.mediaTypes,
      })
    : undefined;
  const responseObservations = buildResponseObservations(
    contract,
    observedShape,
    findings,
    conditionalFields,
  );
  const responseVariants = buildResponseVariants(
    contract,
    executions,
    applicationStatus,
  );
  const openapiInput = compactObject({
    schemaVersion: 1,
    operation: {
      service: contract.service,
      method: contract.endpoint?.method,
      path: contract.endpoint?.path,
    },
    authentication,
    parameters,
    responseSchema:
      responseFields.length || responseBody
        ? compactObject({
            fields: responseFields.length ? responseFields : undefined,
            body: responseBody,
          })
        : undefined,
    responseObservations,
    responseVariants,
    conditionalBehavior: compactConditionalBehavior(
      contract.semanticAssertions,
      executions,
    ),
    applicationStatus,
    verifiedBehavior: verifiedBehavior(executions),
    findings: compactFindings(findings),
    sourceConflicts: conflicts,
    decisions,
    authorityOrder: [
      'human-confirmed',
      'runtime-observed',
      'documentation',
      'postman',
    ],
    postman: compactPostman(
      contract,
      postmanMatches,
      postmanAvailable,
      conflicts,
    ),
    evidenceIndex,
  });
  const report = compactObject({
    schemaVersion: ENDPOINT_REPORT_SCHEMA_VERSION,
    service: contract.service,
    documentationUrl: contract.documentationUrl,
    operation: openapiInput.operation,
    sourceCompleteness: contract.sourceCompleteness,
    applicationStatus,
    openapiInputRef: 'openapi-input.json',
    postman: openapiInput.postman,
    probeSummary: compactObject({
      generatedTotal: probeSummary.generatedTotal,
      generatedSelected: probeSummary.generatedSelected,
      blockedReason: probeSummary.blockedReason,
      plannedCases: (probeSummary.plannedCases ?? []).map((item) => ({
        id: item.id,
        rule: item.rule,
      })),
    }),
    executions: executions.map(compactExecution),
    findings: openapiInput.findings,
    sourceConflicts: conflicts,
    decisions,
    responseObservations: openapiInput.responseObservations,
    responseVariants: openapiInput.responseVariants,
    evidenceIndex,
  });
  return {
    openapiInput: openapiInput as object as OutputModels['openapiInput'],
    report: report as object as OutputModels['report'],
  };
}

function responseWithoutDuplicatePayload(
  response: ExecutionResponse,
): ExecutionResponse {
  if (!response) return response;
  const compact = { ...response };
  if (compact.json !== undefined) delete compact.bodyText;
  else delete compact.json;
  if (compact.networkError === false) delete compact.networkError;
  return compact;
}

export function buildEvidenceArtifact(
  execution: import('./types.js').Execution,
) {
  return compactObject({
    schemaVersion: EXECUTION_EVIDENCE_SCHEMA_VERSION,
    id: execution.id,
    rule: execution.rule,
    source: execution.source,
    probe: execution.probe,
    expectation: execution.expectation,
    expectedAcceptance: execution.expectedAcceptance,
    request: execution.request,
    attempts:
      execution.attempts?.length > 1
        ? execution.attempts.map((attempt) =>
            compactObject({
              attempt: attempt.attempt,
              startedAt: attempt.startedAt,
              completedAt: attempt.completedAt,
              latencyMs: attempt.latencyMs,
              status: attempt.status,
              networkError: attempt.networkError || undefined,
              error: attempt.error,
            }),
          )
        : undefined,
    response: responseWithoutDuplicatePayload(execution.response),
    validation: execution.validation,
    responseObservations: Object.keys(execution.responseObservations ?? {})
      .length
      ? execution.responseObservations
      : undefined,
    structuralComparison: execution.structuralComparison?.completed
      ? execution.structuralComparison
      : undefined,
    semanticValidation: execution.semanticValidation?.assertions?.length
      ? execution.semanticValidation
      : undefined,
  });
}
