import type { EndpointContractProjection } from '../contracts/model.js';
import type { EvidenceLedgerSnapshot } from '../evidence/ledger.js';
import type { SourceDescriptor } from '../evidence/model.js';

/** Which sources stand behind one parameter row of the endpoint review. */
export interface ParameterProvenance {
  /** Every source with evidence for the parameter, by label. */
  sources: string[];
  /** Sources that state each description, by the description text. */
  descriptions: Array<{ value: string; sources: string[] }>;
}

/** Provenance per parameter, keyed by `location:name`. */
export type ParameterProvenanceMap = Record<string, ParameterProvenance>;

export function parameterKey(location: string, name: string): string {
  return `${location}:${name}`;
}

function sourceLabel(source: SourceDescriptor | undefined): string {
  return source?.label ?? source?.kind ?? 'unknown source';
}

const sorted = (values: Iterable<string>): string[] =>
  [...new Set(values)].sort();

/**
 * The sources behind each parameter of a projected contract. A description is attributed only to
 * the sources whose description evidence states that exact text.
 */
export function parameterProvenance(
  contract: Pick<EndpointContractProjection, 'parameters'>,
  ledger: Pick<EvidenceLedgerSnapshot, 'sources' | 'evidence'>,
): ParameterProvenanceMap {
  const sources = new Map(ledger.sources.map((source) => [source.id, source]));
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
      labels.add(sourceLabel(sources.get(item.source.sourceId)));
      descriptions.set(item.value, labels);
    }
    map[parameterKey(parameter.location, parameter.name)] = {
      sources: sorted(
        items.map((item) => sourceLabel(sources.get(item.source.sourceId))),
      ),
      descriptions: [...descriptions].map(([value, labels]) => ({
        value,
        sources: sorted(labels),
      })),
    };
  }
  return map;
}
