import {
  classifyAcceptance,
  resolveCanonicalValues,
  type AcceptanceClassifierFn,
} from './contract-result.js';
import type { ConfigurationIssue } from './configuration/model.js';
import { isHttpSuccess } from './util.js';
import { canonicalPath, pathSegments } from './path-model.js';
import type {
  DocumentationContract,
  ResolvedValidatorConfig,
  ValidatorConfig,
} from './types.js';

export const DEFAULT_ACCEPTANCE_CLASSIFIER = 'application-status';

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

/** Applies the configured global application-status policy only where documentation supports it. */
export function applyAcceptancePolicy(
  contract: DocumentationContract,
  config: ResolvedValidatorConfig,
): DocumentationContract {
  const configured = config.acceptance?.applicationStatus;
  if (!configured) return contract;

  const fieldNames = (configured.fieldNames ?? ['status']).map((value) =>
    String(value).toLowerCase(),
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

/** Accepts every successful HTTP status and rejects every other one; application fields are ignored. */
export const httpStatusClassifier: AcceptanceClassifierFn = (
  _contract,
  response,
) =>
  isHttpSuccess(response.status)
    ? {
        result: 'accepted',
        classification: 'http-success',
        reason: `HTTP ${response.status} is successful.`,
        evidence: { httpStatus: response.status },
      }
    : {
        result: 'rejected',
        classification: 'http-failure',
        reason: `HTTP ${response.status || 'network failure'} was not successful.`,
        evidence: { httpStatus: response.status },
      };

/** Reads one configured boolean field: the accepted value accepts, the opposite boolean rejects, anything else is unknown. */
export function booleanFieldClassifier(settings: {
  path: string;
  acceptedValue?: boolean;
}): AcceptanceClassifierFn {
  const acceptedValue = settings.acceptedValue ?? true;
  return (contract, response) => {
    if (!isHttpSuccess(response.status))
      return httpStatusClassifier(contract, response);
    if (response.json === undefined)
      return {
        result: 'unknown',
        classification: 'non-json-response',
        reason: 'Response did not contain parsed JSON.',
        evidence: { httpStatus: response.status, path: settings.path },
      };
    const values = resolveCanonicalValues(response.json, settings.path);
    if (values.length !== 1) {
      return {
        result: 'unknown',
        classification: 'status-unresolved',
        reason: `Boolean field ${settings.path} was ${values.length ? 'ambiguous' : 'not observed'}.`,
        evidence: { path: settings.path, matches: values.length },
      };
    }
    const [value] = values;
    if (typeof value !== 'boolean')
      return {
        result: 'unknown',
        classification: 'non-boolean-status',
        reason: `Field ${settings.path} is not a boolean.`,
        evidence: {
          path: settings.path,
          observedType: value === null ? 'null' : typeof value,
        },
      };
    return value === acceptedValue
      ? {
          result: 'accepted',
          classification: 'known-success',
          reason: `Field ${settings.path}=${value} marks success.`,
          evidence: { path: settings.path, observed: value, acceptedValue },
        }
      : {
          result: 'rejected',
          classification: 'known-failure',
          reason: `Field ${settings.path}=${value} marks failure.`,
          evidence: { path: settings.path, observed: value, acceptedValue },
        };
  };
}

/** The built-in classifier a configuration selects, or undefined when it names a plugin classifier. */
export function builtInClassifier(
  acceptance: ValidatorConfig['acceptance'],
): AcceptanceClassifierFn | undefined {
  switch (acceptance?.classifier ?? DEFAULT_ACCEPTANCE_CLASSIFIER) {
    case 'application-status':
      return classifyAcceptance;
    case 'http-status':
      return httpStatusClassifier;
    case 'boolean-field':
      return acceptance?.booleanField
        ? booleanFieldClassifier(acceptance.booleanField)
        : undefined;
    default:
      return undefined;
  }
}

export function validateAcceptanceConfiguration(
  acceptance: ValidatorConfig['acceptance'],
  classifiers: readonly string[],
): ConfigurationIssue[] {
  const issues: ConfigurationIssue[] = [];
  const classifier = acceptance?.classifier ?? DEFAULT_ACCEPTANCE_CLASSIFIER;
  if (!classifiers.includes(classifier)) {
    issues.push({
      path: 'acceptance.classifier',
      message: `Unknown acceptance classifier "${classifier}".`,
      suggestion: `Available classifiers: ${classifiers.join(', ')}`,
    });
  }
  if (classifier === 'boolean-field' && !acceptance?.booleanField) {
    issues.push({
      path: 'acceptance.booleanField',
      message:
        'The boolean-field classifier requires "booleanField": { "path": "..." }.',
    });
  }
  if (classifier !== 'boolean-field' && acceptance?.booleanField) {
    issues.push({
      path: 'acceptance.booleanField',
      message: '"booleanField" applies only to the boolean-field classifier.',
      suggestion: 'Set "classifier": "boolean-field"',
    });
  }
  return issues;
}
