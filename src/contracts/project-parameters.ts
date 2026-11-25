import type { ClaimGroup } from '../evidence/claim-groups.js';
import { canonicalJson } from '../evidence/identity.js';
import type { ReconciliationResolution } from '../reconciliation/planning.js';
import type { JsonValue, ParameterContract } from '../types.js';
import { settleUnknownLocation } from './located-settlement.js';
import type { ContractParameter, ParameterLocation } from './model.js';

const LOCATIONS = new Set<ParameterLocation>([
  'path',
  'query',
  'header',
  'cookie',
  'body',
  'unknown',
]);

export interface ParameterProjectionContext {
  operation: string;
  groups: ReadonlyMap<string, ClaimGroup>;
  resolutions: readonly ReconciliationResolution[];
  resolutionBySubject: ReadonlyMap<string, ReconciliationResolution>;
  /** Subjects the projection has a slot for; a settled row adds the located facts it carries. */
  materialized: Set<string>;
  projectedValue: <T extends JsonValue>(
    subjectId: string,
    value: T | undefined,
  ) => T | undefined;
  parameterEvidence: (location: string, name: string) => string[];
}

type Settle = (base: string, name: string) => ParameterLocation | undefined;

/** Reads one property of a row; a settled row falls back to, or agrees with, the located facts. */
function rowValue(
  context: ParameterProjectionContext,
  base: string,
  locatedBase: string | undefined,
) {
  return <T extends JsonValue>(
    property: string,
    ownValue: T | undefined,
  ): T | undefined => {
    const own = context.projectedValue(`${base}:${property}`, ownValue);
    const subjectId = locatedBase && `${locatedBase}:${property}`;
    const located = subjectId
      ? context.resolutionBySubject.get(subjectId)
      : undefined;
    if (!subjectId || located?.status !== 'selected') return own;
    // A located fact that contradicts this source is left out, so its group stays unresolved.
    if (
      own !== undefined &&
      canonicalJson(own) !== canonicalJson(located.selectedValue)
    )
      return own;
    context.materialized.add(subjectId);
    return own ?? (located.selectedValue as T);
  };
}

function projectRow(
  parameter: ParameterContract,
  context: ParameterProjectionContext,
  settle: Settle,
): ContractParameter {
  const { operation, materialized } = context;
  const ownLocation = LOCATIONS.has(parameter.location as ParameterLocation)
    ? (parameter.location as ParameterLocation)
    : 'unknown';
  const base = `${operation}#parameter:${ownLocation}:${parameter.name}`;
  materialized.add(`${base}:name`);
  const selected =
    context.projectedValue(`${base}:location`, ownLocation) ?? 'unknown';
  const settled =
    selected === 'unknown' ? settle(base, parameter.name) : undefined;
  const locatedBase = settled
    ? `${operation}#parameter:${settled}:${parameter.name}`
    : undefined;
  if (locatedBase) {
    materialized.add(`${locatedBase}:location`);
    materialized.add(`${locatedBase}:name`);
  }
  const value = rowValue(context, base, locatedBase);
  return {
    name: parameter.name,
    location: settled ?? selected,
    type: value('type', parameter.type),
    itemsType: parameter.itemsType,
    required: value('required', parameter.required),
    description: value('description', parameter.description),
    example: value('example', parameter.example),
    default: value('default', parameter.default),
    minimum: value('minimum', parameter.min),
    maximum: value('maximum', parameter.max),
    enum: value(
      'enum',
      parameter.allowedValues
        ? structuredClone(parameter.allowedValues)
        : undefined,
    ),
    format: value('format', parameter.format),
    nullable: value('nullable', parameter.nullable),
    evidenceIds: settled
      ? [
          ...new Set([
            ...context.parameterEvidence(ownLocation, parameter.name),
            ...context.parameterEvidence(settled, parameter.name),
          ]),
        ].sort()
      : context.parameterEvidence(selected, parameter.name),
  };
}

/**
 * One row per `(location, name)`: the identity a parameter's evidence subjects and an OpenAPI
 * operation both use. Rows can converge on one identity, as when an unknown location is settled to
 * the location another row already states; they become one row, at the first one's position, with
 * every row's evidence. A property takes the first stated value in document order. Sources that
 * contradict each other stay visible as an unresolved claim group in the reconciliation basis.
 * Rows whose location is still `unknown` are not merged, because their identity is not known.
 */
function oneRowPerIdentity(rows: ContractParameter[]): ContractParameter[] {
  const merged: ContractParameter[] = [];
  const byIdentity = new Map<string, ContractParameter>();
  for (const row of rows) {
    const identity =
      row.location === 'unknown' ? undefined : `${row.location}:${row.name}`;
    const existing = identity ? byIdentity.get(identity) : undefined;
    if (!existing) {
      merged.push(row);
      if (identity) byIdentity.set(identity, row);
      continue;
    }
    for (const [key, value] of Object.entries(row) as Array<
      [keyof ContractParameter, unknown]
    >)
      if (existing[key] === undefined && value !== undefined)
        (existing as unknown as Record<string, unknown>)[key] = value;
    existing.evidenceIds = [
      ...new Set([...existing.evidenceIds, ...row.evidenceIds]),
    ].sort();
  }
  return merged;
}

/**
 * Projects documented parameters. A row whose location is unknown takes the one location that
 * every located claim for the same operation and name states (see `settleUnknownLocation`), and
 * carries those claims' other facts where its own source is silent or agrees.
 */
export function projectParameters(
  documented: readonly ParameterContract[],
  context: ParameterProjectionContext,
): {
  parameters: ContractParameter[];
  /** The basis entry for an unknown location that other evidence settled or disputed. */
  locationBasis: (
    subjectId: string,
    resolution: ReconciliationResolution,
  ) => ReconciliationResolution | undefined;
} {
  const settledBasis = new Map<string, ReconciliationResolution>();
  const disputedBasis = new Map<string, string>();
  const settle: Settle = (base, name) => {
    const subjectId = `${base}:location`;
    const result = settleUnknownLocation(
      context.operation,
      name,
      context.groups,
      context.resolutions,
      context.resolutionBySubject.get(subjectId),
    );
    if (result.kind === 'settled' && result.resolution)
      settledBasis.set(subjectId, result.resolution);
    if (result.kind === 'disputed') disputedBasis.set(subjectId, result.reason);
    return result.kind === 'settled' ? result.location : undefined;
  };
  return {
    parameters: oneRowPerIdentity(
      documented.map((parameter) => projectRow(parameter, context, settle)),
    ),
    locationBasis: (subjectId, resolution) => {
      const settled = settledBasis.get(subjectId);
      if (settled) return structuredClone(settled);
      const disputed = disputedBasis.get(subjectId);
      return disputed && resolution.status === 'unresolved'
        ? {
            ...structuredClone(resolution),
            reason: `${resolution.reason} ${disputed}`,
          }
        : undefined;
    },
  };
}
