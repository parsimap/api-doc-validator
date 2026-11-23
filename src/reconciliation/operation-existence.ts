import type { OperationSupport } from '../evidence/operation-sets.js';
import { stableId } from '../evidence/identity.js';
import type { DocumentationContract } from '../contracts/documentation-contract.js';
import type { Finding } from '../evaluation/model.js';

export type OperationExistenceDisposition = 'list' | 'do-not-plan' | 'finding';

export interface ConfiguredOperationExistencePolicy {
  id: string;
  referenceSources: string[];
  outsideReferenceSources: OperationExistenceDisposition;
}

export interface AppliedOperationExistencePolicy {
  operationId: string;
  ruleId: `config:${string}`;
  referenceSourceIds: string[];
  disposition: OperationExistenceDisposition;
  membership: 'inside-reference-set' | 'outside-reference-set';
  supportingSourceIds: string[];
  evidenceIds: string[];
}

/**
 * Applies the single configured operation-existence policy. Several reference sources form a
 * union: support from any one of them puts an operation inside the reference set.
 */
export function operationExistenceDecisions(
  policies: readonly ConfiguredOperationExistencePolicy[] | undefined,
  operationIds: readonly string[],
  support: readonly OperationSupport[],
): AppliedOperationExistencePolicy[] {
  const policy = policies?.[0];
  if (!policy) return [];
  const referenceSourceIds = [...new Set(policy.referenceSources)].sort();
  const references = new Set(referenceSourceIds);
  const supportByOperation = new Map(
    support.map((entry) => [entry.operationId, entry] as const),
  );
  return [...new Set(operationIds)].sort().map((operationId) => {
    const operation = supportByOperation.get(operationId);
    const supportingSourceIds = [...(operation?.sourceIds ?? [])].sort();
    const inside = supportingSourceIds.some((sourceId) =>
      references.has(sourceId),
    );
    return {
      operationId,
      ruleId: `config:${policy.id}`,
      referenceSourceIds,
      disposition: policy.outsideReferenceSources,
      membership: inside ? 'inside-reference-set' : 'outside-reference-set',
      supportingSourceIds,
      evidenceIds: [...(operation?.evidenceIds ?? [])].sort(),
    };
  });
}

/** Adds the policy planning block without hiding the operation or its original evidence. */
export function applyOperationExistencePlanningPolicy(
  contract: DocumentationContract,
  decision: AppliedOperationExistencePolicy | undefined,
): DocumentationContract {
  if (
    decision?.membership !== 'outside-reference-set' ||
    decision.disposition !== 'do-not-plan'
  )
    return contract;
  return {
    ...contract,
    planningBlock: {
      code: 'OUTSIDE_REFERENCE_SOURCES',
      reason: `${decision.operationId} is not identified by any reference source configured by ${decision.ruleId}; it remains listed, but no request was planned.`,
      identifiedBy: decision.supportingSourceIds,
    },
  };
}

/** Derives the configured finding while leaving operation-set conflicts untouched. */
export function operationExistenceFinding(
  decision: AppliedOperationExistencePolicy | undefined,
): Finding | undefined {
  if (
    decision?.membership !== 'outside-reference-set' ||
    decision.disposition !== 'finding'
  )
    return undefined;
  return {
    id: stableId('operation-existence', {
      operationId: decision.operationId,
      ruleId: decision.ruleId,
    }),
    severity: 'medium',
    category: 'operation-outside-reference-sources',
    summary: `${decision.operationId} is not identified by any configured reference source.`,
    evidenceClass: 'configured-policy',
    evidence: decision.evidenceIds,
    details: {
      ruleId: decision.ruleId,
      referenceSourceIds: decision.referenceSourceIds,
      disposition: decision.disposition,
      membership: decision.membership,
      supportingSourceIds: decision.supportingSourceIds,
    },
  };
}
