import type { Execution, Finding } from './types.js';

const GATEWAY_STATUSES = new Set([502, 503, 504]);

function acceptanceOf(execution: Execution): string {
  return execution.validation?.acceptance?.result ?? 'unknown';
}

function differingQueryValue(
  failed: Execution,
  accepted: Execution,
):
  | { parameter: string; documentedValue: string; acceptedValue: string }
  | undefined {
  if (!failed.request?.url || !accepted.request?.url) return undefined;
  if (failed.request.method !== accepted.request.method) return undefined;
  let failedUrl: URL;
  let acceptedUrl: URL;
  try {
    failedUrl = new URL(failed.request.url);
    acceptedUrl = new URL(accepted.request.url);
  } catch {
    return undefined;
  }
  if (
    failedUrl.origin !== acceptedUrl.origin ||
    failedUrl.pathname !== acceptedUrl.pathname
  )
    return undefined;
  const parameters = new Set([
    ...failedUrl.searchParams.keys(),
    ...acceptedUrl.searchParams.keys(),
  ]);
  const differences = [...parameters].flatMap((parameter) => {
    const documented = failedUrl.searchParams.getAll(parameter);
    const observed = acceptedUrl.searchParams.getAll(parameter);
    return JSON.stringify(documented) === JSON.stringify(observed)
      ? []
      : [{ parameter, documented, observed }];
  });
  if (
    differences.length !== 1 ||
    differences[0].documented.length !== 1 ||
    differences[0].observed.length !== 1
  )
    return undefined;
  return {
    parameter: differences[0].parameter,
    documentedValue: differences[0].documented[0],
    acceptedValue: differences[0].observed[0],
  };
}

export function reproducedUpstreamFinding(
  executions: Execution[],
): Finding | null {
  for (const failed of executions) {
    if (
      failed.rule !== 'documented-example' ||
      failed.validation?.acceptance?.classification !==
        'upstream-unavailable' ||
      !failed.attempts ||
      failed.attempts.length < 2 ||
      !failed.attempts.every((attempt) =>
        GATEWAY_STATUSES.has(Number(attempt.status)),
      )
    )
      continue;
    for (const accepted of executions) {
      if (acceptanceOf(accepted) !== 'accepted') continue;
      const difference = differingQueryValue(failed, accepted);
      if (!difference) continue;
      const status = failed.response?.status ?? 0;
      return {
        id: `published-example-upstream-failed-${difference.parameter.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`,
        severity: 'high',
        category: 'example-validity',
        summary: `The published value ${difference.parameter}=${difference.documentedValue} repeatedly returned HTTP ${status} while ${difference.parameter}=${difference.acceptedValue} succeeded.`,
        evidenceClass: 'observed',
        evidence: [failed.id, accepted.id].filter((id): id is string =>
          Boolean(id),
        ),
        details: {
          classification: 'upstream-unavailable',
          ...difference,
          httpStatus: status,
        },
      };
    }
  }
  return null;
}
