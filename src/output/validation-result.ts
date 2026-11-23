/** An operation's aggregate validation result, as `inventory.json` and both review reports show it. */
export type OperationValidationResult =
  'pass' | 'fail' | 'indeterminate' | 'execution-error' | 'not-run';

/** Any execution record; its result's `overall` is read when present. */
type ExecutionWithOverall = object;

function overall(execution: ExecutionWithOverall): string | undefined {
  const result = 'result' in execution ? execution.result : undefined;
  return result && typeof result === 'object' && 'overall' in result
    ? String(result.overall)
    : undefined;
}

/**
 * Aggregates execution results into the operation's result. A failure outranks an execution error,
 * which outranks an indeterminate or unrun case; only an operation whose every case passed passes.
 */
export function operationValidationResult(
  executions: readonly ExecutionWithOverall[],
): OperationValidationResult {
  const results = executions.map(overall).filter(Boolean);
  if (!results.length || results.every((result) => result === 'not-run'))
    return 'not-run';
  if (results.includes('fail')) return 'fail';
  if (results.includes('execution-error')) return 'execution-error';
  // A case that was never run leaves the operation untested, not passed.
  if (results.includes('indeterminate') || results.includes('not-run'))
    return 'indeterminate';
  return 'pass';
}

/**
 * The executions that decide a result other than `pass` or `not-run`: those whose own result is the
 * aggregate one, or for `indeterminate`, those that were indeterminate or not run.
 */
export function decidingExecutions<T extends ExecutionWithOverall>(
  executions: readonly T[],
  result: OperationValidationResult,
): T[] {
  if (result === 'pass' || result === 'not-run') return [];
  const deciding =
    result === 'indeterminate' ? ['indeterminate', 'not-run'] : [result];
  return executions.filter((execution) =>
    deciding.includes(overall(execution) ?? ''),
  );
}
