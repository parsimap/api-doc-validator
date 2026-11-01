import { isHttpSuccess } from './util.js';
import { pathSegments } from './path-model.js';
import type {
  AcceptanceResult,
  ApplicationStatusPolicy,
  DocumentationContract,
  Execution,
  ExecutionResponse,
  JsonValue,
  OptionalJsonValue,
  ValidationResult,
} from './types.js';

interface NamedOccurrence {
  path: string;
  value: JsonValue;
}
interface StatusResolution extends Record<string, unknown> {
  status: string;
  reason?: string;
  path?: string;
  value?: JsonValue;
  values?: string[];
  matches?: string[];
  name?: string;
  source?: string;
}
interface ContractCheck {
  check: string;
  result: string;
  expected?: string[];
  observed?: string;
  observedBytes?: number;
  path?: string;
}

/** Classifies a completed (or failed) response as accepted, rejected, or unknown. */
export type AcceptanceClassifierFn = (
  contract: DocumentationContract,
  response: ExecutionResponse,
) => AcceptanceResult;

export function resolveCanonicalValues(
  root: OptionalJsonValue,
  path: string,
): OptionalJsonValue[] {
  if (!path || path === '$') return path === '$' ? [root] : [];
  const components = pathSegments(path);
  let current: OptionalJsonValue[] = [root];
  for (const component of components) {
    const next: OptionalJsonValue[] = [];
    if (component.kind === 'arrayItem') {
      for (const value of current) {
        if (Array.isArray(value)) next.push(...value);
      }
    } else {
      for (const value of current) {
        if (
          value != null &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          component.name in value
        )
          next.push(value[component.name]);
      }
    }
    current = next;
  }
  return current;
}

function topLevelDocumentedFields(contract: DocumentationContract): string[] {
  return (contract?.documentedResponseFields ?? [])
    .filter(
      (f) =>
        !f.synthetic &&
        f.path &&
        f.path !== '$' &&
        !f.path.includes('.') &&
        !f.path.endsWith('[]'),
    )
    .map((f) => f.path);
}

function appendPath(parent: string, name: string): string {
  return !parent || parent === '$' ? name : `${parent}.${name}`;
}

function findNamedOccurrences(
  value: OptionalJsonValue,
  fieldNames: Set<string>,
  path = '$',
  out: NamedOccurrence[] = [],
  max = 100,
): NamedOccurrence[] {
  if (out.length >= max || value == null) return out;
  if (Array.isArray(value)) {
    const itemPath = path === '$' ? '$[]' : `${path}[]`;
    for (const item of value)
      findNamedOccurrences(item, fieldNames, itemPath, out, max);
    return out;
  }
  if (typeof value !== 'object') return out;
  for (const [name, child] of Object.entries(value)) {
    const childPath = appendPath(path, name);
    if (fieldNames.has(name.toLowerCase()))
      out.push({ path: childPath, value: child });
    if (out.length >= max) break;
    findNamedOccurrences(child, fieldNames, childPath, out, max);
  }
  return out;
}

function resolveApplicationStatus(
  responseJson: OptionalJsonValue,
  app: ApplicationStatusPolicy,
): StatusResolution {
  if (responseJson === undefined)
    return {
      status: 'missing',
      reason: 'Response did not contain parsed JSON.',
    };

  if (app?.path) {
    const values = resolveCanonicalValues(responseJson, app.path);
    if (!values.length) return { status: 'missing', path: app.path };
    const distinct = [...new Set(values.map((value) => String(value)))];
    if (distinct.length !== 1) {
      return { status: 'ambiguous', path: app.path, values: distinct };
    }
    return {
      status: 'resolved',
      path: app.path,
      value: values[0],
      source: 'documented-path',
    };
  }

  const names = new Set(
    [app?.name, ...(app?.fieldNames ?? []), 'status']
      .filter(Boolean)
      .map((name) => String(name).toLowerCase()),
  );

  // A top-level match is stronger runtime evidence than a recursive name match.
  if (
    responseJson &&
    typeof responseJson === 'object' &&
    !Array.isArray(responseJson)
  ) {
    const topLevel = Object.entries(responseJson)
      .filter(([name]) => names.has(name.toLowerCase()))
      .map(([name, value]) => ({ path: name, value }));
    if (topLevel.length === 1)
      return {
        status: 'resolved',
        ...topLevel[0],
        source: 'runtime-top-level-name',
      };
    if (topLevel.length > 1)
      return { status: 'ambiguous', matches: topLevel.map((x) => x.path) };
  }

  const matches = findNamedOccurrences(responseJson, names);
  if (matches.length === 1)
    return { status: 'resolved', ...matches[0], source: 'runtime-unique-name' };
  if (!matches.length)
    return { status: 'missing', name: app?.name ?? [...names][0] };
  return { status: 'ambiguous', matches: matches.map((x) => x.path) };
}

