import type { JsonValue } from '../types.js';
import { normalizeDocumentedType } from '../value-normalization.js';
import { canonicalJson, stableId } from './identity.js';
import type { EvidenceItem, EvidenceSubject } from './model.js';

export const CLAIM_GROUP_SCHEMA_VERSION = '1.0.0' as const;
export const SOURCE_CONFLICT_SCHEMA_VERSION = '1.0.0' as const;

export type ClaimGroupStatus = 'agreement' | 'conflict' | 'unresolved';

export interface ClaimValue {
  value?: JsonValue;
  evidenceIds: string[];
}

export interface ClaimGroup {
  schemaVersion: typeof CLAIM_GROUP_SCHEMA_VERSION;
  id: string;
  subject: EvidenceSubject;
  status: ClaimGroupStatus;
  evidenceIds: string[];
  values: ClaimValue[];
  modalities: EvidenceItem['modality'][];
}

export interface SourceConflict {
  schemaVersion: typeof SOURCE_CONFLICT_SCHEMA_VERSION;
  id: string;
  claimGroupId: string;
  subjectId: string;
  evidenceIds: string[];
  values: ClaimValue[];
}

// Subjects are compared in their persisted JSON form, where absent and undefined fields are the same.
function sameSubject(left: EvidenceSubject, right: EvidenceSubject): boolean {
  return (
    canonicalJson(JSON.parse(JSON.stringify(left))) ===
    canonicalJson(JSON.parse(JSON.stringify(right)))
  );
}

const TYPED_PARAMETER_VALUES = new Set([
  'example',
  'default',
  'minimum',
  'maximum',
  'enum',
]);

function parameterKey(subject: EvidenceSubject): string {
  return `${subject.operationId}|${(subject.path ?? []).join(':')}`;
}

/** The text a JSON scalar of this type serializes to; only that exact form is read as the typed value. */
function typedScalar(value: JsonValue, type: string): JsonValue {
  if (typeof value !== 'string') return value;
  if (
    type === 'integer' &&
    /^-?(?:0|[1-9]\d*)$/.test(value) &&
    Number.isSafeInteger(Number(value))
  )
    return Number(value);
  if (
    type === 'number' &&
    value.trim() === value &&
    value !== '' &&
    String(Number(value)) === value
  )
    return Number(value);
  if (type === 'boolean' && (value === 'true' || value === 'false'))
    return value === 'true';
  return value;
}

/**
 * Parameters whose type every source declares the same way, as integer, number or boolean. Sources
 * such as Postman carry every query value as text; for these parameters a value in canonical text
 * form ("2", "true") is compared as the typed value. Conflicting or absent type declarations
 * leave values as they are, and the evidence items keep their original values.
 */
function declaredScalarTypes(
  items: readonly EvidenceItem[],
): Map<string, string> {
  const declared = new Map<string, Set<string>>();
  for (const item of items) {
    if (
      item.subject.kind !== 'operation-parameter' ||
      item.subject.property !== 'type' ||
      typeof item.value !== 'string'
    )
      continue;
    const key = parameterKey(item.subject);
    const types = declared.get(key) ?? new Set<string>();
    types.add(normalizeDocumentedType(item.value) ?? item.value);
    declared.set(key, types);
  }
  return new Map(
    [...declared].flatMap(([key, types]) => {
      const [type] = [...types];
      return types.size === 1 && ['integer', 'number', 'boolean'].includes(type)
        ? [[key, type] as const]
        : [];
    }),
  );
}

function comparableValue(
  item: EvidenceItem,
  scalarTypes: Map<string, string>,
): JsonValue | undefined {
  if (
    item.value === undefined ||
    item.subject.kind !== 'operation-parameter' ||
    !TYPED_PARAMETER_VALUES.has(item.subject.property)
  )
    return item.value;
  const type = scalarTypes.get(parameterKey(item.subject));
  if (!type) return item.value;
  return Array.isArray(item.value)
    ? item.value.map((entry) => typedScalar(entry, type))
    : typedScalar(item.value, type);
}

