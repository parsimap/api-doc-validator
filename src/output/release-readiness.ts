import type { SourceConflict } from '../evidence/claim-groups.js';
import type { ResolvedContractProjection } from '../reconciliation/resolved.js';
import type { InventoryArtifact, InventoryEntry, InventoryReadiness } from './run-artifacts.js';
import { RELEASE_READINESS_SCHEMA_VERSION } from './artifact-schemas.js';

export { RELEASE_READINESS_SCHEMA_VERSION } from './artifact-schemas.js';

export type ReadinessGateOutcome = 'pass' | 'review-required' | 'blocked';

export interface ReadinessGate {
  id: string;
  outcome: ReadinessGateOutcome;
  summary: string;
  references: string[];
}

export interface OperationReadiness {
  operationId: string;
  slug: string;
  outcome: Exclude<InventoryReadiness, 'not-evaluated'>;
  gates: ReadinessGate[];
}

export interface ReleaseReadinessArtifact {
  schemaVersion: typeof RELEASE_READINESS_SCHEMA_VERSION;
  outcome: Exclude<InventoryReadiness, 'not-evaluated'>;
  summary: string;
  operations: OperationReadiness[];
}

function gate(id: string, outcome: ReadinessGateOutcome, summary: string, references: string[] = []): ReadinessGate {
  return { id, outcome, summary, references };
}

function aggregate(outcomes: readonly ReadinessGateOutcome[]): Exclude<InventoryReadiness, 'not-evaluated'> {
  if (outcomes.includes('blocked')) return 'blocked';
  if (outcomes.includes('review-required')) return 'review-required';
  return 'candidate-ready';
}

function operationGates(
  operation: InventoryEntry,
  resolvedContracts: readonly ResolvedContractProjection[],
  sourceConflicts: readonly SourceConflict[],
): ReadinessGate[] {
  const resolved = resolvedContracts.filter((candidate) => candidate.operationId === operation.operationId);
  const conflicts = sourceConflicts.filter((conflict) => conflict.subjectId.startsWith(`${operation.operationId}#`));
  const selectedClaimGroups = new Set(resolved.flatMap((candidate) => candidate.reconciliationBasis
    .filter((resolution) => resolution.status === 'selected')
    .map((resolution) => resolution.claimGroupId)));
  const unresolvedConflicts = conflicts.filter((conflict) => !selectedClaimGroups.has(conflict.claimGroupId));
  const validation = operation.validationResult;
  const validationGate = validation === 'pass'
    ? gate('runtime-validation', 'pass', 'Collected runtime validation passed.', [operation.artifacts.report])
    : validation === 'fail' || validation === 'execution-error'
      ? gate('runtime-validation', 'blocked', `Runtime validation outcome is ${validation}.`, [operation.artifacts.report])
      : gate('runtime-validation', 'review-required', `Runtime validation outcome is ${validation}.`, [operation.artifacts.report]);
  return [
    resolved.length === 1 && resolved[0].publicationCandidate
      ? gate('resolved-contract', 'pass', 'One resolved publication candidate is available.', [operation.artifacts.resolvedContract].filter(Boolean))
      : gate('resolved-contract', 'review-required', resolved.length === 1 ? 'The resolved contract still contains unresolved claims.' : `Expected one resolved contract candidate but found ${resolved.length}.`, operation.artifacts.resolvedContractCandidates ?? []),
    validationGate,
    operation.highSeverityFindingCount > 0
      ? gate('high-severity-findings', 'blocked', `${operation.highSeverityFindingCount} high-severity findings remain open.`, ['findings.json'])
      : gate('high-severity-findings', 'pass', 'No high-severity findings remain open.', ['findings.json']),
    operation.pendingDecisionCount > 0
      ? gate('pending-decisions', 'review-required', `${operation.pendingDecisionCount} decisions require review.`, ['decisions.json'])
      : gate('pending-decisions', 'pass', 'No decisions are pending.', ['decisions.json']),
    unresolvedConflicts.length > 0
      ? gate('source-conflicts', 'review-required', `${unresolvedConflicts.length} source conflicts remain unresolved.`, ['source-conflicts.json'])
      : gate('source-conflicts', 'pass', conflicts.length ? `${conflicts.length} visible source conflicts have explicit reconciliation.` : 'No source conflicts remain for this operation.', ['source-conflicts.json']),
    operation.responseExtractionCompleteness === 'complete'
      ? gate('response-extraction', 'pass', 'Response extraction is complete.', [operation.artifacts.report])
      : gate('response-extraction', 'review-required', `Response extraction is ${operation.responseExtractionCompleteness}.`, [operation.artifacts.report]),
  ];
}

export function buildReleaseReadiness(
  inventory: InventoryArtifact,
  resolvedContracts: readonly ResolvedContractProjection[],
  sourceConflicts: readonly SourceConflict[],
): ReleaseReadinessArtifact {
  const operations = inventory.operations.map((operation) => {
    const gates = operationGates(operation, resolvedContracts, sourceConflicts);
    return { operationId: operation.operationId, slug: operation.slug, outcome: aggregate(gates.map((item) => item.outcome)), gates };
  });
  const outcome = !operations.length
    ? 'blocked'
    : operations.some((operation) => operation.outcome === 'blocked')
      ? 'blocked'
      : operations.some((operation) => operation.outcome === 'review-required')
        ? 'review-required'
        : 'candidate-ready';
  return {
    schemaVersion: RELEASE_READINESS_SCHEMA_VERSION,
    outcome,
    summary: operations.length ? `${operations.filter((operation) => operation.outcome === 'candidate-ready').length} of ${operations.length} operations are candidate-ready.` : 'No operations are available for publication.',
    operations,
  };
}

export function applyReleaseReadiness(inventory: InventoryArtifact, readiness: ReleaseReadinessArtifact): InventoryArtifact {
  const byOperation = new Map(readiness.operations.map((operation) => [operation.operationId, operation.outcome]));
  return {
    ...inventory,
    operations: inventory.operations.map((operation) => ({ ...operation, readiness: byOperation.get(operation.operationId) ?? 'not-evaluated' })),
  };
}
