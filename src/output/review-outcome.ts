import { packageLink } from './markdown-links.js';
import { codeSpan, singleLine } from './review-source-conflicts.js';
import {
  decidingExecutions,
  operationValidationResult,
  type OperationValidationResult,
} from './validation-result.js';

/** The execution fields the outcome header reads from `report.json`. */
export interface OutcomeExecution {
  id?: string;
  result?: {
    httpStatus?: number;
    acceptance?: string;
    expectedAcceptance?: string;
    applicationStatus?: unknown;
    overall?: string;
    reason?: string;
  };
  evidenceRef?: string;
}

const RESULT_MEANING: Record<OperationValidationResult, string> = {
  pass: 'every executed case passed',
  fail: 'at least one execution contradicted the documented behavior',
  'execution-error': 'at least one request could not be completed',
  indeterminate: 'at least one execution could not decide pass or fail',
  'not-run': 'no request was executed',
};

/** At most this many deciding executions are listed; the execution summary lists them all. */
const MAX_DECIDING = 5;

function statusText(value: unknown): string {
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function decidingLine(execution: OutcomeExecution): string {
  const result = execution.result ?? {};
  const id = codeSpan(execution.id ?? 'execution');
  const observed = [
    result.httpStatus ? `HTTP ${result.httpStatus}` : undefined,
    result.applicationStatus !== undefined
      ? `application status ${codeSpan(statusText(result.applicationStatus))}`
      : undefined,
  ].filter(Boolean);
  const expectation =
    result.expectedAcceptance && result.acceptance
      ? `expected ${codeSpan(result.expectedAcceptance)}, observed ${codeSpan(result.acceptance)}`
      : `result ${codeSpan(result.overall ?? 'unknown')}`;
  // Runtime and plugin text stays on this list item: a line break would start a new block.
  const reason = result.reason ? ` ${singleLine(result.reason)}` : '';
  const evidence = execution.evidenceRef
    ? ` Evidence: ${packageLink(execution.evidenceRef)}`
    : '';
  return `  - ${id}: ${expectation}${observed.length ? ` (${observed.join(', ')})` : ''}.${reason}${evidence}`;
}

/**
 * The outcome lines at the top of an endpoint `review.md`: the operation's validation result with
 * the executions that decide it, where its release readiness is reported, and its pending decisions.
 * Release readiness is evaluated after every endpoint report is written, so the run review holds it.
 */
export function endpointOutcomeLines(
  executions: readonly OutcomeExecution[],
  pendingDecisions: number,
): string[] {
  const validation = operationValidationResult(executions);
  const deciding = decidingExecutions(executions, validation);
  const lines = [
    `- Validation: **${validation}** (${RESULT_MEANING[validation]})`,
    ...deciding.slice(0, MAX_DECIDING).map(decidingLine),
  ];
  if (deciding.length > MAX_DECIDING)
    lines.push(
      `  - ${deciding.length - MAX_DECIDING} more in the execution summary below.`,
    );
  lines.push(
    '- Release readiness: evaluated for the whole run; see this operation in [run-review.md](../../run-review.md) and its gates in [release-readiness.json](../../release-readiness.json).',
    `- Pending decisions: **${pendingDecisions}** (questions for a human reviewer; independent of validation failures and source conflicts)`,
  );
  return lines;
}
