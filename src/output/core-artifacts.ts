import path from 'node:path';
import { collectRedactionPolicy } from '../redact.js';
import { maskSubjectValues } from '../sensitive-names.js';
import { sha256 } from '../evidence/identity.js';
import type { ClaimGroup, SourceConflict } from '../evidence/claim-groups.js';
import type { EvidenceLedgerSnapshot } from '../evidence/ledger.js';
import type { OperationSetConflict } from '../evidence/operation-sets.js';
import type { PlanningContractProjection } from '../reconciliation/planning.js';
import type { ResolvedContractProjection } from '../reconciliation/resolved.js';
import type { ValidatorConfig } from '../types.js';
import { writeJson } from './write.js';
import { endpointArtifactSlug } from './paths.js';
import {
  EVIDENCE_LEDGER_SCHEMA_PATH,
  CLAIM_GROUPS_SCHEMA_PATH,
  SOURCE_CONFLICTS_SCHEMA_PATH,
  PLANNING_CONTRACT_SCHEMA_PATH,
  RESOLVED_CONTRACT_SCHEMA_PATH,
  CLAIM_GROUPS_ARTIFACT_VERSION,
  SOURCE_CONFLICTS_ARTIFACT_VERSION,
  SOURCE_REGISTRY_ARTIFACT_VERSION,
  SOURCE_REGISTRY_SCHEMA_PATH,
  foundationalArtifactSchemas,
  writeFoundationalArtifactSchemas,
} from './artifact-schemas.js';
import { assertValidArtifact } from '../core/artifact-validation.js';

export { SOURCE_REGISTRY_ARTIFACT_VERSION } from './artifact-schemas.js';
export const EVIDENCE_LEDGER_ARTIFACT_VERSION = '1.0.0' as const;
export {
  CLAIM_GROUPS_ARTIFACT_VERSION,
  SOURCE_CONFLICTS_ARTIFACT_VERSION,
} from './artifact-schemas.js';

export interface CoreArtifactReferences {
  sources: 'sources.json';
  evidenceLedger: 'evidence-ledger.json';
  claimGroups: 'claim-groups.json';
  sourceConflicts: 'source-conflicts.json';
  /** Every published schema, from the same registry that writes them, so none can be missing. */
  schemas: {
    [
      K in keyof typeof foundationalArtifactSchemas
    ]: (typeof foundationalArtifactSchemas)[K]['path'];
  };
  planningContracts: Array<{
    operationId: string;
    artifact: string;
    canonical: boolean;
  }>;
  resolvedContracts: Array<{
    operationId: string;
    artifact: string;
    canonical: boolean;
  }>;
}

export interface CoreArtifactInput {
  config: ValidatorConfig & { outputDir: string };
  ledger: EvidenceLedgerSnapshot;
  claimGroups: ClaimGroup[];
  sourceConflicts: SourceConflict[];
  operationSetConflicts: OperationSetConflict[];
  planningContracts: PlanningContractProjection[];
  resolvedContracts?: ResolvedContractProjection[];
}

export interface ReferenceIntegrityIssue {
  artifact: string;
  reference: string;
  message: string;
}

