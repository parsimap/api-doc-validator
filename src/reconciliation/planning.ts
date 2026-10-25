import type { JsonValue } from '../types.js';
import type { ClaimGroup } from '../evidence/claim-groups.js';
import type { OperationCandidate } from '../evidence/model.js';
import type { EvidenceItem } from '../evidence/model.js';
import { projectEndpointContract } from '../contracts/project.js';
import { assertValidEndpointContract } from '../contracts/validate.js';
import type { EndpointContractProjection } from '../contracts/model.js';
import { canonicalJson } from '../evidence/identity.js';

export const PLANNING_CONTRACT_SCHEMA_VERSION = '2.0.0' as const;

export interface ReconciliationResolution {
  ruleId: string;
  claimGroupId: string;
  status: 'selected' | 'unresolved';
  selectedValue?: JsonValue;
  evidenceIds: string[];
  reason: string;
}

export interface ReconciliationPolicy {
  id: string;
  appliesTo(group: ClaimGroup): boolean;
  resolve(group: ClaimGroup): ReconciliationResolution;
}

export interface PlanningContractProjection {
  schemaVersion: typeof PLANNING_CONTRACT_SCHEMA_VERSION;
  stage: 'planning';
  operationId: string;
  executable: boolean;
  contract: EndpointContractProjection;
  sourceEvidenceIds: string[];
  reconciliationBasis: ReconciliationResolution[];
  unresolvedClaimGroupIds: string[];
}

export const exactAgreementPolicy: ReconciliationPolicy = {
  id: 'core:exact-agreement',
  appliesTo: () => true,
  resolve(group) {
    const selected = group.status === 'agreement' && group.values.length === 1 && group.values[0].value !== undefined;
    return {
      ruleId: this.id,
      claimGroupId: group.id,
      status: selected ? 'selected' : 'unresolved',
      selectedValue: selected ? structuredClone(group.values[0].value) : undefined,
      evidenceIds: [...group.evidenceIds],
      reason: selected ? 'All evidence for this subject has the same value.' : 'Evidence is conflicting or incomplete; no value was selected.',
    };
  },
};

export function resolveConfiguredOverride(
  group: ClaimGroup,
  evidenceById: ReadonlyMap<string, EvidenceItem>,
): ReconciliationResolution | undefined {
  const configured = group.evidenceIds
    .map((id) => evidenceById.get(id))
    .filter((item): item is EvidenceItem => Boolean(item) && item.provenance.provider === 'configured-override' && item.value !== undefined);
  if (!configured.length) return undefined;
  const distinct = new Map(configured.map((item) => [canonicalJson(item.value), item]));
  if (distinct.size === 1) {
    const selected = [...distinct.values()][0];
    return {
      ruleId: 'core:configured-override',
      claimGroupId: group.id,
      status: 'selected',
      selectedValue: structuredClone(selected.value),
      evidenceIds: [...group.evidenceIds],
      reason: 'An explicit configured override selected the value for this subject.',
    };
  }
  return {
    ruleId: 'core:conflicting-configured-overrides',
    claimGroupId: group.id,
    status: 'unresolved',
    evidenceIds: [...group.evidenceIds],
    reason: 'Configured overrides selected incompatible values for this subject.',
  };
}

/**
 * Planning precedence: an explicit configured override, then a configured subject policy, then
 * exact agreement. None of these consult source configuration order.
 */
export function configuredOverridePolicy(
  evidence: readonly EvidenceItem[],
  configured: (group: ClaimGroup) => ReconciliationResolution | undefined = () => undefined,
): ReconciliationPolicy {
  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  return {
    id: 'core:configured-override-or-exact-agreement',
    appliesTo: () => true,
    resolve(group) {
      return resolveConfiguredOverride(group, evidenceById) ?? configured(group) ?? exactAgreementPolicy.resolve(group);
    },
  };
}

export function projectPlanningContract(
  candidate: OperationCandidate,
  groups: readonly ClaimGroup[],
  policies: readonly ReconciliationPolicy[] = [exactAgreementPolicy],
  evidence: readonly EvidenceItem[] = [],
): PlanningContractProjection {
  const relevantGroups = groups.filter((group) => group.subject.operationId === candidate.id);
  const basis = relevantGroups.map((group) => {
    const matching = policies.filter((policy) => policy.appliesTo(group));
    if (matching.length !== 1) {
      return {
        ruleId: matching.length ? 'core:ambiguous-policy' : 'core:no-policy',
        claimGroupId: group.id,
        status: 'unresolved' as const,
        evidenceIds: [...group.evidenceIds],
        reason: matching.length ? 'Multiple reconciliation policies matched this subject.' : 'No reconciliation policy matched this subject.',
      };
    }
    return matching[0].resolve(group);
  });
  const unresolvedClaimGroupIds = basis.filter((resolution) => resolution.status === 'unresolved').map((resolution) => resolution.claimGroupId);
  const contract = projectEndpointContract(candidate, groups, basis, 'planning', evidence);
  assertValidEndpointContract(contract, new Set(evidence.length ? evidence.map((item) => item.id) : contract.sourceEvidenceIds));
  return {
    schemaVersion: PLANNING_CONTRACT_SCHEMA_VERSION,
    stage: 'planning',
    operationId: candidate.id,
    executable: relevantGroups.length > 0 && unresolvedClaimGroupIds.length === 0,
    contract,
    sourceEvidenceIds: [...candidate.sourceEvidenceIds],
    reconciliationBasis: basis,
    unresolvedClaimGroupIds,
  };
}
