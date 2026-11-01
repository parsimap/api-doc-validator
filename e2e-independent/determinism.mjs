import { createHash } from 'node:crypto';
const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonical(value[key])]),
        )
      : value;
const stable = (value) => JSON.stringify(canonical(value));
const hash = (value) =>
  createHash('sha256').update(stable(value)).digest('hex');

// Only schema/context-specific volatility is removed. User payload dates and source content survive.
export function canonicalContracts(artifacts) {
  const sources = artifacts['sources.json']?.sources ?? [];
  const sourceIds = new Map(
    sources.map((source) => [
      source.id,
      source.kind === 'runtime/http'
        ? `runtime:${source.kind}:${source.locator}`
        : source.id,
    ]),
  );
  const evidence = artifacts['evidence-ledger.json']?.evidence ?? [];
  const evidenceIds = new Map(
    evidence.map((item) => [
      item.id,
      `evidence:${hash({ subject: item.subject, modality: item.modality, value: item.value, source: sourceIds.get(item.source.sourceId), pointer: item.source.pointer, provider: item.provenance.provider })}`,
    ]),
  );
  function walk(value, key = '') {
    if (typeof value === 'string')
      return evidenceIds.get(value) ?? sourceIds.get(value) ?? value;
    if (Array.isArray(value)) {
      const normalized = value.map((item) => walk(item));
      return [
        'evidenceIds',
        'sourceEvidenceIds',
        'inputEvidenceIds',
        'unresolvedClaimGroupIds',
        'subjectIds',
      ].includes(key)
        ? normalized.sort()
        : normalized;
    }
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((k) => [k, walk(value[k], k)]),
      );
    return value;
  }
  const contracts = Object.entries(artifacts)
    .filter(
      ([name]) =>
        name.endsWith('/planning-contract.json') ||
        name.endsWith('/resolved-contract.json'),
    )
    .map(([name, value]) => [name, walk(value)]);
  return Object.fromEntries(contracts);
}
export const determinismExclusions = [
  {
    path: 'sources.json#/sources/*[kind=runtime/http]/id',
    reason:
      'Runtime snapshot identity derives from the individual run; mapped to kind+locator.',
  },
  {
    path: 'contract evidence reference values',
    reason:
      'Runtime evidence IDs derive from volatile runtime snapshot identities; mapped by subject, modality, value, stable source, pointer and provider.',
  },
  {
    path: '*/evidenceIds and */sourceEvidenceIds order',
    reason:
      'These are ID-ordered reference sets; re-sort after mapping volatile runtime identities.',
  },
];