export function validateCoreArtifactReferences(
  input: Omit<CoreArtifactInput, 'config'>,
): ReferenceIntegrityIssue[] {
  const issues: ReferenceIntegrityIssue[] = [];
  const sourceIds = new Set(input.ledger.sources.map((source) => source.id));
  const evidenceIds = new Set(input.ledger.evidence.map((item) => item.id));
  const groupIds = new Set(input.claimGroups.map((group) => group.id));

  for (const source of input.ledger.sources) {
    for (const lineage of source.lineage ?? []) {
      if (!sourceIds.has(lineage.sourceId))
        issues.push({
          artifact: 'sources.json',
          reference: lineage.sourceId,
          message: `Source ${source.id} declares ${lineage.relation} lineage to a source that is not registered`,
        });
    }
  }
  for (const item of input.ledger.evidence) {
    if (!sourceIds.has(item.source.sourceId))
      issues.push({
        artifact: 'evidence-ledger.json',
        reference: item.source.sourceId,
        message: `Evidence ${item.id} references a missing source`,
      });
  }
  for (const group of input.claimGroups) {
    for (const evidenceId of group.evidenceIds) {
      if (!evidenceIds.has(evidenceId))
        issues.push({
          artifact: 'claim-groups.json',
          reference: evidenceId,
          message: `Claim group ${group.id} references missing evidence`,
        });
    }
    for (const value of group.values) {
      for (const evidenceId of value.evidenceIds) {
        if (!evidenceIds.has(evidenceId))
          issues.push({
            artifact: 'claim-groups.json',
            reference: evidenceId,
            message: `Claim value in ${group.id} references missing evidence`,
          });
      }
    }
  }
  for (const conflict of input.sourceConflicts) {
    if (!groupIds.has(conflict.claimGroupId))
      issues.push({
        artifact: 'source-conflicts.json',
        reference: conflict.claimGroupId,
        message: `Conflict ${conflict.id} references a missing claim group`,
      });
    for (const evidenceId of conflict.evidenceIds) {
      if (!evidenceIds.has(evidenceId))
        issues.push({
          artifact: 'source-conflicts.json',
          reference: evidenceId,
          message: `Conflict ${conflict.id} references missing evidence`,
        });
    }
  }
  for (const conflict of input.operationSetConflicts) {
    for (const sourceId of [
      ...conflict.supportingSourceIds,
      ...conflict.missingSourceIds,
    ]) {
      if (!sourceIds.has(sourceId))
        issues.push({
          artifact: 'source-conflicts.json',
          reference: sourceId,
          message: `Operation-set conflict ${conflict.id} references a missing source`,
        });
    }
    for (const evidenceId of conflict.evidenceIds) {
      if (!evidenceIds.has(evidenceId))
        issues.push({
          artifact: 'source-conflicts.json',
          reference: evidenceId,
          message: `Operation-set conflict ${conflict.id} references missing evidence`,
        });
    }
  }
  for (const projection of input.planningContracts) {
    for (const evidenceId of projection.sourceEvidenceIds) {
      if (!evidenceIds.has(evidenceId))
        issues.push({
          artifact: 'planning-contract.json',
          reference: evidenceId,
          message: `Planning contract ${projection.operationId} references missing evidence`,
        });
    }
    for (const resolution of projection.reconciliationBasis) {
      if (!groupIds.has(resolution.claimGroupId))
        issues.push({
          artifact: 'planning-contract.json',
          reference: resolution.claimGroupId,
          message: `Planning contract ${projection.operationId} references a missing claim group`,
        });
      for (const evidenceId of resolution.evidenceIds) {
        if (!evidenceIds.has(evidenceId))
          issues.push({
            artifact: 'planning-contract.json',
            reference: evidenceId,
            message: `Reconciliation rule ${resolution.ruleId} references missing evidence`,
          });
      }
    }
    for (const claimGroupId of projection.unresolvedClaimGroupIds) {
      if (!groupIds.has(claimGroupId))
        issues.push({
          artifact: 'planning-contract.json',
          reference: claimGroupId,
          message: `Planning contract ${projection.operationId} has an unknown unresolved claim group`,
        });
    }
  }
  for (const projection of input.resolvedContracts ?? []) {
    for (const evidenceId of projection.sourceEvidenceIds) {
      if (!evidenceIds.has(evidenceId))
        issues.push({
          artifact: 'resolved-contract.json',
          reference: evidenceId,
          message: `Resolved contract ${projection.operationId} references missing evidence`,
        });
    }
    for (const resolution of projection.reconciliationBasis) {
      if (!groupIds.has(resolution.claimGroupId))
        issues.push({
          artifact: 'resolved-contract.json',
          reference: resolution.claimGroupId,
          message: `Resolved contract ${projection.operationId} references a missing claim group`,
        });
      for (const evidenceId of resolution.evidenceIds) {
        if (!evidenceIds.has(evidenceId))
          issues.push({
            artifact: 'resolved-contract.json',
            reference: evidenceId,
            message: `Reconciliation rule ${resolution.ruleId} references missing evidence`,
          });
      }
    }
    for (const claimGroupId of projection.unresolvedClaimGroupIds) {
      if (!groupIds.has(claimGroupId))
        issues.push({
          artifact: 'resolved-contract.json',
          reference: claimGroupId,
          message: `Resolved contract ${projection.operationId} has an unknown unresolved claim group`,
        });
    }
  }
  return issues;
}

function planningArtifactReferences(
  projections: PlanningContractProjection[],
): CoreArtifactReferences['planningContracts'] {
  const counts = new Map<string, number>();
  for (const projection of projections)
    counts.set(
      projection.operationId,
      (counts.get(projection.operationId) ?? 0) + 1,
    );
  return projections.map((projection) => {
    const slug = endpointArtifactSlug(projection.contract);
    const canonical = counts.get(projection.operationId) === 1;
    const suffix = canonical
      ? ''
      : `.candidate-${sha256(projection.sourceEvidenceIds.join('\n')).slice(0, 12)}`;
    return {
      operationId: projection.operationId,
      artifact: `endpoints/${slug}/planning-contract${suffix}.json`,
      canonical,
    };
  });
}

function resolvedArtifactReferences(
  projections: ResolvedContractProjection[],
): CoreArtifactReferences['resolvedContracts'] {
  const counts = new Map<string, number>();
  for (const projection of projections)
    counts.set(
      projection.operationId,
      (counts.get(projection.operationId) ?? 0) + 1,
    );
  return projections.map((projection) => {
    const slug = endpointArtifactSlug(projection.contract);
    const canonical = counts.get(projection.operationId) === 1;
    const suffix = canonical
      ? ''
      : `.candidate-${sha256(projection.sourceEvidenceIds.join('\n')).slice(0, 12)}`;
    return {
      operationId: projection.operationId,
      artifact: `endpoints/${slug}/resolved-contract${suffix}.json`,
      canonical,
    };
  });
}

