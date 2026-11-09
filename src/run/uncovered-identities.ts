import { operationPathsMatch } from '../documented-requests.js';
import type {
  EvidenceItem,
  OperationCandidate,
  SourceDescriptor,
} from '../evidence/model.js';
import type { DocumentationContract, Endpoint } from '../types.js';

interface IdentityClaims {
  method?: EvidenceItem;
  path?: EvidenceItem;
  evidenceIds: Set<string>;
  sourceIds: Set<string>;
}

function sourceLabel(source: SourceDescriptor | undefined, id: string): string {
  return source ? `${source.label ?? source.locator} (${source.kind})` : id;
}

/** Whether an operation with a contract already covers the identity, including a concrete path under its template. */
function covered(
  method: string,
  path: string,
  endpoints: readonly Endpoint[],
): boolean {
  return endpoints.some(
    (endpoint) =>
      endpoint.method.toUpperCase() === method &&
      operationPathsMatch(endpoint.path, path),
  );
}

/**
 * Operations that some source identifies by method and path but that no candidate covers. The rule is the
 * same for every source kind: a complete identity is never dropped, and because no source supplied its
 * contract, each one is listed with a planning block instead of being probed.
 */
export function uncoveredIdentityCandidates(
  evidence: readonly EvidenceItem[],
  sources: readonly SourceDescriptor[],
  candidates: readonly OperationCandidate[],
): OperationCandidate[] {
  const candidateIds = new Set(candidates.map((candidate) => candidate.id));
  const endpoints = candidates.flatMap((candidate) =>
    candidate.contract.endpoint ? [candidate.contract.endpoint] : [],
  );
  const identities = new Map<string, IdentityClaims>();
  for (const item of evidence) {
    const operation = item.subject.operationId;
    if (
      !operation ||
      candidateIds.has(operation) ||
      item.subject.kind !== 'operation' ||
      item.state !== 'supports' ||
      (item.subject.property !== 'method' &&
        item.subject.property !== 'path') ||
      typeof item.value !== 'string'
    )
      continue;
    const claims = identities.get(operation) ?? {
      evidenceIds: new Set<string>(),
      sourceIds: new Set<string>(),
    };
    const property = item.subject.property as 'method' | 'path';
    // The lowest evidence ID wins so the result does not depend on ledger order.
    if (!claims[property] || item.id < (claims[property]?.id ?? ''))
      claims[property] = item;
    claims.evidenceIds.add(item.id);
    claims.sourceIds.add(item.source.sourceId);
    identities.set(operation, claims);
  }
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  return [...identities.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .flatMap(([operation, claims]) => {
      if (!claims.method || !claims.path) return [];
      const method = String(claims.method.value).toUpperCase();
      const path = String(claims.path.value);
      if (covered(method, path, endpoints)) return [];
      const identifiedBy = [...claims.sourceIds].sort();
      const documentationUrl = identifiedBy
        .map((id) => sourceById.get(id))
        .find((source) => source?.kind.startsWith('documentation/'))?.locator;
      const contract: DocumentationContract = {
        service: `${method} ${path}`,
        ...(documentationUrl ? { documentationUrl } : {}),
        isEndpointPage: true,
        endpoint: {
          method,
          path,
          evidence: { source: claims.path.source.pointer ?? 'evidence' },
        },
        // The same empty collections an extracted contract carries, so downstream stages need no special case.
        parameters: [],
        sampleRequests: [],
        sampleResponses: [],
        documentedResponseFields: [],
        semanticAssertions: [],
        planningBlock: {
          code: 'OPERATION_CONTRACT_UNAVAILABLE',
          reason: `No source supplied a contract for ${method} ${path}; it is identified only by ${identifiedBy
            .map((id) => sourceLabel(sourceById.get(id), id))
            .join(
              ', ',
            )}. No request was planned. Document the operation, or supply a contract for it, to validate it.`,
          identifiedBy,
        },
      };
      return [
        {
          id: operation,
          contract,
          sourceEvidenceIds: [...claims.evidenceIds].sort(),
          confidence: 'low' as const,
        },
      ];
    });
}
