import {
  routeShape,
  type OperationSupport,
} from '../evidence/operation-sets.js';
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
  membership: ReferenceMembership;
  /** Reference sources that could not be examined, when membership is unknown. */
  unexaminedReferenceSourceIds?: string[];
  supportingSourceIds: string[];
  evidenceIds: string[];
}

/**
 * Whether an operation is in the reference set. It is inside when an examined reference identifies
 * it, outside when every reference was examined and none does, and unknown when no examined reference
 * identifies it but some reference could not be examined.
 */
export type ReferenceMembership =
  'inside-reference-set' | 'outside-reference-set' | 'membership-unknown';

/**
 * Applies the single configured operation-existence policy. Several reference sources form a
 * union: support from any one of them puts an operation inside the reference set. Absence counts
 * only for references that were examined; `examined` defaults to every reference source.
 */
export function operationExistenceDecisions(
  policies: readonly ConfiguredOperationExistencePolicy[] | undefined,
  operationIds: readonly string[],
  support: readonly OperationSupport[],
  examined?: readonly string[],
): AppliedOperationExistencePolicy[] {
  const policy = policies?.[0];
  if (!policy) return [];
  const referenceSourceIds = [...new Set(policy.referenceSources)].sort();
  const references = new Set(referenceSourceIds);
  const examinedSet = new Set(examined ?? referenceSourceIds);
  const unexamined = referenceSourceIds.filter(
    (sourceId) => !examinedSet.has(sourceId),
  );
  const supportByOperation = new Map(
    support.map((entry) => [entry.operationId, entry] as const),
  );
  // Membership uses the same route identity as operation-set differences, so a reference that
  // documents `GET /orders/{id}` covers an observed `GET /orders/{orderId}`.
  const shapeKey = (operationId: string): string => {
    const shape = routeShape(operationId);
    return shape ? `${shape.method} ${shape.route}` : operationId;
  };
  const referenceShapes = new Set(
    support
      .filter((entry) =>
        entry.sourceIds.some((sourceId) => references.has(sourceId)),
      )
      .map((entry) => shapeKey(entry.operationId)),
  );
  return [...new Set(operationIds)].sort().map((operationId) => {
    const operation = supportByOperation.get(operationId);
    const supportingSourceIds = [...(operation?.sourceIds ?? [])].sort();
    const inside = referenceShapes.has(shapeKey(operationId));
    const membership: ReferenceMembership = inside
      ? 'inside-reference-set'
      : unexamined.length
        ? 'membership-unknown'
        : 'outside-reference-set';
    return {
      operationId,
      ruleId: `config:${policy.id}`,
      referenceSourceIds,
      disposition: policy.outsideReferenceSources,
      membership,
      ...(membership === 'membership-unknown'
        ? { unexaminedReferenceSourceIds: unexamined }
        : {}),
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
    !decision ||
    decision.membership === 'inside-reference-set' ||
    decision.disposition !== 'do-not-plan'
  )
    return contract;
  // A strict policy also withholds an operation whose membership is unknown, and says why.
  return {
    ...contract,
    planningBlock:
      decision.membership === 'membership-unknown'
        ? {
            code: 'REFERENCE_SOURCES_UNEXAMINED',
            reason: `No examined reference source configured by ${decision.ruleId} identifies ${decision.operationId}, and ${(decision.unexaminedReferenceSourceIds ?? []).join(', ')} could not be examined in this run, so its membership is unknown; it remains listed, but no request was planned.`,
            identifiedBy: decision.supportingSourceIds,
          }
        : {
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
