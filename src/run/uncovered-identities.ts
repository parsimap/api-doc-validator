import { operationPathsMatch } from '../documented-requests.js';
import type {
  EvidenceItem,
  OperationCandidate,
  SourceDescriptor,
} from '../evidence/model.js';
import type {
  DocumentationContract,
  Endpoint,
  JsonValue,
  ParameterContract,
} from '../types.js';
import { isSettledLocation } from '../contracts/parameter-locations.js';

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

/** The lowest-ID supporting value of each parameter property, so the result does not depend on ledger order. */
function firstValues(
  items: readonly EvidenceItem[],
): Map<string, EvidenceItem> {
  const first = new Map<string, EvidenceItem>();
  for (const item of items) {
    const current = first.get(item.subject.property);
    if (!current || item.id < current.id)
      first.set(item.subject.property, item);
  }
  return first;
}

/** The settled location an item's subject states, if any. */
function statedLocation(item: EvidenceItem): string | undefined {
  const location = String(item.subject.path?.[0]);
  return isSettledLocation(location) ? location : undefined;
}

/**
 * The locations a name has, when the sources that locate it agree; undefined when no source locates
 * it or sources disagree. A source that declares `selector` in the query and in a header declares
 * two parameters, and a source that states only one of those locations corroborates that subset
 * rather than contradicting it. Sources disagree when neither's set contains the other's, such as
 * one placing `selector` only in the query and another only in a header; that leaves it unsettled.
 */
function agreedLocations(items: readonly EvidenceItem[]): string[] | undefined {
  const bySource = new Map<string, Set<string>>();
  for (const item of items) {
    const location = statedLocation(item);
    if (!location) continue;
    const locations = bySource.get(item.source.sourceId) ?? new Set<string>();
    locations.add(location);
    bySource.set(item.source.sourceId, locations);
  }
  const sets = [...bySource.values()];
  if (!sets.length) return undefined;
  const widest = sets.reduce((a, b) => (b.size > a.size ? b : a));
  const nested = sets.every((locations) =>
    [...locations].every((location) => widest.has(location)),
  );
  return nested ? [...widest].sort() : undefined;
}

function parameterRow(
  name: string,
  location: string | undefined,
  items: readonly EvidenceItem[],
): ParameterContract {
  const values = firstValues(items);
  const example = values.get('example')?.value;
  const allowedValues = values.get('enum')?.value;
  const description = values.get('description')?.value;
  const parameter: ParameterContract = {
    name,
    location: location as ParameterContract['location'],
  };
  if (example !== undefined) parameter.example = example as JsonValue;
  if (Array.isArray(allowedValues)) parameter.allowedValues = allowedValues;
  if (typeof description === 'string') parameter.description = description;
  return parameter;
}

/**
 * Parameter rows seeded from the operation's own parameter evidence. A name gets one row per
 * location its sources agree on, matching the `(location, name)` identity of its evidence subjects
 * and claim groups; a row takes the facts stated at its location and those stated with no
 * location. A name whose sources state no location, or disagree, gets one row without a location,
 * so the operation is not planned until reconciliation settles it.
 */
function evidenceParameters(
  operation: string,
  evidence: readonly EvidenceItem[],
): { parameters: ParameterContract[]; evidenceIds: string[] } {
  const byName = new Map<string, EvidenceItem[]>();
  for (const item of evidence) {
    if (
      item.subject.operationId !== operation ||
      item.subject.kind !== 'operation-parameter' ||
      item.state !== 'supports' ||
      typeof item.subject.path?.[1] !== 'string'
    )
      continue;
    const name = item.subject.path[1];
    byName.set(name, [...(byName.get(name) ?? []), item]);
  }
  const parameters = [...byName.keys()].sort().flatMap((name) => {
    const items = byName.get(name) ?? [];
    const locations = agreedLocations(items);
    if (!locations) return [parameterRow(name, undefined, items)];
    return locations.map((location) =>
      parameterRow(
        name,
        location,
        items.filter((item) => {
          const stated = statedLocation(item);
          return stated === undefined || stated === location;
        }),
      ),
    );
  });
  const evidenceIds = [...byName.values()].flat().map((item) => item.id);
  return { parameters, evidenceIds };
}

/** Method and path claims for each operation that no candidate covers, keyed by operation ID. */
function identityClaims(
  evidence: readonly EvidenceItem[],
  candidateIds: ReadonlySet<string>,
): Map<string, IdentityClaims> {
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
  return identities;
}

/**
 * Operations that some source identifies by method and path but that no candidate covers. The rule is the
 * same for every source kind: a complete identity is never dropped. Its contract is seeded from the
 * parameter evidence that any source gives for it; with none, it is listed with a planning block
 * instead of being probed, and planning applies the same safety rules to the rest.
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
  const identities = identityClaims(evidence, candidateIds);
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
      const seeded = evidenceParameters(operation, evidence);
      const contract: DocumentationContract = {
        service: `${method} ${path}`,
        ...(documentationUrl ? { documentationUrl } : {}),
        isEndpointPage: true,
        endpoint: {
          method,
          path,
          evidence: { source: claims.path.source.pointer ?? 'evidence' },
        },
        // The same collections an extracted contract carries, so downstream stages need no special case.
        parameters: seeded.parameters,
        sampleRequests: [],
        sampleResponses: [],
        documentedResponseFields: [],
        semanticAssertions: [],
      };
      if (!seeded.parameters.length)
        contract.planningBlock = {
          code: 'OPERATION_CONTRACT_UNAVAILABLE',
          reason: `No source supplied a contract for ${method} ${path}; it is identified only by ${identifiedBy
            .map((id) => sourceLabel(sourceById.get(id), id))
            .join(
              ', ',
            )}. No request was planned. Document the operation, or supply a contract for it, to validate it.`,
          identifiedBy,
        };
      return [
        {
          id: operation,
          contract,
          sourceEvidenceIds: [
            ...new Set([...claims.evidenceIds, ...seeded.evidenceIds]),
          ].sort(),
          confidence: 'low' as const,
        },
      ];
    });
}
