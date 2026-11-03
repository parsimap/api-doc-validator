import { fieldPathSet, shapeMap } from './observe.js';
import { summarizePostmanParameterValues } from './postman.js';
import { unique } from './util.js';
import { impliedContainerType } from './path-model.js';
import { reproducedUpstreamFinding } from './upstream-failures.js';
import type {
  DocumentationContract,
  EvidenceComparison,
  Execution,
  Finding,
  PostmanRequestEvidence,
  ResponseShape,
  ShapeField,
} from './types.js';

type FindingInput = Pick<Finding, 'id' | 'category' | 'summary'> &
  Partial<Pick<Finding, 'severity' | 'evidenceClass' | 'evidence' | 'details'>>;

function finding({
  id,
  severity = 'info',
  category,
  summary,
  evidenceClass = 'observed',
  evidence = [],
  details,
}: FindingInput): Finding {
  return { id, severity, category, summary, evidenceClass, evidence, details };
}

function acceptanceOf(execution?: Execution): string {
  return execution?.validation?.acceptance?.result ?? 'unknown';
}

function expectationContradicted(execution: Execution): boolean {
  return execution?.validation?.expectation?.result === 'contradicted';
}

function responseTypesCompatible(
  documentedTypes: string[] = [],
  observedTypes: string[] = [],
): boolean {
  return observedTypes.every((observed) =>
    documentedTypes.some(
      (documented) =>
        documented === observed ||
        (documented === 'number' && observed === 'integer'),
    ),
  );
}

function behaviorRelativeToBaseline(execution: Execution): string {
  const comparison = execution.structuralComparison;
  if (!comparison?.completed) return 'unavailable';
  const identical =
    comparison.sameStructure &&
    !comparison.arrayLengthChanges?.length &&
    !comparison.changedValuePaths?.length;
  return identical ? 'identical' : 'different';
}

function genericProbeFinding(
  execution: Execution,
  baselineAccepted: boolean,
): Finding | null {
  if (!baselineAccepted || !expectationContradicted(execution)) return null;
  const parameter = execution.expectation?.parameter;
  const value = execution.expectation?.value;
  const observed = acceptanceOf(execution);
  const common = {
    evidenceClass: 'observed',
    evidence: [execution.id],
    details: {
      parameter,
      value,
      expectedAcceptance: execution.expectedAcceptance,
      observedAcceptance: observed,
      reason: execution.validation?.acceptance?.reason,
    },
  };

  if (execution.rule === 'optional-omission') {
    return finding({
      ...common,
      id: `optional-conflict-${parameter}`,
      severity: 'high',
      category: 'required-optional',
      summary: `${parameter} is documented optional, but omission was not accepted.`,
    });
  }
  if (execution.rule === 'required-omission') {
    return finding({
      ...common,
      id: `required-conflict-${parameter}`,
      severity: 'medium',
      category: 'required-optional',
      summary: `${parameter} is documented required, but omission was accepted.`,
    });
  }
  if (execution.rule === 'documented-enum') {
    return finding({
      ...common,
      id: `enum-conflict-${parameter}-${value}`,
      severity: 'high',
      category: 'enum-default',
      summary: `Documented enum value ${parameter}=${value} was not accepted.`,
    });
  }
  if (execution.rule === 'invalid-enum') {
    return finding({
      id: `invalid-enum-accepted-${parameter}-${execution.id}`,
      severity: 'info',
      category: 'enum-validation',
      summary:
        'Request containing a value outside the documented enum was not rejected.',
      evidenceClass: 'observed',
      evidence: [execution.id],
      details: {
        parameter,
        probeValue: value,
        requestAccepted: observed === 'accepted',
        behaviorRelativeToBaseline: behaviorRelativeToBaseline(execution),
        interpretation: 'unknown',
      },
    });
  }
  if (execution.rule === 'documented-boundary') {
    return finding({
      ...common,
      id: `bound-conflict-${parameter}-${execution.expectation?.bound}`,
      severity: 'medium',
      category: 'limits',
      summary: `Documented ${execution.expectation?.bound} value ${value} for ${parameter} was not accepted.`,
    });
  }
  if (execution.rule === 'boolean-toggle') {
    return finding({
      ...common,
      id: `boolean-conflict-${parameter}-${value}`,
      severity: 'medium',
      category: 'parameter-acceptance',
      summary: `Documented boolean value ${parameter}=${value} was not accepted.`,
    });
  }
  return null;
}

