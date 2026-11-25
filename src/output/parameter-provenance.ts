import type { EndpointContractProjection } from '../contracts/model.js';
import type { EvidenceLedgerSnapshot } from '../evidence/ledger.js';
import { configuredSourceIdFor } from '../evidence/configured-source.js';

/** Which sources stand behind one parameter row of the endpoint review. */
export interface ParameterProvenance {
  /** Every configured source with evidence for the parameter, as `id (kind)`. */
  sources: string[];
  /** Configured sources that state each description, by the description text. */
  descriptions: Array<{ value: string; sources: string[] }>;
}

/** Provenance per parameter, keyed by `location:name`. */
export type ParameterProvenanceMap = Record<string, ParameterProvenance>;

export function parameterKey(location: string, name: string): string {
  return `${location}:${name}`;
}

const sorted = (values: Iterable<string>): string[] =>
  [...new Set(values)].sort();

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
  // Identity is the configured source; the kind is shown with it so a reader sees what it is.
  const configuredId = (sourceId: string): string => {
    const id = configuredSourceIdFor(sourceId, sources) ?? sourceId;
    const kind = sources.get(sourceId)?.kind;
    return kind ? `${id} (${kind})` : id;
  };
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
      const labels = descriptions.get(item.value) ?? new Set<string>();
      labels.add(configuredId(item.source.sourceId));
      descriptions.set(item.value, labels);
    }
    map[parameterKey(parameter.location, parameter.name)] = {
      sources: sorted(items.map((item) => configuredId(item.source.sourceId))),
      descriptions: [...descriptions].map(([value, labels]) => ({
        value,
        sources: sorted(labels),
      })),
    };
  }
  return map;
}