/** A null observation supports a nullable declaration without changing the raw evidence. */
function nullableResponseType(
  declarations: readonly EvidenceItem[],
  nullableFacts: readonly EvidenceItem[],
): JsonValue | undefined {
  const first = declarations[0];
  if (
    !first ||
    first.subject.kind !== 'operation-response-field' ||
    first.subject.property !== 'type' ||
    typeof first.value !== 'string'
  )
    return undefined;
  // Every declared source must allow null; disagreements between sources remain conflicts.
  const allowedSources = new Set(
    nullableFacts
      .filter(
        (fact) =>
          fact.modality === 'declared' &&
          fact.state === 'supports' &&
          fact.value === true,
      )
      .map((fact) => fact.source.sourceId),
  );
  return declarations.every(
    (entry) =>
      entry.value === first.value && allowedSources.has(entry.source.sourceId),
  )
    ? first.value
    : undefined;
}

export function buildClaimGroups(items: readonly EvidenceItem[]): ClaimGroup[] {
  const scalarTypes = declaredScalarTypes(items);
  const bySubject = new Map<string, EvidenceItem[]>();
  for (const item of items) {
    const group = bySubject.get(item.subject.id) ?? [];
    if (group.length && !sameSubject(group[0].subject, item.subject))
      throw new Error(
        `Subject ID ${item.subject.id} has incompatible definitions`,
      );
    group.push(item);
    bySubject.set(item.subject.id, group);
  }

  return [...bySubject.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([subjectId, groupItems]) => {
      const sortedItems = [...groupItems].sort((a, b) =>
        a.id.localeCompare(b.id),
      );
      const byValue = new Map<string, ClaimValue>();
      const nullableType = nullableResponseType(
        sortedItems.filter((item) => item.modality === 'declared'),
        bySubject.get(subjectId.replace(/:type$/, ':nullable')) ?? [],
      );
      for (const item of sortedItems) {
        const value =
          nullableType !== undefined &&
          item.modality === 'observed' &&
          item.value === 'null'
            ? nullableType
            : comparableValue(item, scalarTypes);
        const key =
          value === undefined ? '__undefined__' : canonicalJson(value);
        const entry = byValue.get(key) ?? { value, evidenceIds: [] };
        entry.evidenceIds.push(item.id);
        byValue.set(key, entry);
      }
      const values = [...byValue.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([, value]) => value);
      const hasUnresolved = sortedItems.some(
        (item) => item.state === 'unresolved' || item.value === undefined,
      );
      const hasContradiction = sortedItems.some(
        (item) => item.state === 'contradicts',
      );
      const concreteValues = values.filter(
        (entry) => entry.value !== undefined,
      );
      const status: ClaimGroupStatus =
        hasContradiction || concreteValues.length > 1
          ? 'conflict'
          : hasUnresolved || concreteValues.length === 0
            ? 'unresolved'
            : 'agreement';
      return {
        schemaVersion: CLAIM_GROUP_SCHEMA_VERSION,
        id: stableId('claim-group', subjectId),
        subject: structuredClone(sortedItems[0].subject),
        status,
        evidenceIds: sortedItems.map((item) => item.id),
        values,
        modalities: [
          ...new Set(sortedItems.map((item) => item.modality)),
        ].sort(),
      };
    });
}

export function findSourceConflicts(
  groups: readonly ClaimGroup[],
): SourceConflict[] {
  return groups
    .filter((group) => group.status === 'conflict')
    .map((group) => ({
      schemaVersion: SOURCE_CONFLICT_SCHEMA_VERSION,
      id: stableId('source-conflict', group.id),
      claimGroupId: group.id,
      subjectId: group.subject.id,
      evidenceIds: [...group.evidenceIds],
      values: structuredClone(group.values),
    }));
}