export function classifyAcceptance(
  contract: DocumentationContract,
  response: ExecutionResponse,
): AcceptanceResult {
  if (!response)
    return {
      result: 'unknown',
      classification: 'no-response',
      reason: 'No response was recorded.',
    };
  if (response.skipped)
    return {
      result: 'unknown',
      classification: 'skipped',
      reason: response.reason ?? 'Execution was skipped.',
    };
  if (!isHttpSuccess(response.status)) {
    return {
      result: 'rejected',
      classification: 'http-failure',
      reason: `HTTP ${response.status || 'network failure'} was not successful.`,
      evidence: { httpStatus: response.status },
    };
  }

  const app = contract?.successCriteria?.applicationStatus;
  if (app) {
    const resolved = resolveApplicationStatus(response.json, app);
    if (resolved.status !== 'resolved') {
      const detail =
        resolved.status === 'ambiguous'
          ? `Application-status field could not be resolved unambiguously (${(resolved.matches ?? []).join(', ') || resolved.path || app.name || 'unknown'}).`
          : `Application-status field ${app.path ?? app.name ?? 'status'} was not observed.`;
      return {
        result: 'unknown',
        classification: 'status-unresolved',
        reason: detail,
        evidence: resolved,
      };
    }

    const observed = String(resolved.value);
    const successValues = (app.successValues ?? app.acceptedValues ?? []).map(
      String,
    );
    const failureValues = (app.failureValues ?? []).map(String);

    if (successValues.includes(observed)) {
      return {
        result: 'accepted',
        classification: 'known-success',
        reason: `Application status ${resolved.path}=${observed} is a known success value.`,
        evidence: {
          path: resolved.path,
          observed,
          resolution: resolved.source,
          successValues,
          failureValues,
        },
      };
    }
    if (failureValues.includes(observed)) {
      return {
        result: 'rejected',
        classification: 'known-failure',
        reason: `Application status ${resolved.path}=${observed} is a known failure value.`,
        evidence: {
          path: resolved.path,
          observed,
          resolution: resolved.source,
          successValues,
          failureValues,
        },
      };
    }
    return {
      result: 'unknown',
      classification: 'unknown-status',
      reason: `Application status ${resolved.path}=${observed} is neither a known success nor known failure value.`,
      evidence: {
        path: resolved.path,
        observed,
        resolution: resolved.source,
        successValues,
        failureValues,
      },
    };
  }

  return {
    result: 'accepted',
    classification: 'http-success-no-application-status',
    reason:
      'HTTP response was successful; no application-level status criterion was available.',
    evidence: { httpStatus: response.status },
  };
}

function basicContract(
  contract: DocumentationContract,
  response: ExecutionResponse,
  acceptance: AcceptanceResult,
) {
  if (!response || response.skipped)
    return { result: 'not-tested', checks: [] as ContractCheck[] };
  if (acceptance.result === 'rejected') {
    return {
      result: 'not-applicable',
      reason:
        'Successful-response contract checks are not applied to rejected requests.',
      checks: [] as ContractCheck[],
    };
  }

  const checks: ContractCheck[] = [];
  const documentedResponse = contract?.documentedResponse;
  if (documentedResponse?.kind === 'binary') {
    const contentType = String(
      response.contentType ?? response.headers?.['content-type'] ?? '',
    ).toLowerCase();
    const expectedMediaTypes = documentedResponse.mediaTypes ?? [];
    const mediaMatches = expectedMediaTypes.some((expected) => {
      const normalized = String(expected).toLowerCase();
      return normalized.endsWith('/*')
        ? contentType.startsWith(normalized.slice(0, -1))
        : contentType.startsWith(normalized);
    });
    const bodyBytes =
      Number(response.bodyBytes ?? 0) ||
      (typeof response.bodyText === 'string'
        ? Buffer.byteLength(response.bodyText)
        : 0);
    checks.push({
      check: 'binary-content-type',
      expected: expectedMediaTypes,
      observed: contentType,
      result: mediaMatches ? 'confirmed' : 'contradicted',
    });
    checks.push({
      check: 'binary-body-non-empty',
      observedBytes: bodyBytes,
      result: bodyBytes > 0 ? 'confirmed' : 'contradicted',
    });
  }
  const expectsJson = Boolean(
    contract?.sampleResponses?.length ||
    contract?.documentedResponseFields?.length,
  );
  if (expectsJson) {
    checks.push({
      check: 'json-parses',
      result: response.json !== undefined ? 'confirmed' : 'contradicted',
    });
  }

  if (response.json !== undefined) {
    for (const path of topLevelDocumentedFields(contract)) {
      checks.push({
        check: 'documented-top-level-field-observed',
        path,
        result: resolveCanonicalValues(response.json, path).length
          ? 'confirmed'
          : 'not-observed',
      });
    }
  }

  const contradicted = checks.some((c) => c.result === 'contradicted');
  if (contradicted) return { result: 'contradicted', checks };
  if (acceptance.result !== 'accepted')
    return { result: 'not-confirmed', checks };
  return { result: 'confirmed', checks };
}

