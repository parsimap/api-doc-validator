import {
  canonicalJson,
  canonicalOperationReference,
} from '../evidence/identity.js';
import type { ClaimGroup } from '../evidence/claim-groups.js';
import type {
  EvidenceItem,
  EvidenceModality,
  SourceDescriptor,
} from '../evidence/model.js';
import { configuredSourceIdFor } from '../sources/configured.js';
import type { ConfigurationIssue } from '../configuration/model.js';
import type { ReconciliationResolution } from './planning.js';
import type { ConfiguredOperationExistencePolicy } from './operation-existence.js';

export type ReconciliationStage = 'planning' | 'resolved';

/**
 * A declarative, subject-sensitive reconciliation policy. It names the evidence it prefers for
 * matching subjects; it never ranks sources by configuration order.
 */
export interface ConfiguredReconciliationPolicy {
  id: string;
  description?: string;
  match: {
    subject?: string;
    operation?: string;
    kind?: string;
    property?: string | string[];
  };
  prefer: { sources?: string[]; modalities?: EvidenceModality[] };
  stages?: ReconciliationStage[];
}

export interface ReconciliationConfiguration {
  policies?: ConfiguredReconciliationPolicy[];
  operationExistence?: ConfiguredOperationExistencePolicy[];
}

export const CONFIGURED_RULE_PREFIX = 'config:' as const;
export const AMBIGUOUS_CONFIGURED_POLICY_RULE =
  'config:ambiguous-policy' as const;

function globPattern(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

function matches(
  policy: ConfiguredReconciliationPolicy,
  group: ClaimGroup,
): boolean {
  const subject = group.subject;
  if (
    policy.match.subject &&
    !globPattern(canonicalOperationReference(policy.match.subject)).test(
      canonicalOperationReference(subject.id),
    )
  )
    return false;
  if (
    policy.match.operation &&
    !globPattern(canonicalOperationReference(policy.match.operation)).test(
      canonicalOperationReference(subject.operationId ?? ''),
    )
  )
    return false;
  if (policy.match.kind && policy.match.kind !== subject.kind) return false;
  if (policy.match.property !== undefined) {
    const properties = Array.isArray(policy.match.property)
      ? policy.match.property
      : [policy.match.property];
    if (!properties.includes(subject.property)) return false;
  }
  return true;
}

/** Validates policies separately from provider acquisition settings. */
export function validateReconciliationConfiguration(
  configuration: ReconciliationConfiguration | undefined,
  sourceIds: readonly string[],
): ConfigurationIssue[] {
  const issues: ConfigurationIssue[] = [];
  const known = new Set(sourceIds);
  const seen = new Set<string>();
  for (const [index, policy] of (configuration?.policies ?? []).entries()) {
    const at = `reconciliation.policies.${index}`;
    if (seen.has(policy.id))
      issues.push({
        path: `${at}.id`,
        message: `Duplicate reconciliation policy ID "${policy.id}"`,
      });
    seen.add(policy.id);
    for (const [sourceIndex, sourceId] of (
      policy.prefer.sources ?? []
    ).entries()) {
      if (!known.has(sourceId)) {
        issues.push({
          path: `${at}.prefer.sources.${sourceIndex}`,
          message: `Policy prefers unknown source "${sourceId}"`,
          suggestion: `Configured sources: ${[...known].join(', ') || 'none'}`,
        });
      }
    }
    if (
      new Set(policy.prefer.sources ?? []).size !==
      (policy.prefer.sources ?? []).length
    ) {
      issues.push({
        path: `${at}.prefer.sources`,
        message: 'Preferred sources must not repeat',
      });
    }
  }
  const existencePolicies = configuration?.operationExistence ?? [];
  if (existencePolicies.length > 1)
    issues.push({
      path: 'reconciliation.operationExistence',
      message: 'At most one operation-existence policy may be configured',
    });
  for (const [index, policy] of existencePolicies.entries()) {
    const at = `reconciliation.operationExistence.${index}`;
    const references = new Set<string>();
    for (const [sourceIndex, sourceId] of policy.referenceSources.entries()) {
      if (!known.has(sourceId))
        issues.push({
          path: `${at}.referenceSources.${sourceIndex}`,
          message: `Operation-existence policy references unknown source "${sourceId}"`,
          suggestion: `Configured sources: ${[...known].join(', ') || 'none'}`,
        });
      if (references.has(sourceId))
        issues.push({
          path: `${at}.referenceSources.${sourceIndex}`,
          message: `Reference source "${sourceId}" must not repeat`,
        });
      references.add(sourceId);
    }
  }
  return issues;
}

/**
 * Returns a resolver for one projection stage. A matching policy selects a value only when all
 * preferred evidence agrees; conflicting claims stay in the claim group and the resolution keeps
 * every evidence reference. Policies that find no preferred evidence leave the subject to the
 * core rules, and overlapping policies leave it unresolved rather than picking by order.
 */
export function configuredPolicyResolver(
  configuration: ReconciliationConfiguration | undefined,
  stage: ReconciliationStage,
  evidence: readonly EvidenceItem[],
  sources: readonly SourceDescriptor[],
): (group: ClaimGroup) => ReconciliationResolution | undefined {
  const policies = (configuration?.policies ?? []).filter(
    (policy) => !policy.stages || policy.stages.includes(stage),
  );
  if (!policies.length) return () => undefined;
  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  const sourcesById = new Map(sources.map((source) => [source.id, source]));
  return (group) => {
    const applicable = policies.filter((policy) => matches(policy, group));
    if (!applicable.length) return undefined;
    if (applicable.length > 1) {
      return {
        ruleId: AMBIGUOUS_CONFIGURED_POLICY_RULE,
        claimGroupId: group.id,
        status: 'unresolved',
        evidenceIds: [...group.evidenceIds],
        reason: `Reconciliation policies ${applicable.map((policy) => policy.id).join(', ')} all match this subject; none was applied.`,
      };
    }
    const [policy] = applicable;
    const preferred = group.evidenceIds
      .map((id) => evidenceById.get(id))
      .filter(
        (item): item is EvidenceItem =>
          Boolean(item) && item.value !== undefined,
      )
      .filter(
        (item) =>
          !policy.prefer.modalities ||
          policy.prefer.modalities.includes(item.modality),
      )
      .filter((item) => {
        if (!policy.prefer.sources) return true;
        const configured = configuredSourceIdFor(
          item.source.sourceId,
          sourcesById,
        );
        return (
          policy.prefer.sources.includes(item.source.sourceId) ||
          (configured !== undefined &&
            policy.prefer.sources.includes(configured))
        );
      });
    if (!preferred.length) return undefined;
    const values = new Map(
      preferred.map((item) => [canonicalJson(item.value), item]),
    );
    const ruleId = `${CONFIGURED_RULE_PREFIX}${policy.id}`;
    if (values.size > 1) {
      return {
        ruleId,
        claimGroupId: group.id,
        status: 'unresolved',
        evidenceIds: [...group.evidenceIds],
        reason: `Evidence preferred by policy ${policy.id} disagrees; no value was selected.`,
      };
    }
    const competing = group.values.filter(
      (entry) =>
        entry.value !== undefined &&
        canonicalJson(entry.value) !== canonicalJson(preferred[0].value),
    ).length;
    return {
      ruleId,
      claimGroupId: group.id,
      status: 'selected',
      selectedValue: structuredClone(preferred[0].value),
      evidenceIds: [...group.evidenceIds],
      reason: `Policy ${policy.id} selected the value supported by its preferred evidence${competing ? `; ${competing} competing value(s) remain visible in the claim group` : ''}.`,
    };
  };
}
