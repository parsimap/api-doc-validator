import type { SourceConflict } from '../evidence/claim-groups.js';
import type { OperationSetConflict } from '../evidence/operation-sets.js';
import {
  canonicalOperationReference,
  operationId as toOperationId,
} from '../evidence/identity.js';
import type { ResolvedContractProjection } from '../reconciliation/resolved.js';
import {
  READINESS_GATE_IDS,
  type ReadinessGateId,
} from '../configuration/readiness.js';
import type {
  InventoryArtifact,
  InventoryEntry,
  InventoryReadiness,
} from './run-artifacts.js';
import { RELEASE_READINESS_SCHEMA_VERSION } from './artifact-schemas.js';

export { RELEASE_READINESS_SCHEMA_VERSION } from './artifact-schemas.js';

export type ReadinessGateOutcome =
  'pass' | 'excepted' | 'review-required' | 'blocked';
type UnmetOutcome = 'review-required' | 'blocked';

export interface ReadinessException {
  operation: string;
  gate: ReadinessGateId;
  reason: string;
  approvedBy: string;
  references: string[];
}

export interface ReadinessConfiguration {
  gates?: Partial<
    Record<ReadinessGateId, { enabled?: boolean; unmet?: UnmetOutcome }>
  >;
  exceptions?: ReadinessException[];
}

export interface ReadinessGate {
  id: string;
  outcome: ReadinessGateOutcome;
  summary: string;
  references: string[];
  /** Present when an approved exception, not the evidence, let the gate pass. */
  exception?: {
    reason: string;
    approvedBy: string;
    references: string[];
    unmetOutcome: UnmetOutcome;
  };
}

export interface OperationReadiness {
  operationId: string;
  slug: string;
  outcome: Exclude<InventoryReadiness, 'not-evaluated'>;
  gates: ReadinessGate[];
  notRun?: { reason: 'security-unsatisfied'; schemes: string[] };
}

export interface ReleaseReadinessArtifact {
  schemaVersion: typeof RELEASE_READINESS_SCHEMA_VERSION;
  outcome: Exclude<InventoryReadiness, 'not-evaluated'>;
  summary: string;
  configuration: {
    gates: Array<{
      id: ReadinessGateId;
      enabled: boolean;
      unmet: UnmetOutcome;
      configured: boolean;
    }>;
    exceptions: number;
  };
  operations: OperationReadiness[];
  unusedExceptions: ReadinessException[];
}

export interface ReadinessInputs {
  configuration?: ReadinessConfiguration;
  /** Whether each operation has a reproducible baseline request; operations without an entry skip that gate. */
  baselines?: ReadonlyMap<string, boolean>;
  /** Structured reasons for deliberate coverage gaps, keyed by operation ID. */
  notRun?: ReadonlyMap<
    string,
    { reason: 'security-unsatisfied'; schemes: string[] }
  >;
  /** Differences between configured sources' operation sets. */
  operationSetConflicts?: readonly OperationSetConflict[];
}

const DEFAULT_UNMET: Record<ReadinessGateId, UnmetOutcome> = {
  'resolved-contract': 'review-required',
  'runtime-validation': 'blocked',
  'high-severity-findings': 'blocked',
  'pending-decisions': 'review-required',
  'source-conflicts': 'review-required',
  'response-extraction': 'review-required',
  'reproducible-baseline': 'review-required',
};

interface GateEvaluation {
  /** `soft` means evidence is missing rather than contradicting readiness; it always needs review. */
  state: 'met' | 'soft' | 'unmet';
  summary: string;
  references: string[];
}

/** Why runtime validation did not pass, naming the cause when the operation was never run. */
function runtimeValidationSummary(
  operation: InventoryEntry,
  notRun: { reason: 'security-unsatisfied'; schemes: string[] } | undefined,
): string {
  const validation = operation.validationResult;
  if (validation === 'not-run' && notRun?.reason === 'security-unsatisfied')
    return `Runtime validation was not run because configured credentials do not satisfy declared security schemes: ${notRun.schemes.join(', ')}.`;
  if (
    validation === 'not-run' &&
    operation.planningBlock?.code === 'OPERATION_CONTRACT_UNAVAILABLE'
  )
    return 'Runtime validation was not run because no source supplied a contract for this operation.';
  if (validation === 'not-run' && operation.planningBlock)
    return `Runtime validation was not run because no request was planned (${operation.planningBlock.code}): ${operation.planningBlock.reason}`;
  return `Runtime validation outcome is ${validation}.`;
}

