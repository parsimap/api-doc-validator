import type { Execution, UnknownRecord } from '../types.js';
import { slugify } from '../util.js';
import { EVIDENCE_INDEX_SCHEMA_VERSION } from './artifact-schemas.js';

export { EVIDENCE_INDEX_SCHEMA_VERSION } from './artifact-schemas.js';

export type EvidencePayloadKind =
  'json' | 'binary' | 'text' | 'empty' | 'unavailable';

export interface EvidenceIndexEntry {
  executionId: string;
  probeFamily?: string;
  result?: string;
  httpStatus?: number;
  acceptance?: string;
  latencyMs?: number;
  payloadKind: EvidencePayloadKind;
  observations: {
    structuralComparison: boolean;
    semanticAssertionResults: string[];
  };
  artifact: string;
}

export interface EvidenceIndexArtifact {
  schemaVersion: typeof EVIDENCE_INDEX_SCHEMA_VERSION;
  executions: EvidenceIndexEntry[];
}

export function executionEvidenceArtifact(executionId: string): string {
  const slug = slugify(executionId);
  return `evidence/${slug === 'index' ? 'execution-index' : slug}.json`;
}

function finalLatency(execution: Execution): number | undefined {
  const finalAttempt = execution.attempts?.at(-1) as UnknownRecord | undefined;
  const latency = finalAttempt?.latencyMs ?? execution.response?.latencyMs;
  return typeof latency === 'number' && Number.isFinite(latency)
    ? latency
    : undefined;
}

function payloadKind(execution: Execution): EvidencePayloadKind {
  const response = execution.response;
  if (response.skipped || response.networkError) return 'unavailable';
  if (response.json !== undefined) return 'json';
  const bytes =
    typeof response.bodyBytes === 'number' ? response.bodyBytes : undefined;
  if (bytes === 0 || (bytes === undefined && response.bodyText === ''))
    return 'empty';
  const contentType = String(
    response.contentType ?? response.headers?.['content-type'] ?? '',
  ).toLowerCase();
  if (
    typeof response.bodyText === 'string' &&
    (/^(text\/|application\/(?:xml|javascript|x-www-form-urlencoded))/.test(
      contentType,
    ) ||
      !contentType)
  )
    return 'text';
  if ((bytes ?? 0) > 0 || response.bodyText) return 'binary';
  return 'empty';
}

function semanticResults(execution: Execution): string[] {
  return [
    ...new Set(
      (execution.semanticValidation?.assertions ?? [])
        .map((assertion) => assertion.result)
        .filter((result): result is string => Boolean(result)),
    ),
  ].sort();
}

export function buildEvidenceIndex(
  executions: readonly Execution[],
): EvidenceIndexArtifact {
  return {
    schemaVersion: EVIDENCE_INDEX_SCHEMA_VERSION,
    executions: executions.map((execution, index) => {
      const executionId = execution.id ?? `execution-${index + 1}`;
      const validation = execution.validation ?? {};
      return {
        executionId,
        probeFamily: execution.rule,
        result: validation.result,
        httpStatus:
          typeof execution.response?.status === 'number'
            ? execution.response.status
            : undefined,
        acceptance: validation.acceptance?.result,
        latencyMs: finalLatency(execution),
        payloadKind: payloadKind(execution),
        observations: {
          structuralComparison:
            execution.structuralComparison?.completed === true,
          semanticAssertionResults: semanticResults(execution),
        },
        artifact: executionEvidenceArtifact(executionId),
      };
    }),
  };
}
