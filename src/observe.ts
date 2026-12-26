import { primitiveType, stableStringify, truncate } from './util.js';
import { arrayItemPath, joinPath } from './path-model.js';
import { evaluateExecution } from './contract-result.js';
import type {
  DocumentedResponseSample,
  DocumentationContract,
  Execution,
  JsonValue,
  OptionalJsonValue,
  ResponseField,
  ResponseShape,
  ShapeField,
} from './types.js';

interface ShapeAccumulator {
  path: string;
  types: Set<string>;
  examples: JsonValue[];
  _exampleKeys: Set<string>;
  observedIn: number;
}

function addExample(entry: ShapeAccumulator, value: OptionalJsonValue): void {
  if (value && typeof value === 'object') return;
  const key = stableStringify(value);
  if (!entry._exampleKeys.has(key) && entry.examples.length < 5) {
    entry._exampleKeys.add(key);
    entry.examples.push(value);
  }
}

/** Types by path, as the API sent them, of the values redaction replaced with a marker string. */
export function maskedValueTypes(
  original: OptionalJsonValue,
  redacted: OptionalJsonValue,
): Record<string, string[]> {
  const types = new Map<string, Set<string>>();
  const visit = (
    before: OptionalJsonValue,
    after: OptionalJsonValue,
    path: string,
  ): void => {
    if (typeof after === 'string') {
      if (typeof before === 'string') return;
      const known = types.get(path || '$') ?? new Set<string>();
      types.set(path || '$', known.add(primitiveType(before)));
    } else if (Array.isArray(before) && Array.isArray(after)) {
      before.forEach((item, index) =>
        visit(item, after[index], arrayItemPath(path)),
      );
    } else if (before && after && typeof before === 'object') {
      // Redaction keeps the order of properties and may only rename a key that is itself a secret.
      const children = Object.values(before);
      Object.entries(after).forEach(([name, child], index) =>
        visit(children[index], child, path ? joinPath(path, name) : name),
      );
    }
  };
  visit(original, redacted, '');
  return Object.fromEntries(
    [...types].map(([path, names]) => [path, [...names].sort()]),
  );
}

function walk(
  value: OptionalJsonValue,
  path: string,
  fields: Map<string, ShapeAccumulator>,
  seenInExecution: Set<string>,
  maskedTypes: Record<string, string[]> = {},
): void {
  const key = path || '$';
  const types =
    value === '[REDACTED]' && maskedTypes[key]
      ? maskedTypes[key]
      : [primitiveType(value)];
  if (!fields.has(key)) {
    fields.set(key, {
      path: key,
      types: new Set(),
      examples: [],
      _exampleKeys: new Set(),
      observedIn: 0,
    });
  }
  const entry = fields.get(key);
  for (const type of types) entry.types.add(type);
  addExample(entry, value);
  seenInExecution.add(key);

  if (Array.isArray(value)) {
    for (const item of value)
      walk(
        item,
        arrayItemPath(key === '$' ? '' : key),
        fields,
        seenInExecution,
        maskedTypes,
      );
    return;
  }
  if (value && typeof value === 'object') {
    for (const [name, child] of Object.entries(value)) {
      walk(
        child,
        key === '$' ? name : joinPath(key, name),
        fields,
        seenInExecution,
        maskedTypes,
      );
    }
  }
}

