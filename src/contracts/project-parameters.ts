import type { ClaimGroup } from '../evidence/claim-groups.js';
import { canonicalJson } from '../evidence/identity.js';
import type { ReconciliationResolution } from '../reconciliation/planning.js';
import type { JsonValue, ParameterContract } from '../types.js';
import { settleUnknownLocation } from './located-settlement.js';
import type { ContractParameter, ParameterLocation } from './model.js';
import { RECORDED_LOCATIONS } from './parameter-locations.js';

const LOCATIONS = RECORDED_LOCATIONS;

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

/** The evidence-subject base each projected row reads its own values from. */
const rowBases = new WeakMap<ContractParameter, string>();

/** Row properties that a parameter's claim groups decide, by the subject property that holds them. */
const RECONCILED_PROPERTIES: ReadonlyArray<[keyof ContractParameter, string]> =
  [
    ['type', 'type'],
    // An item type comes from the same type claim, so its disagreements are reported as `type`.
    ['itemsType', 'type'],
    ['required', 'required'],
    ['description', 'description'],
    ['example', 'example'],
    ['default', 'default'],
    ['minimum', 'minimum'],
    ['maximum', 'maximum'],
    ['enum', 'enum'],
    ['format', 'format'],
    ['nullable', 'nullable'],
  ];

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
  const row: ContractParameter = {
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
  rowBases.set(row, base);
  return row;
}

/**
 * One row per `(location, name)`: the identity a parameter's evidence subjects and an OpenAPI
 * operation both use. Rows can converge on one identity, as when an unknown location is settled to
 * the location another row already states; they become one row, at the first one's position, with
 * every row's evidence. A property one row states and the other omits is kept. A property the rows
 * state differently is a disagreement between their sources: it is left out of the row, and both
 * rows' subjects for it are reported in `contradicted`, so the basis records them as unresolved
 * and the contract needs review. Rows whose location is still `unknown` are not merged, because
 * their identity is not known.
 */
function oneRowPerIdentity(
  rows: ContractParameter[],
  contradicted: Map<string, string>,
): ContractParameter[] {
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
    const target = existing as unknown as Record<string, unknown>;
    for (const [key, property] of RECONCILED_PROPERTIES) {
      const mine = existing[key];
      const theirs = row[key];
      if (theirs === undefined) continue;
      if (mine === undefined && !contradicted.has(`${identity}:${property}`)) {
        target[key] = theirs;
        continue;
      }
      if (
        mine !== undefined &&
        canonicalJson(mine as JsonValue) === canonicalJson(theirs as JsonValue)
      )
        continue;
      const reason = `Parameter ${identity} converges from several documented rows that state different ${property} values, so neither value was applied.`;
      contradicted.set(`${identity}:${property}`, reason);
      for (const base of [rowBases.get(existing), rowBases.get(row)])
        if (base) contradicted.set(`${base}:${property}`, reason);
      target[key] = undefined;
    }
    // The item type is part of the type: when either disagrees, neither part is applied.
    if (contradicted.has(`${identity}:type`)) {
      existing.type = undefined;
      existing.itemsType = undefined;
    }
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
  const contradicted = new Map<string, string>();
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
      contradicted,
    ),
    locationBasis: (subjectId, resolution) => {
      const contradiction = contradicted.get(subjectId);
      if (contradiction)
        return {
          ruleId: resolution.ruleId,
          claimGroupId: resolution.claimGroupId,
          status: 'unresolved',
          evidenceIds: [...resolution.evidenceIds],
          reason: contradiction,
        };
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
