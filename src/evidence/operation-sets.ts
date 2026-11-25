import { configuredSourceIdFor } from './configured-source.js';
import { stableId } from './identity.js';
import type { EvidenceLedgerSnapshot } from './ledger.js';
import type { EvidenceItem, ExtractionResult } from './model.js';

export const OPERATION_SET_CONFLICT_SCHEMA_VERSION = '1.0.0' as const;

export interface OperationSupport {
  operationId: string;
  sourceIds: string[];
  evidenceIds: string[];
}

export interface OperationSetConflict {
  schemaVersion: typeof OPERATION_SET_CONFLICT_SCHEMA_VERSION;
  id: string;
  operationId: string;
  supportingSourceIds: string[];
  missingSourceIds: string[];
  evidenceIds: string[];
}

interface SourceClaims {
  properties: Set<'method' | 'path'>;
  evidenceIds: Set<string>;
}

function identityProperty(item: EvidenceItem): 'method' | 'path' | undefined {
  if (
    item.subject.kind !== 'operation' ||
    item.state !== 'supports' ||
    typeof item.value !== 'string'
  )
    return undefined;
  return item.subject.property === 'method' || item.subject.property === 'path'
    ? item.subject.property
    : undefined;
}

/**
 * Groups complete operation identities by their configured source. Provider snapshots such as
 * individual HTML pages remain traceable in the ledger, but they count as one documentation source
 * here so page boundaries cannot create false corroboration or operation-set conflicts. Evidence
 * from anything other than a configured source, such as a manual override, supports no operation.
 */
export function operationSupport(
  ledger: Pick<EvidenceLedgerSnapshot, 'sources' | 'evidence'>,
  configuredSourceIds: readonly string[],
): OperationSupport[] {
  const sources = new Map(
    ledger.sources.map((source) => [source.id, source] as const),
  );
  const configured = new Set(configuredSourceIds);
  const claims = new Map<string, Map<string, SourceClaims>>();
  for (const item of ledger.evidence) {
    const property = identityProperty(item);
    const operation = item.subject.operationId;
    if (!property || !operation) continue;
    const logicalSource =
      configuredSourceIdFor(item.source.sourceId, sources) ??
      item.source.sourceId;
    if (!configured.has(logicalSource)) continue;
    const bySource = claims.get(operation) ?? new Map<string, SourceClaims>();
    const source = bySource.get(logicalSource) ?? {
      properties: new Set<'method' | 'path'>(),
      evidenceIds: new Set<string>(),
    };
    source.properties.add(property);
    source.evidenceIds.add(item.id);
    bySource.set(logicalSource, source);
    claims.set(operation, bySource);
  }
  return [...claims.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([operationId, bySource]) => {
      const complete = [...bySource.entries()]
        .filter(([, source]) => source.properties.size === 2)
        .sort(([left], [right]) => left.localeCompare(right));
      return {
        operationId,
        sourceIds: complete.map(([sourceId]) => sourceId),
        evidenceIds: complete
          .flatMap(([, source]) => [...source.evidenceIds])
          .sort(),
      };
    })
    .filter((support) => support.sourceIds.length > 0);
}

/**
 * The configured sources whose absence can mean anything: those in the run with at least one
 * snapshot that was actually read. A source that could not be read (every snapshot `unavailable`),
 * and a source the run does not use, such as one left out with `--source`, was not examined, so not
 * finding an operation in it says nothing about the operation.
 */
export function examinedSourceIds(
  results: ReadonlyArray<{
    configuredSourceId: string;
    result: Pick<ExtractionResult, 'completeness'>;
  }>,
  configuredSourceIds: readonly string[],
): string[] {
  const inRun = new Set(configuredSourceIds);
  return [
    ...new Set(
      results
        .filter(
          (entry) =>
            inRun.has(entry.configuredSourceId) &&
            entry.result.completeness !== 'unavailable',
        )
        .map((entry) => entry.configuredSourceId),
    ),
  ].sort();
}

/**
 * Records operations present in only a subset of the compared configured sources. Callers compare
 * the examined sources (see `examinedSourceIds`), so a source that could not be read is not
 * reported as missing an operation.
 */
export function findOperationSetConflicts(
  support: readonly OperationSupport[],
  configuredSourceIds: readonly string[],
): OperationSetConflict[] {
  const compared = [...new Set(configuredSourceIds)].sort();
  if (compared.length < 2) return [];
  const comparedSet = new Set(compared);
  return support.flatMap((operation) => {
    const supportingSourceIds = operation.sourceIds.filter((sourceId) =>
      comparedSet.has(sourceId),
    );
    if (
      supportingSourceIds.length === 0 ||
      supportingSourceIds.length === compared.length
    )
      return [];
    const supporting = new Set(supportingSourceIds);
    const missingSourceIds = compared.filter(
      (sourceId) => !supporting.has(sourceId),
    );
    return [
      {
        schemaVersion: OPERATION_SET_CONFLICT_SCHEMA_VERSION,
        id: stableId('operation-set-conflict', {
          operationId: operation.operationId,
          supportingSourceIds,
          missingSourceIds,
        }),
        operationId: operation.operationId,
        supportingSourceIds,
        missingSourceIds,
        evidenceIds: [...operation.evidenceIds],
      },
    ];
  });
}