export async function writeCoreArtifacts(
  input: CoreArtifactInput,
): Promise<CoreArtifactReferences> {
  const issues = validateCoreArtifactReferences(input);
  if (issues.length)
    throw new Error(
      `Core artifact reference integrity failed:\n${issues.map((issue) => `- ${issue.artifact}: ${issue.message} (${issue.reference})`).join('\n')}`,
    );

  const secrets = collectRedactionPolicy(input.config);
  const subjects = new Map(
    input.claimGroups.map((group) => [group.id, group.subject]),
  );
  // A resolution names its claim group, not the parameter or field its selected value belongs to.
  const maskResolutions = <T extends { claimGroupId: string }>(
    resolutions: readonly T[],
  ): T[] =>
    resolutions.map((resolution) => {
      const { subject: _subject, ...masked } = maskSubjectValues(
        { ...resolution, subject: subjects.get(resolution.claimGroupId) },
        secrets.sensitiveNames,
      );
      return masked as unknown as T;
    });
  const maskProjection = <
    T extends PlanningContractProjection | ResolvedContractProjection,
  >(
    projection: T,
  ): T => ({
    ...projection,
    reconciliationBasis: maskResolutions(projection.reconciliationBasis),
    contract: {
      ...projection.contract,
      reconciliationBasis: maskResolutions(
        projection.contract.reconciliationBasis,
      ),
    },
  });
  const references: CoreArtifactReferences = {
    sources: 'sources.json',
    evidenceLedger: 'evidence-ledger.json',
    claimGroups: 'claim-groups.json',
    sourceConflicts: 'source-conflicts.json',
    schemas: Object.fromEntries(
      Object.entries(foundationalArtifactSchemas).map(([name, entry]) => [
        name,
        entry.path,
      ]),
    ) as CoreArtifactReferences['schemas'],
    planningContracts: planningArtifactReferences(input.planningContracts),
    resolvedContracts: resolvedArtifactReferences(
      input.resolvedContracts ?? [],
    ),
  };
  const sourceRegistry = {
    schemaVersion: SOURCE_REGISTRY_ARTIFACT_VERSION,
    sources: input.ledger.sources,
  };
  const evidenceLedger = {
    schemaVersion: EVIDENCE_LEDGER_ARTIFACT_VERSION,
    evidence: input.ledger.evidence,
  };
  const claimGroups = {
    schemaVersion: CLAIM_GROUPS_ARTIFACT_VERSION,
    claimGroups: input.claimGroups,
  };
  const sourceConflicts = {
    schemaVersion: SOURCE_CONFLICTS_ARTIFACT_VERSION,
    sourceConflicts: input.sourceConflicts,
    operationSetConflicts: input.operationSetConflicts,
  };
  assertValidArtifact(
    SOURCE_REGISTRY_SCHEMA_PATH,
    sourceRegistry,
    references.sources,
  );
  assertValidArtifact(
    EVIDENCE_LEDGER_SCHEMA_PATH,
    evidenceLedger,
    references.evidenceLedger,
  );
  assertValidArtifact(
    CLAIM_GROUPS_SCHEMA_PATH,
    claimGroups,
    references.claimGroups,
  );
  assertValidArtifact(
    SOURCE_CONFLICTS_SCHEMA_PATH,
    sourceConflicts,
    references.sourceConflicts,
  );
  input.planningContracts.forEach((projection, index) =>
    assertValidArtifact(
      PLANNING_CONTRACT_SCHEMA_PATH,
      projection,
      references.planningContracts[index].artifact,
    ),
  );
  (input.resolvedContracts ?? []).forEach((projection, index) =>
    assertValidArtifact(
      RESOLVED_CONTRACT_SCHEMA_PATH,
      projection,
      references.resolvedContracts[index].artifact,
    ),
  );
  await Promise.all([
    writeFoundationalArtifactSchemas(input.config.outputDir, secrets),
    writeJson(
      path.join(input.config.outputDir, references.sources),
      sourceRegistry,
      secrets,
    ),
    writeJson(
      path.join(input.config.outputDir, references.evidenceLedger),
      evidenceLedger,
      secrets,
    ),
    writeJson(
      path.join(input.config.outputDir, references.claimGroups),
      claimGroups,
      secrets,
    ),
    writeJson(
      path.join(input.config.outputDir, references.sourceConflicts),
      sourceConflicts,
      secrets,
    ),
    ...references.planningContracts.map((reference, index) =>
      writeJson(
        path.join(input.config.outputDir, ...reference.artifact.split('/')),
        maskProjection(input.planningContracts[index]),
        secrets,
      ),
    ),
    ...references.resolvedContracts.map((reference, index) =>
      writeJson(
        path.join(input.config.outputDir, ...reference.artifact.split('/')),
        maskProjection(input.resolvedContracts![index]),
        secrets,
      ),
    ),
  ]);
  return references;
}
