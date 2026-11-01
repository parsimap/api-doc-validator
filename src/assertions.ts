import { primitiveType, stableStringify, unique } from './util.js';
import { pathSegments } from './path-model.js';
import type {
  Execution,
  OptionalJsonValue,
  SemanticAssertion,
} from './types.js';

function resolveValues(
  root: OptionalJsonValue,
  path?: string,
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

function scalarCompare(
  values: OptionalJsonValue[],
  expected: OptionalJsonValue,
  predicate: (value: OptionalJsonValue, expected: OptionalJsonValue) => boolean,
): boolean {
  if (!values.length) return false;
  return values.every((value) => predicate(value, expected));
}

function observationSummary(values: OptionalJsonValue[]) {
  const observedTypes = unique(values.map((value) => primitiveType(value)));
  const arrayLengths = unique(
    values.filter(Array.isArray).map((value) => value.length),
  );
  const observedValues: OptionalJsonValue[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (value !== null && typeof value === 'object') continue;
    const key = stableStringify(value);
    if (seen.has(key)) continue;
    seen.add(key);
    observedValues.push(value);
    if (observedValues.length >= 5) break;
  }
  return {
    matchCount: values.length,
    observedTypes,
    ...(arrayLengths.length ? { arrayLengths } : {}),
    ...(observedValues.length ? { observedValues } : {}),
  };
}

export function evaluateAssertion(
  assertion: SemanticAssertion,
  json: OptionalJsonValue,
) {
  const operation =
    assertion.operation ?? Object.keys(assertion).find((key) => key !== 'path');
  const nested = operation
    ? (assertion as { [key: string]: OptionalJsonValue })[operation]
    : undefined;
  const nestedRecord =
    nested && typeof nested === 'object'
      ? (nested as { path?: string; value?: OptionalJsonValue })
      : undefined;
  const path = assertion.path ?? nestedRecord?.path;
  const expected = assertion.value ?? nestedRecord?.value ?? nested;
  const values = resolveValues(json, path);
  let confirmed = false;

  switch (operation) {
    case 'fieldAbsent':
      confirmed = values.length === 0;
      break;
    case 'fieldPresent':
      confirmed = values.length > 0;
      break;
    case 'equals':
      confirmed = scalarCompare(
        values,
        expected,
        (a, b) => stableStringify(a) === stableStringify(b),
      );
      break;
    case 'notEquals':
      confirmed =
        values.length > 0 &&
        values.every(
          (value) => stableStringify(value) !== stableStringify(expected),
        );
      break;
    case 'typeEquals':
      confirmed =
        values.length > 0 &&
        values.every((value) => primitiveType(value) === expected);
      break;
    case 'valueIn': {
      const allowed = Array.isArray(expected) ? expected : [expected];
      confirmed =
        values.length > 0 &&
        values.every((value) =>
          allowed.some((x) => stableStringify(x) === stableStringify(value)),
        );
      break;
    }
    case 'valueNotIn': {
      const disallowed = Array.isArray(expected) ? expected : [expected];
      confirmed =
        values.length > 0 &&
        values.every(
          (value) =>
            !disallowed.some(
              (x) => stableStringify(x) === stableStringify(value),
            ),
        );
      break;
    }
    case 'arrayLengthEquals':
      confirmed =
        values.length > 0 &&
        values.every(
          (value) => Array.isArray(value) && value.length === Number(expected),
        );
      break;
    case 'arrayMinLength':
      confirmed =
        values.length > 0 &&
        values.every(
          (value) => Array.isArray(value) && value.length >= Number(expected),
        );
      break;
    case 'arrayMaxLength':
      confirmed =
        values.length > 0 &&
        values.every(
          (value) => Array.isArray(value) && value.length <= Number(expected),
        );
      break;
    default:
      return {
        result: 'unsupported',
        operation,
        path,
        ...observationSummary(values),
      };
  }

  return {
    result: confirmed ? 'confirmed' : 'contradicted',
    operation,
    path,
    expected,
    ...observationSummary(values),
  };
}

function requestParameterValue(
  execution: Execution,
  parameter: string,
): string | null | undefined {
  try {
    const url = new URL(execution?.request?.url);
    if (url.searchParams.has(parameter)) return url.searchParams.get(parameter);
  } catch {
    /* an unparseable request cannot satisfy a parameter condition */
  }
  return undefined;
}

function conditionMatches(
  condition: SemanticAssertion['when'],
  execution: Execution,
): boolean {
  if (!condition?.parameter) return true;
  const actual = requestParameterValue(execution, condition.parameter);
  if (actual === undefined) return false;
  if ('equals' in condition) return String(actual) === String(condition.equals);
  if ('notEquals' in condition)
    return String(actual) !== String(condition.notEquals);
  return false;
}

function summarizeAssertions(assertions: Array<{ result?: string }>): string {
  if (!assertions.length) return 'not-tested';
  if (assertions.some((item) => item.result === 'contradicted'))
    return 'contradicted';
  if (assertions.every((item) => item.result === 'confirmed'))
    return 'confirmed';
  return 'partial';
}

export function evaluateApplicableAssertions(
  assertions: SemanticAssertion[] = [],
  execution: Execution,
) {
  const acceptance = execution?.validation?.acceptance?.result;
  if (acceptance !== 'accepted') {
    return {
      result: 'skipped',
      reason:
        'Success-response semantic assertions are evaluated only for accepted requests.',
      assertions: [] as ReturnType<typeof evaluateAssertion>[],
    };
  }
  if (execution?.response?.json === undefined) {
    return {
      result: 'skipped',
      reason:
        'No parsed JSON response was available for semantic assertion evaluation.',
      assertions: [] as ReturnType<typeof evaluateAssertion>[],
    };
  }

  const applicable = assertions.filter((item) =>
    conditionMatches(item.when, execution),
  );
  if (!applicable.length) {
    return {
      result: 'not-tested',
      reason: 'No machine-readable semantic assertion applies to this request.',
      assertions: [] as ReturnType<typeof evaluateAssertion>[],
    };
  }

  const evaluated = applicable.map((item) => ({
    id: item.id,
    source: item.source,
    when: item.when,
    assertion: item.assert,
    ...evaluateAssertion(
      item.assert ?? item,
      execution.response.json as OptionalJsonValue,
    ),
  }));

  return {
    result: summarizeAssertions(evaluated),
    assertions: evaluated,
  };
}