function expectationEvaluation(
  expectedAcceptance: string | undefined,
  acceptance: AcceptanceResult,
  httpStatus: number,
) {
  if (!expectedAcceptance) return { result: 'not-tested' };
  if (acceptance.result === 'unknown')
    return {
      result: 'not-tested',
      expected: expectedAcceptance,
      observed: acceptance.result,
    };
  // A server failure is not evidence that the API validated its input, whatever the body says.
  if (
    expectedAcceptance === 'rejected' &&
    acceptance.result === 'rejected' &&
    httpStatus >= 500
  ) {
    return {
      result: 'not-tested',
      expected: expectedAcceptance,
      observed: acceptance.result,
      reason: `HTTP ${httpStatus} is a server failure, not evidence of input rejection.`,
    };
  }
  const confirmed = expectedAcceptance === acceptance.result;
  return {
    result: confirmed ? 'confirmed' : 'contradicted',
    expected: expectedAcceptance,
    observed: acceptance.result,
  };
}

export function evaluateExecution(
  contract: DocumentationContract,
  execution: Execution,
  classify: AcceptanceClassifierFn = classifyAcceptance,
): ValidationResult {
  const response = execution?.response;
  if (!response) {
    return {
      execution: {
        result: 'failed',
        reason: 'No response was recorded.',
        httpStatus: 0,
        jsonParsed: false,
      },
      acceptance: {
        result: 'unknown',
        classification: 'no-response',
        reason: 'No response was recorded.',
      },
      basicContract: { result: 'not-tested', checks: [] },
      expectation: { result: 'not-tested' },
      result: 'execution-error',
      reason: 'No response was recorded.',
    };
  }

  if (response.skipped) {
    return {
      execution: {
        result: 'skipped',
        reason: response.reason ?? 'Execution was skipped.',
        httpStatus: 0,
        jsonParsed: false,
      },
      acceptance: {
        result: 'unknown',
        classification: 'skipped',
        reason: response.reason ?? 'Execution was skipped.',
      },
      basicContract: { result: 'not-tested', checks: [] },
      expectation: { result: 'not-tested' },
      result: 'indeterminate',
      reason: response.reason ?? 'Execution was skipped.',
    };
  }

  const executionResult = {
    result: response.networkError ? 'failed' : 'completed',
    httpStatus: response.status ?? 0,
    jsonParsed: response.json !== undefined,
    contentType: response.contentType,
    reason: response.networkError ? response.error : undefined,
  };
  // Network failures never reach a configured classifier; they are rejected by the core.
  const acceptance = response.networkError
    ? classifyAcceptance(contract, response)
    : classify(contract, response);
  const basic = basicContract(contract, response, acceptance);
  const expectation = expectationEvaluation(
    execution?.expectedAcceptance,
    acceptance,
    executionResult.httpStatus,
  );

  let result = 'pass';
  let reason = acceptance.reason;

  if (executionResult.result !== 'completed') {
    result = 'execution-error';
    reason = executionResult.reason ?? 'Execution failed.';
  } else if (acceptance.result === 'unknown') {
    result = 'indeterminate';
  } else if (expectation.result === 'contradicted') {
    result = 'fail';
    reason = `Expected request to be ${expectation.expected}, observed ${expectation.observed}.`;
  } else if (
    acceptance.result === 'accepted' &&
    basic.result === 'contradicted'
  ) {
    result = 'fail';
    reason = 'Basic documented successful-response contract was contradicted.';
  } else if (
    execution?.expectedAcceptance == null &&
    acceptance.result === 'rejected'
  ) {
    result = 'fail';
  } else if (
    execution?.expectedAcceptance &&
    expectation.result !== 'confirmed'
  ) {
    result = 'indeterminate';
  }

  return {
    execution: executionResult,
    acceptance,
    basicContract: basic,
    expectation,
    result,
    reason,
  };
}