export function compareEvidence({
  contract,
  postmanMatches,
  postmanAvailable,
  executions,
  observedShape,
  documentedShape,
}: {
  contract: DocumentationContract;
  postmanMatches: PostmanRequestEvidence[];
  postmanAvailable: boolean;
  executions: Execution[];
  observedShape: ResponseShape;
  documentedShape: ResponseShape;
}): EvidenceComparison {
  const findings = [];
  const unknowns = [];
  const baseline = executions.find((e) => e.rule === 'documented-example');
  const baselineAccepted = acceptanceOf(baseline) === 'accepted';

  if (baseline && !baseline.response?.skipped && !baselineAccepted) {
    const status = baseline.response?.status ?? 0;
    const acceptance = acceptanceOf(baseline);
    if (status === 404 || status === 405) {
      findings.push(
        finding({
          id: 'path-method-unreachable',
          severity: 'high',
          category: 'path-method',
          summary: `The documented ${contract.endpoint?.method} ${contract.endpoint?.path} returned HTTP ${status}.`,
          evidenceClass: 'observed',
          evidence: [baseline.id],
        }),
      );
    } else if (acceptance === 'rejected') {
      findings.push(
        finding({
          id: 'published-example-failed',
          severity: 'high',
          category: 'example-validity',
          summary:
            baseline.validation?.acceptance?.reason ??
            'The published example was rejected according to the documented generic success contract.',
          evidenceClass: 'observed',
          evidence: [baseline.id],
        }),
      );
    } else if (acceptance === 'unknown') {
      unknowns.push(
        `Published example acceptance was indeterminate: ${baseline.validation?.acceptance?.reason ?? 'application acceptance could not be classified.'}`,
      );
    }
  }

  const reproducedUpstream = reproducedUpstreamFinding(executions);
  if (reproducedUpstream) findings.push(reproducedUpstream);

  for (const execution of executions) {
    if (execution.response?.skipped) continue;
    const probeFinding = genericProbeFinding(execution, baselineAccepted);
    if (probeFinding) findings.push(probeFinding);

    for (const assertion of execution.semanticValidation?.assertions ?? []) {
      if (assertion.result !== 'contradicted') continue;
      findings.push(
        finding({
          id: `semantic-${assertion.id ?? assertion.operation}-${execution.id}`,
          severity: 'medium',
          category: 'documented-semantic-assertion',
          summary: `An explicit machine-readable documented assertion was contradicted by ${execution.id}.`,
          evidenceClass: 'observed',
          evidence: [execution.id, assertion.id].filter(Boolean),
          details: assertion,
        }),
      );
    }
  }

  if (
    documentedShape.fields?.length &&
    observedShape.successfulJsonExecutions
  ) {
    const docMap: Map<string, ShapeField> = shapeMap(documentedShape);
    const obsMap: Map<string, ShapeField> = shapeMap(observedShape);
    for (const [path, docField] of docMap) {
      const obs = obsMap.get(path);
      if (!obs || !docField.types?.length) continue;
      if (!responseTypesCompatible(docField.types, obs.types)) {
        findings.push(
          finding({
            id: `response-type-${path.replace(/[^a-z0-9]+/gi, '-')}`,
            severity: 'medium',
            category: 'response-interface',
            summary: `Documented and observed primitive types disagree at canonical path ${path}.`,
            evidenceClass: 'observed',
            evidence: [
              'documented-response-structure',
              ...executions
                .filter(
                  (e) =>
                    acceptanceOf(e) === 'accepted' &&
                    e.response?.json !== undefined,
                )
                .map((e) => e.id)
                .slice(0, 3),
            ],
            details: {
              path,
              documentedTypes: docField.types,
              observedTypes: obs.types,
            },
          }),
        );
      }
    }

    if (documentedShape.completeness === 'complete') {
      const docPaths = fieldPathSet(documentedShape);
      const stableUndocumented = observedShape.fields
        // A container whose contents are documented (items[] beneath items[].id) is documented too.
        .filter(
          (f) =>
            f.path !== '$' &&
            f.totalExecutions > 0 &&
            f.observedIn === f.totalExecutions &&
            !docPaths.has(f.path) &&
            !impliedContainerType(f.path, docPaths),
        )
        .slice(0, 20);
      for (const f of stableUndocumented) {
        findings.push(
          finding({
            id: `candidate-undocumented-${f.path.replace(/[^a-z0-9]+/gi, '-')}`,
            severity: 'info',
            category: 'undocumented-output',
            summary: `${f.path} appeared in every accepted observed JSON response but was absent from the completely parsed documented response structure.`,
            evidenceClass: 'inferred',
            evidence: executions
              .filter(
                (e) =>
                  acceptanceOf(e) === 'accepted' &&
                  e.response?.json !== undefined,
              )
              .map((e) => e.id),
            details: { path: f.path, types: f.types, observedIn: f.observedIn },
          }),
        );
      }
    } else {
      unknowns.push(
        'Undocumented-output detection was suppressed because documented response-path extraction is not marked complete.',
      );
    }
  }

  // Examples supplement complete field definitions; where they disagree, ask rather than pick one.
  const exampleFields = Array.isArray(documentedShape.exampleFields)
    ? (documentedShape.exampleFields as ShapeField[])
    : [];
  if (exampleFields.length) {
    const docMap: Map<string, ShapeField> = shapeMap(documentedShape);
    const docPaths = new Set(docMap.keys());
    const exampleOnlyPaths = exampleFields
      .filter(
        (f) =>
          f.path !== '$' &&
          !docPaths.has(f.path) &&
          !impliedContainerType(f.path, docPaths),
      )
      .map((f) => f.path);
    const typeDisagreements = exampleFields.flatMap((f) => {
      const documented = docMap.get(f.path);
      return documented?.types?.length &&
        !responseTypesCompatible(documented.types, f.types)
        ? [
            {
              path: f.path,
              fieldDefinitionTypes: documented.types,
              exampleTypes: f.types,
            },
          ]
        : [];
    });
    if (exampleOnlyPaths.length || typeDisagreements.length) {
      unknowns.push({
        id: 'resolve-response-example-disagreement',
        question:
          'The documented response example disagrees with the complete response-field definitions. Which describes the public contract?',
        evidence: { exampleOnlyPaths, typeDisagreements },
        resolution: null,
      });
    }
  }

  if (postmanMatches.length) {
    const docsParams = new Set(
      contract.parameters
        .filter((p) => p.location === 'query')
        .map((p) => p.name),
    );
    const pmParams = new Set(
      postmanMatches.flatMap((m) => m.parameters.map((p) => p.name)),
    );
    const onlyPostman = [...pmParams].filter((p) => !docsParams.has(p));
    const onlyDocs = [...docsParams].filter((p) => !pmParams.has(p));
    if (onlyPostman.length || onlyDocs.length) {
      findings.push(
        finding({
          id: 'postman-parameter-difference',
          severity: 'info',
          category: 'source-conflict',
          summary:
            'Documentation and matching Postman requests expose different query-parameter sets.',
          evidenceClass: 'unknown',
          evidence: ['documentation', 'postman'],
          details: {
            onlyInPostman: onlyPostman,
            onlyInDocumentation: onlyDocs,
          },
        }),
      );
    }

    const postmanValues = summarizePostmanParameterValues(postmanMatches);
    for (const parameter of contract.parameters.filter(
      (p) => p.allowedValues?.length,
    )) {
      const rawValues = postmanValues[parameter.name] ?? [];
      const values =
        parameter.type === 'array'
          ? unique(
              rawValues.flatMap((value) =>
                String(value)
                  .split(',')
                  .map((item) => item.trim())
                  .filter(Boolean),
              ),
            )
          : rawValues;
      const extra = values.filter(
        (value) => !parameter.allowedValues.map(String).includes(String(value)),
      );
      if (extra.length) {
        findings.push(
          finding({
            id: `postman-enum-difference-${parameter.name}`,
            severity: 'info',
            category: 'source-conflict',
            summary: `Postman contains values for ${parameter.name} that are outside the documented enum.`,
            evidenceClass: 'unknown',
            evidence: ['documentation', 'postman'],
            details: {
              parameter: parameter.name,
              documentedValues: parameter.allowedValues,
              postmanObservedValues: values,
              postmanOnlyValues: extra,
            },
          }),
        );
        unknowns.push({
          id: `resolve-postman-enum-${parameter.name}`,
          question: `Which ${parameter.name} values belong to the public contract?`,
          evidence: {
            documentation: parameter.allowedValues,
            postman: values,
          },
          resolution: null,
        });
      }
    }
  }

  if (!contract.sampleRequests.length)
    unknowns.push(
      'No executable request example was parsed from the documentation page.',
    );
  if (
    !contract.sampleResponses.length &&
    !contract.documentedResponseFields?.length &&
    !contract.documentedResponse
  )
    unknowns.push(
      'No documented response shape was parsed from the documentation page.',
    );
  if (postmanAvailable && !postmanMatches.length)
    unknowns.push(
      'No matching request was found in the supplied Postman collection after canonical method/path normalization.',
    );
  if (!postmanAvailable)
    unknowns.push(
      'No Postman collection was supplied, so source comparison against Postman was not performed.',
    );
  if (contract.source?.staticContentLikelyIncomplete)
    unknowns.push(
      'The static HTML contained very little text; this page may require JavaScript rendering.',
    );

  const unspecified = contract.parameters
    .filter((p) => p.required === undefined)
    .map((p) => p.name);
  if (unspecified.length)
    unknowns.push(
      `Required/optional status was not explicit for: ${unique(unspecified).join(', ')}.`,
    );
  if (!executions.some((e) => !e.response?.skipped))
    unknowns.push('No runtime evidence was collected.');

  return { findings, unknowns: unique(unknowns) };
}
