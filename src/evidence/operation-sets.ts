import { configuredSourceIdFor } from './configured-source.js';
import { stableId } from './identity.js';
import { globPattern } from '../core/glob.js';
import type { EvidenceLedgerSnapshot } from './ledger.js';
import type { EvidenceItem, ExtractionResult } from './model.js';

export const OPERATION_SET_CONFLICT_SCHEMA_VERSION = '1.1.0' as const;

export interface OperationSupport {
  operationId: string;
  sourceIds: string[];
  evidenceIds: string[];
}

/**
 * How an operation that some compared sources identify differs from a source that does not, after
 * both sides are normalized to a route shape (see `routeShape`):
 *
 * - `outside-coverage`: the route is outside what the source covers, so its absence there is not a
 *   disagreement about the operation. A source's coverage is its declared `coverage.paths`, or,
 *   when it declares none, the routes it documents.
 * - `missing-in-coverage`: the source declares coverage that includes the route, yet documents
 *   nothing on it, so the operation is missing from a source that should have it.
 * - `method-difference`: the source documents the same route with other methods only, so the two
 *   sources disagree about which methods the route accepts.
 * - `spelling-difference`: the source documents the same method and route under another spelling,
 *   such as `{id}` for `{userId}` or a trailing slash. It is probably the same operation, but each
 *   spelling's contract is built without the other source's evidence.
 */
export type OperationSetDifferenceKind =
  | 'outside-coverage'
  | 'missing-in-coverage'
  | 'method-difference'
  | 'spelling-difference';

export interface OperationSetConflict {
  schemaVersion: typeof OPERATION_SET_CONFLICT_SCHEMA_VERSION;
  id: string;
  operationId: string;
  kind: OperationSetDifferenceKind;
  /** Whether the difference needs review before publication; only `outside-coverage` does not. */
  requiresReview: boolean;
  supportingSourceIds: string[];
  missingSourceIds: string[];
  /** Operations the missing sources document on the same route, for the review-requiring kinds. */
  relatedOperationIds: string[];
  evidenceIds: string[];
}

/**
 * An operation's route reduced to what identifies it across sources: the method, and the path with
 * placeholder names erased, repeated slashes collapsed and any trailing slash removed. Two
 * operations with the same shape are the same operation spelled differently.
 */
export function routeShape(
  operationId: string,
): { method: string; route: string } | undefined {
  const match = /^operation:([^:]+):(\/.*)$/.exec(operationId);
  if (!match) return undefined;
  const route =
    match[2]
      .replace(/\{[^{}/]*\}/g, '{}')
      .replace(/\/{2,}/g, '/')
      .replace(/(.)\/$/, '$1') || '/';
  return { method: match[1], route };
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

/** The coverage each configured source declares, by source ID. */
export function declaredCoverage(
  sources: ReadonlyArray<{ id: string; coverage?: { paths: string[] } }>,
): Map<string, readonly string[]> {
  return new Map(
    sources.flatMap((source) =>
      source.coverage?.paths.length ? [[source.id, source.coverage.paths]] : [],
    ),
  );
}

/**
 * The declared coverage of each source as a route test. Patterns are globs over route shapes, with
 * placeholder names normalized as in `routeShape`, so `/orders/{id}` and `/orders/*` both cover
 * `/orders/{orderId}`.
 */
function coverageMatchers(
  coverage: ReadonlyMap<string, readonly string[]>,
): Map<string, (route: string) => boolean> {
  return new Map(
    [...coverage].map(([sourceId, paths]) => {
      const patterns = paths.map((path) =>
        globPattern(routeShape(`operation:any:${path}`)?.route ?? path),
      );
      return [
        sourceId,
        (route: string) => patterns.some((pattern) => pattern.test(route)),
      ];
    }),
  );
}

/**
 * Records operations present in only a subset of the compared configured sources, classified by
 * how each missing source differs (see `OperationSetDifferenceKind`). Callers compare the examined
 * sources (see `examinedSourceIds`), so a source that could not be read is not reported as missing
 * an operation. One entry is recorded per operation and kind.
 */
export function findOperationSetConflicts(
  support: readonly OperationSupport[],
  configuredSourceIds: readonly string[],
  coverage: ReadonlyMap<string, readonly string[]> = new Map(),
): OperationSetConflict[] {
  const covers = coverageMatchers(coverage);
  const compared = [...new Set(configuredSourceIds)].sort();
  if (compared.length < 2) return [];
  const comparedSet = new Set(compared);
  // The operations each compared source identifies.
  const bySource = new Map(compared.map((id) => [id, [] as string[]]));
  for (const operation of support)
    for (const sourceId of operation.sourceIds)
      bySource.get(sourceId)?.push(operation.operationId);
  const classify = (
    operationId: string,
    sourceId: string,
  ): { kind: OperationSetDifferenceKind; related: string[] } => {
    const shape = routeShape(operationId);
    const others = (bySource.get(sourceId) ?? []).flatMap((other) => {
      const otherShape = routeShape(other);
      return otherShape && shape && otherShape.route === shape.route
        ? [{ id: other, method: otherShape.method }]
        : [];
    });
    const sameMethod = others.filter((other) => other.method === shape?.method);
    if (sameMethod.length)
      return {
        kind: 'spelling-difference',
        related: sameMethod.map((other) => other.id),
      };
    if (others.length)
      return {
        kind: 'method-difference',
        related: others.map((other) => other.id),
      };
    const declared = covers.get(sourceId);
    return {
      kind:
        declared && shape && declared(shape.route)
          ? 'missing-in-coverage'
          : 'outside-coverage',
      related: [],
    };
  };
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
    const byKind = new Map<
      OperationSetDifferenceKind,
      { missing: string[]; related: Set<string> }
    >();
    for (const sourceId of compared) {
      if (supporting.has(sourceId)) continue;
      const { kind, related } = classify(operation.operationId, sourceId);
      const entry = byKind.get(kind) ?? { missing: [], related: new Set() };
      entry.missing.push(sourceId);
      for (const id of related) entry.related.add(id);
      byKind.set(kind, entry);
    }
    return [...byKind]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([kind, entry]): OperationSetConflict => {
        const missingSourceIds = entry.missing;
        return {
          schemaVersion: OPERATION_SET_CONFLICT_SCHEMA_VERSION,
          id: stableId('operation-set-conflict', {
            operationId: operation.operationId,
            kind,
            supportingSourceIds,
            missingSourceIds,
          }),
          operationId: operation.operationId,
          kind,
          requiresReview: kind !== 'outside-coverage',
          supportingSourceIds,
          missingSourceIds,
          relatedOperationIds: [...entry.related].sort(),
          evidenceIds: [...operation.evidenceIds],
        };
      });
  });
}

/** How many operation-set differences need review; `outside-coverage` differences do not. */
export function reviewedSetConflicts(
  conflicts: readonly OperationSetConflict[],
): number {
  return conflicts.filter((conflict) => conflict.requiresReview).length;
}
