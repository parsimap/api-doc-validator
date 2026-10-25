import type { JsonValue } from '../types.js';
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
  return canonicalJson(JSON.parse(JSON.stringify(left))) === canonicalJson(JSON.parse(JSON.stringify(right)));
}

export function buildClaimGroups(items: readonly EvidenceItem[]): ClaimGroup[] {
  const bySubject = new Map<string, EvidenceItem[]>();
  for (const item of items) {
    const group = bySubject.get(item.subject.id) ?? [];
    if (group.length && !sameSubject(group[0].subject, item.subject)) throw new Error(`Subject ID ${item.subject.id} has incompatible definitions`);
    group.push(item);
    bySubject.set(item.subject.id, group);
  }

  return [...bySubject.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([subjectId, groupItems]) => {
    const sortedItems = [...groupItems].sort((a, b) => a.id.localeCompare(b.id));
    const byValue = new Map<string, ClaimValue>();
    for (const item of sortedItems) {
      const key = item.value === undefined ? '__undefined__' : canonicalJson(item.value);
      const entry = byValue.get(key) ?? { value: item.value, evidenceIds: [] };
      entry.evidenceIds.push(item.id);
      byValue.set(key, entry);
    }
    const values = [...byValue.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([, value]) => value);
    const hasUnresolved = sortedItems.some((item) => item.state === 'unresolved' || item.value === undefined);
    const hasContradiction = sortedItems.some((item) => item.state === 'contradicts');
    const concreteValues = values.filter((entry) => entry.value !== undefined);
    const status: ClaimGroupStatus = hasContradiction || concreteValues.length > 1
      ? 'conflict'
      : (hasUnresolved || concreteValues.length === 0 ? 'unresolved' : 'agreement');
    return {
      schemaVersion: CLAIM_GROUP_SCHEMA_VERSION,
      id: stableId('claim-group', subjectId),
      subject: structuredClone(sortedItems[0].subject),
      status,
      evidenceIds: sortedItems.map((item) => item.id),
      values,
      modalities: [...new Set(sortedItems.map((item) => item.modality))].sort(),
    };
  });
}

export function findSourceConflicts(groups: readonly ClaimGroup[]): SourceConflict[] {
  return groups.filter((group) => group.status === 'conflict').map((group) => ({
    schemaVersion: SOURCE_CONFLICT_SCHEMA_VERSION,
    id: stableId('source-conflict', group.id),
    claimGroupId: group.id,
    subjectId: group.subject.id,
    evidenceIds: [...group.evidenceIds],
    values: structuredClone(group.values),
  }));
}