function evaluateGates(
  operation: InventoryEntry,
  resolvedContracts: readonly ResolvedContractProjection[],
  sourceConflicts: readonly SourceConflict[],
  operationSetConflicts: readonly OperationSetConflict[],
  baselines: ReadonlyMap<string, boolean> | undefined,
  notRun: { reason: 'security-unsatisfied'; schemes: string[] } | undefined,
): Partial<Record<ReadinessGateId, GateEvaluation>> {
  const resolved = resolvedContracts.filter(
    (candidate) => candidate.operationId === operation.operationId,
  );
  const conflicts = sourceConflicts.filter((conflict) =>
    conflict.subjectId.startsWith(`${operation.operationId}#`),
  );
  // A source that does not cover an operation's route is not a disagreement about it.
  const setConflicts = operationSetConflicts.filter(
    (conflict) =>
      conflict.operationId === operation.operationId && conflict.requiresReview,
  );
  const selectedClaimGroups = new Set(
    resolved.flatMap((candidate) =>
      candidate.reconciliationBasis
        .filter((resolution) => resolution.status === 'selected')
        .map((resolution) => resolution.claimGroupId),
    ),
  );
  const unresolvedConflicts = conflicts.filter(
    (conflict) => !selectedClaimGroups.has(conflict.claimGroupId),
  );
  const validation = operation.validationResult;
  const report = [operation.artifacts.report];
  const gates: Partial<Record<ReadinessGateId, GateEvaluation>> = {
    'resolved-contract':
      resolved.length === 1 && resolved[0].publicationCandidate
        ? {
            state: 'met',
            summary: 'One resolved publication candidate is available.',
            references: [operation.artifacts.resolvedContract].filter(
              (reference): reference is string => Boolean(reference),
            ),
          }
        : {
            state: 'unmet',
            summary:
              resolved.length === 1
                ? 'The resolved contract still contains unresolved claims.'
                : `Expected one resolved contract candidate but found ${resolved.length}.`,
            references:
              operation.artifacts.resolvedContractCandidates ??
              [operation.artifacts.resolvedContract].filter(
                (reference): reference is string => Boolean(reference),
              ),
          },
    'runtime-validation':
      validation === 'pass'
        ? {
            state: 'met',
            summary: 'Collected runtime validation passed.',
            references: report,
          }
        : {
            state:
              validation === 'fail' || validation === 'execution-error'
                ? 'unmet'
                : 'soft',
            summary: runtimeValidationSummary(operation, notRun),
            references: report,
          },
    'high-severity-findings':
      operation.highSeverityFindingCount > 0
        ? {
            state: 'unmet',
            summary: `${operation.highSeverityFindingCount} high-severity findings remain open.`,
            references: ['findings.json'],
          }
        : {
            state: 'met',
            summary: 'No high-severity findings remain open.',
            references: ['findings.json'],
          },
    'pending-decisions':
      operation.pendingDecisionCount > 0
        ? {
            state: 'unmet',
            summary: `${operation.pendingDecisionCount} decisions require review.`,
            references: ['decisions.json'],
          }
        : {
            state: 'met',
            summary: 'No decisions are pending.',
            references: ['decisions.json'],
          },
    'source-conflicts':
      unresolvedConflicts.length + setConflicts.length > 0
        ? {
            state: 'unmet',
            summary: `${unresolvedConflicts.length + setConflicts.length} source conflicts remain unresolved.`,
            references: ['source-conflicts.json'],
          }
        : {
            state: 'met',
            summary: conflicts.length
              ? `${conflicts.length} visible source conflicts have explicit reconciliation.`
              : 'No source conflicts remain for this operation.',
            references: ['source-conflicts.json'],
          },
    'response-extraction':
      operation.responseExtractionCompleteness === 'complete'
        ? {
            state: 'met',
            summary: 'Response extraction is complete.',
            references: report,
          }
        : {
            state: 'unmet',
            summary: `Response extraction is ${operation.responseExtractionCompleteness}.`,
            references: report,
          },
  };
  const baseline = baselines?.get(operation.operationId);
  if (baseline !== undefined) {
    const plan = [operation.artifacts.probePlan].filter(
      (reference): reference is string => Boolean(reference),
    );
    gates['reproducible-baseline'] = baseline
      ? {
          state: 'met',
          summary: 'A reproducible baseline request is available.',
          references: plan,
        }
      : {
          state: 'unmet',
          summary:
            'No reproducible baseline request could be constructed from documented evidence.',
          references: plan,
        };
  }
  return gates;
}

function exceptionMatches(
  exception: ReadinessException,
  operation: InventoryEntry,
): boolean {
  if (
    canonicalOperationReference(exception.operation) ===
    canonicalOperationReference(operation.operationId)
  )
    return true;
  const match = exception.operation.match(/^([A-Za-z]+)\s+(\/\S*)$/);
  return (
    match !== null &&
    toOperationId(match[1], match[2]) === operation.operationId
  );
}