function finalize(
  fields: Map<string, ShapeAccumulator>,
  total: number,
): ShapeField[] {
  return [...fields.values()]
    .map((entry) => ({
      path: entry.path,
      types: [...entry.types].sort(),
      observedIn: entry.observedIn,
      totalExecutions: total,
      presenceRatio: total ? entry.observedIn / total : 0,
      examples: entry.examples.map((x) =>
        typeof x === 'string' ? truncate(x, 200) : x,
      ),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

function isAcceptedExecution(
  execution: Execution,
  contract?: DocumentationContract,
): boolean {
  const validation =
    execution.validation ?? evaluateExecution(contract, execution);
  return (
    validation.execution?.result === 'completed' &&
    validation.acceptance?.result === 'accepted' &&
    execution.response?.json !== undefined
  );
}

export function aggregateObservedShape(
  executions: Array<Pick<Execution, 'response'> & Partial<Execution>>,
  contract?: DocumentationContract,
): ResponseShape {
  const valid = executions.filter((e) => isAcceptedExecution(e, contract));
  const fields = new Map<string, ShapeAccumulator>();
  const perExecution: Record<string, string[]> = {};

  for (const execution of valid) {
    const seen = new Set<string>();
    walk(
      execution.response.json,
      '',
      fields,
      seen,
      execution.responseObservations?.maskedTypes as Record<string, string[]>,
    );
    for (const path of seen) fields.get(path).observedIn += 1;
    perExecution[execution.id ?? 'unknown'] = [...seen].sort();
  }

  return {
    successfulJsonExecutions: valid.length,
    fields: finalize(fields, valid.length),
    perExecution,
  };
}

export function aggregateDocumentedResponseShape(
  sampleResponses: DocumentedResponseSample[],
  documentedResponseFields: ResponseField[] = [],
  sourceCompleteness?: DocumentationContract['sourceCompleteness'],
): ResponseShape {
  const candidates = sampleResponses.filter((r) => r.likelyResponse);
  const samples = candidates.length ? candidates : sampleResponses;
  const fields = new Map<string, ShapeAccumulator>();

  for (const sample of samples) {
    const seen = new Set<string>();
    walk(sample.value, '', fields, seen);
    for (const path of seen) fields.get(path).observedIn += 1;
  }

  // Explicit field definitions outrank examples. Once they are declared complete, examples only
  // supplement them (kept as exampleFields so disagreements can be surfaced) and never replace them.
  const fieldsAreComplete =
    sourceCompleteness?.responses?.status === 'complete';
  if (
    documentedResponseFields.length &&
    (!samples.length || fieldsAreComplete)
  ) {
    const explicitPaths = new Set(
      documentedResponseFields.map((field) => field.path),
    );
    return {
      sampleCount: samples.length,
      fieldDefinitionCount: documentedResponseFields.length,
      source: 'documented-response-fields',
      completeness: sourceCompleteness?.responses?.status ?? 'partial',
      exampleFields: samples.length ? finalize(fields, samples.length) : [],
      fields: documentedResponseFields
        .filter((field): field is ResponseField & { path: string } =>
          Boolean(field.path),
        )
        .flatMap((field) => {
          const shape = {
            path: field.path,
            types: field.type
              ? [...new Set([field.type, ...(field.nullable ? ['null'] : [])])]
              : [],
            observedIn: 1,
            totalExecutions: 1,
            presenceRatio: 1,
            examples: field.example === undefined ? [] : [field.example],
            pathConfidence: field.pathConfidence,
            synthetic: Boolean(field.synthetic),
          };
          return field.type === 'array' &&
            field.itemsType &&
            !explicitPaths.has(arrayItemPath(field.path))
            ? [
                shape,
                {
                  ...shape,
                  path: arrayItemPath(field.path),
                  types: [field.itemsType],
                  synthetic: true,
                  examples: [],
                },
              ]
            : [shape];
        })
        .sort((a, b) => a.path.localeCompare(b.path)),
    };
  }
  return {
    sampleCount: samples.length,
    fieldDefinitionCount: documentedResponseFields.length,
    source: samples.length ? 'documented-json-examples' : 'none',
    completeness: samples.length
      ? 'partial'
      : (sourceCompleteness?.responses?.status ?? 'unavailable'),
    fields: finalize(fields, samples.length),
  };
}

export function shapeMap(shape: ResponseShape): Map<string, ShapeField> {
  return new Map((shape.fields ?? []).map((f) => [f.path, f]));
}

export function fieldPathSet(shape: ResponseShape): Set<string> {
  return new Set((shape.fields ?? []).map((f) => f.path));
}
