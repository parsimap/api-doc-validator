import { canonicalJson } from '../evidence/identity.js';
import type { ClaimGroup } from '../evidence/claim-groups.js';
import type { EvidenceItem, OperationCandidate } from '../evidence/model.js';
import { projectEndpointContract } from '../contracts/project.js';
import { assertValidEndpointContract } from '../contracts/validate.js';
import type { EndpointContractProjection } from '../contracts/model.js';
import {
  exactAgreementPolicy,
  resolveConfiguredOverride,
  type ReconciliationResolution,
} from './planning.js';

export const RESOLVED_CONTRACT_SCHEMA_VERSION = '1.0.0' as const;

export interface ResolvedContractProjection {
  schemaVersion: typeof RESOLVED_CONTRACT_SCHEMA_VERSION;
  stage: 'resolved';
  operationId: string;
  publicationCandidate: boolean;
  contract: EndpointContractProjection;
  sourceEvidenceIds: string[];
  reconciliationBasis: ReconciliationResolution[];
  unresolvedClaimGroupIds: string[];
}

type ConfiguredResolver = (
  group: ClaimGroup,
) => ReconciliationResolution | undefined;

function resolveGroup(
  group: ClaimGroup,
  evidenceById: ReadonlyMap<string, EvidenceItem>,
  configured: ConfiguredResolver,
): ReconciliationResolution {
  const decisions = group.evidenceIds
    .map((id) => evidenceById.get(id))
    .filter(
      (item): item is EvidenceItem =>
        Boolean(item) &&
        item.modality === 'decided' &&
        item.value !== undefined,
    );
  const distinctDecisions = new Map(
    decisions.map((item) => [canonicalJson(item.value), item]),
  );
  if (distinctDecisions.size === 1) {
    const decision = [...distinctDecisions.values()][0];
    return {
      ruleId: 'core:human-decision',
      claimGroupId: group.id,
      status: 'selected',
      selectedValue: structuredClone(decision.value),
      evidenceIds: [...group.evidenceIds],
      reason: 'A single explicit human decision selected the candidate value.',
    };
  }
  if (distinctDecisions.size > 1) {
    return {
      ruleId: 'core:conflicting-human-decisions',
      claimGroupId: group.id,
      status: 'unresolved',
      evidenceIds: [...group.evidenceIds],
      reason: 'Multiple human decisions selected incompatible values.',
    };
  }
  return (
    resolveConfiguredOverride(group, evidenceById) ??
    configured(group) ??
    exactAgreementPolicy.resolve(group)
  );
}

export function projectResolvedContract(
  candidate: OperationCandidate,
  groups: readonly ClaimGroup[],
  evidence: readonly EvidenceItem[],
  configured: ConfiguredResolver = () => undefined,
): ResolvedContractProjection {
  const relevantGroups = groups.filter(
    (group) => group.subject.operationId === candidate.id,
  );
  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  // Resolved precedence: human decision, configured override, configured subject policy, exact agreement.
  const basis = relevantGroups.map((group) =>
    resolveGroup(group, evidenceById, configured),
  );
  const contract = projectEndpointContract(
    candidate,
    groups,
    basis,
    'resolved',
    evidence,
  );
  assertValidEndpointContract(
    contract,
    new Set(evidence.map((item) => item.id)),
  );
  return {
    schemaVersion: RESOLVED_CONTRACT_SCHEMA_VERSION,
    stage: 'resolved',
    operationId: candidate.id,
    publicationCandidate: contract.resolutionStatus === 'resolved',
    contract,
    sourceEvidenceIds: [...contract.sourceEvidenceIds],
    reconciliationBasis: structuredClone(contract.reconciliationBasis),
    unresolvedClaimGroupIds: [...contract.unresolvedClaimGroupIds],
  };
}