function aggregate(
  outcomes: readonly ReadinessGateOutcome[],
): Exclude<InventoryReadiness, 'not-evaluated'> {
  if (outcomes.includes('blocked')) return 'blocked';
  if (outcomes.includes('review-required')) return 'review-required';
  return 'candidate-ready';
}

/**
 * Evaluates publication readiness from configured gates. Readiness is separate from execution
 * success; approved exceptions are explicit, attributed, and reference their justification.
 */
export function buildReleaseReadiness(
  inventory: InventoryArtifact,
  resolvedContracts: readonly ResolvedContractProjection[],
  sourceConflicts: readonly SourceConflict[],
  inputs: ReadinessInputs = {},
): ReleaseReadinessArtifact {
  const configured = inputs.configuration?.gates ?? {};
  const settings = READINESS_GATE_IDS.map((id) => ({
    id,
    // Runtime validation is mandatory: missing runtime proof must always surface for review.
    enabled:
      id === 'runtime-validation' ? true : (configured[id]?.enabled ?? true),
    unmet: configured[id]?.unmet ?? DEFAULT_UNMET[id],
    configured: Boolean(configured[id]),
  }));
  const exceptions = inputs.configuration?.exceptions ?? [];
  const usedExceptions = new Set<ReadinessException>();

  const operations = inventory.operations.map((operation) => {
    const evaluations = evaluateGates(
      operation,
      resolvedContracts,
      sourceConflicts,
      inputs.operationSetConflicts ?? [],
      inputs.baselines,
      inputs.notRun?.get(operation.operationId),
    );
    const gates = settings.flatMap((setting): ReadinessGate[] => {
      const evaluation = evaluations[setting.id];
      if (!setting.enabled || !evaluation) return [];
      if (evaluation.state === 'met')
        return [
          {
            id: setting.id,
            outcome: 'pass',
            summary: evaluation.summary,
            references: evaluation.references,
          },
        ];
      const unmetOutcome: UnmetOutcome =
        evaluation.state === 'soft' ? 'review-required' : setting.unmet;
      // An exception may waive a known failure, never the absence of runtime proof.
      const exception =
        evaluation.state === 'soft'
          ? undefined
          : exceptions.find(
              (candidate) =>
                candidate.gate === setting.id &&
                exceptionMatches(candidate, operation),
            );
      if (exception) {
        usedExceptions.add(exception);
        return [
          {
            id: setting.id,
            outcome: 'excepted',
            summary: `${evaluation.summary} An approved exception applies.`,
            references: evaluation.references,
            exception: {
              reason: exception.reason,
              approvedBy: exception.approvedBy,
              references: [...exception.references],
              unmetOutcome,
            },
          },
        ];
      }
      return [
        {
          id: setting.id,
          outcome: unmetOutcome,
          summary: evaluation.summary,
          references: evaluation.references,
        },
      ];
    });
    return {
      operationId: operation.operationId,
      slug: operation.slug,
      outcome: aggregate(gates.map((item) => item.outcome)),
      gates,
      notRun: inputs.notRun?.get(operation.operationId),
    };
  });
  const outcome = !operations.length
    ? 'blocked'
    : operations.some((operation) => operation.outcome === 'blocked')
      ? 'blocked'
      : operations.some((operation) => operation.outcome === 'review-required')
        ? 'review-required'
        : 'candidate-ready';
  const excepted = operations.reduce(
    (total, operation) =>
      total +
      operation.gates.filter((item) => item.outcome === 'excepted').length,
    0,
  );
  const securityGaps = operations.filter(
    (operation) => operation.notRun?.reason === 'security-unsatisfied',
  ).length;
  return {
    schemaVersion: RELEASE_READINESS_SCHEMA_VERSION,
    outcome,
    summary: operations.length
      ? `${operations.filter((operation) => operation.outcome === 'candidate-ready').length} of ${operations.length} operations are candidate-ready${excepted ? `; ${excepted} gate(s) pass only by approved exception` : ''}${securityGaps ? `; ${securityGaps} operation(s) were not run because configured credentials do not satisfy declared security requirements` : ''}.`
      : 'No operations are available for publication.',
    configuration: { gates: settings, exceptions: exceptions.length },
    operations,
    unusedExceptions: exceptions
      .filter((exception) => !usedExceptions.has(exception))
      .map((exception) => structuredClone(exception)),
  };
}

export function applyReleaseReadiness(
  inventory: InventoryArtifact,
  readiness: ReleaseReadinessArtifact,
): InventoryArtifact {
  const byOperation = new Map(
    readiness.operations.map((operation) => [
      operation.operationId,
      operation.outcome,
    ]),
  );
  return {
    ...inventory,
    operations: inventory.operations.map((operation) => ({
      ...operation,
      readiness: byOperation.get(operation.operationId) ?? 'not-evaluated',
    })),
  };
}
