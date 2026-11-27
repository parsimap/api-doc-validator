import type { EndpointContractProjection } from '../contracts/model.js';
import type { EvidenceLedgerSnapshot } from '../evidence/ledger.js';
import { configuredSourceIdFor } from '../evidence/configured-source.js';

/** Which sources stand behind one parameter row of the endpoint review. */
export interface ParameterProvenance {
  /** Every configured source with evidence for the parameter, as `label (id)`, or `id (kind)` without a label. */
  sources: string[];
  /** Configured sources that state each description, by the description text. */
  descriptions: Array<{ value: string; sources: string[] }>;
}

/** Provenance per parameter, keyed by `location:name`. */
export type ParameterProvenanceMap = Record<string, ParameterProvenance>;

export function parameterKey(location: string, name: string): string {
  return `${location}:${name}`;
}

/**
 * The sources behind each parameter of a projected contract, identified at the configured-source
 * boundary like `contributingSourceIds` in `inventory.json`: a snapshot such as one HTML page
 * counts as the configured source it is a member of. Display labels and kinds are not identities,
 * so two configured sources with the same label or kind stay distinct. A description is attributed
 * only to the sources whose description evidence states that exact text.
 */
export function parameterProvenance(
  contract: Pick<EndpointContractProjection, 'parameters'>,
  ledger: Pick<EvidenceLedgerSnapshot, 'sources' | 'evidence'>,
): ParameterProvenanceMap {
  const sources = new Map(ledger.sources.map((source) => [source.id, source]));
  // Identity is the configured source ID. Sources are deduplicated by it and only then rendered,
  // from the configured source's own descriptor, so snapshots of different kinds that belong to one
  // configured source show as that one source.
  const configuredId = (sourceId: string): string =>
    configuredSourceIdFor(sourceId, sources) ?? sourceId;
  const render = (id: string): string => {
    const configured = sources.get(id);
    if (configured?.label && configured.label !== id)
      return `${configured.label} (${id})`;
    return configured?.kind ? `${id} (${configured.kind})` : id;
  };
  const rendered = (ids: Iterable<string>): string[] =>
    [...new Set(ids)].sort().map(render);
  const evidence = new Map(ledger.evidence.map((item) => [item.id, item]));
  const map: ParameterProvenanceMap = {};
  for (const parameter of contract.parameters) {
    const items = parameter.evidenceIds.flatMap((id) => {
      const item = evidence.get(id);
      return item ? [item] : [];
    });
    const descriptions = new Map<string, Set<string>>();
    for (const item of items) {
      if (
        item.subject.property !== 'description' ||
        typeof item.value !== 'string'
      )
        continue;
      const ids = descriptions.get(item.value) ?? new Set<string>();
      ids.add(configuredId(item.source.sourceId));
      descriptions.set(item.value, ids);
    }
    map[parameterKey(parameter.location, parameter.name)] = {
      sources: rendered(
        items.map((item) => configuredId(item.source.sourceId)),
      ),
      descriptions: [...descriptions].map(([value, ids]) => ({
        value,
        sources: rendered(ids),
      })),
    };
  }
  return map;
}
