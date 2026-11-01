import type {
  EvidenceBacked,
  EndpointContractProjection,
} from '../contracts/model.js';
import type { EvidenceLedgerSnapshot } from '../evidence/ledger.js';
import type { EvidenceItem, SourceDescriptor } from '../evidence/model.js';
import type {
  PlanningContractProjection,
  ReconciliationResolution,
} from '../reconciliation/planning.js';
import type { ResolvedContractProjection } from '../reconciliation/resolved.js';
import { configuredSourceIdFor } from '../sources/configured.js';
import { SOURCE_MAP_SCHEMA_VERSION } from './artifact-schemas.js';
import type { CoreArtifactReferences } from './core-artifacts.js';

export { SOURCE_MAP_SCHEMA_VERSION } from './artifact-schemas.js';

export interface SourceMapFact {
  /** Output-relative contract projection that holds the fact. */
  artifact: string;
  stage: 'planning' | 'resolved';
  /** JSON pointer to the fact inside the projection artifact. */
  pointer: string;
  subjectIds: string[];
  evidenceIds: string[];
  resolutions: Array<
    Pick<
      ReconciliationResolution,
      'claimGroupId' | 'ruleId' | 'status' | 'reason'
    >
  >;
}

export interface SourceMapArtifact {
  schemaVersion: typeof SOURCE_MAP_SCHEMA_VERSION;
  operationId: string;
  contracts: Array<{
    stage: 'planning' | 'resolved';
    artifact: string;
    canonical: boolean;
  }>;
  sources: Array<{
    sourceId: string;
    configuredSourceId?: string;
    kind: string;
    locator: string;
    provider: string;
    label?: string;
  }>;
  evidence: Array<{
    evidenceId: string;
    sourceId: string;
    subjectId: string;
    modality: EvidenceItem['modality'];
    pointer?: string;
    provider: string;
    adapter?: string;
  }>;
  facts: SourceMapFact[];
}

function contractFacts(
  contract: EndpointContractProjection,
): Array<{ pointer: string; fact: EvidenceBacked }> {
  const facts: Array<{ pointer: string; fact: EvidenceBacked }> = [
    { pointer: '/contract/operation', fact: contract.operation },
  ];
  if (contract.authentication)
    facts.push({
      pointer: '/contract/authentication',
      fact: contract.authentication,
    });
  contract.parameters.forEach((parameter, index) =>
    facts.push({ pointer: `/contract/parameters/${index}`, fact: parameter }),
  );
  contract.requestExamples.forEach((example, index) =>
    facts.push({
      pointer: `/contract/requestExamples/${index}`,
      fact: example,
    }),
  );
  contract.response.examples.forEach((example, index) =>
    facts.push({
      pointer: `/contract/response/examples/${index}`,
      fact: example,
    }),
  );
  contract.response.fields.forEach((field, index) =>
    facts.push({ pointer: `/contract/response/fields/${index}`, fact: field }),
  );
  if (contract.response.binary)
    facts.push({
      pointer: '/contract/response/binary',
      fact: contract.response.binary,
    });
  if (contract.applicationStatus)
    facts.push({
      pointer: '/contract/applicationStatus',
      fact: contract.applicationStatus,
    });
  contract.response.variants?.forEach((variant, index) =>
    facts.push({
      pointer: `/contract/response/variants/${index}`,
      fact: variant,
    }),
  );
  if (contract.metadata)
    facts.push({ pointer: '/contract/metadata', fact: contract.metadata });
  if (contract.requestBody)
    facts.push({
      pointer: '/contract/requestBody',
      fact: contract.requestBody,
    });
  if (contract.security)
    facts.push({ pointer: '/contract/security', fact: contract.security });
  if (contract.servers)
    facts.push({ pointer: '/contract/servers', fact: contract.servers });
  contract.semanticAssertions.forEach((assertion, index) =>
    facts.push({
      pointer: `/contract/semanticAssertions/${index}`,
      fact: assertion,
    }),
  );
  for (const section of ['parameters', 'responses', 'semantics'] as const) {
    facts.push({
      pointer: `/contract/completeness/${section}`,
      fact: contract.completeness[section],
    });
  }
  contract.behavioralStatements.forEach((statement, index) =>
    facts.push({
      pointer: `/contract/behavioralStatements/${index}`,
      fact: statement,
    }),
  );
  contract.referencedUrls.forEach((reference, index) =>
    facts.push({
      pointer: `/contract/referencedUrls/${index}`,
      fact: reference,
    }),
  );
  return facts;
}

/**
 * Builds the stable provenance projection for one operation: every contract fact points to the
 * ledger evidence, sources, and reconciliation rules behind it, without parser internals.
 */
export function buildSourceMap(
  operationId: string,
  planning: readonly PlanningContractProjection[],
  resolved: readonly ResolvedContractProjection[],
  ledger: EvidenceLedgerSnapshot,
  references: Pick<
    CoreArtifactReferences,
    'planningContracts' | 'resolvedContracts'
  >,
): SourceMapArtifact {
  const evidenceById = new Map(ledger.evidence.map((item) => [item.id, item]));
  const sourcesById = new Map<string, SourceDescriptor>(
    ledger.sources.map((source) => [source.id, source]),
  );
  const referencedEvidence = new Map<string, EvidenceItem>();
  const contracts: SourceMapArtifact['contracts'] = [];
  const facts: SourceMapFact[] = [];

  const visit = (
    stage: 'planning' | 'resolved',
    projection: PlanningContractProjection | ResolvedContractProjection,
    reference: { artifact: string; canonical: boolean },
  ) => {
    contracts.push({
      stage,
      artifact: reference.artifact,
      canonical: reference.canonical,
    });
    for (const { pointer, fact } of contractFacts(projection.contract)) {
      const items = fact.evidenceIds
        .map((id) => evidenceById.get(id))
        .filter((item): item is EvidenceItem => item !== undefined);
      const evidenceIds = items.map((item) => item.id);
      const subjectIds = [
        ...new Set(items.map((item) => item.subject.id)),
      ].sort();
      const subjects = new Set(subjectIds);
      const resolutions = projection.reconciliationBasis
        .filter((resolution) =>
          resolution.evidenceIds.some((id) =>
            subjects.has(evidenceById.get(id)?.subject.id ?? ''),
          ),
        )
        .map(({ claimGroupId, ruleId, status, reason }) => ({
          claimGroupId,
          ruleId,
          status,
          reason,
        }));
      items.forEach((item) => referencedEvidence.set(item.id, item));
      facts.push({
        artifact: reference.artifact,
        stage,
        pointer,
        subjectIds,
        evidenceIds,
        resolutions,
      });
    }
  };
  planning.forEach((projection, index) => {
    const reference = references.planningContracts.filter(
      (entry) => entry.operationId === operationId,
    )[index];
    if (reference) visit('planning', projection, reference);
  });
  resolved.forEach((projection, index) => {
    const reference = references.resolvedContracts.filter(
      (entry) => entry.operationId === operationId,
    )[index];
    if (reference) visit('resolved', projection, reference);
  });

  // Evidence IDs are unique, so this orders exactly as a default string sort of the IDs.
  const evidence = [...referencedEvidence.values()]
    .sort((left, right) => (left.id < right.id ? -1 : 1))
    .map((item) => {
      return {
        evidenceId: item.id,
        sourceId: item.source.sourceId,
        subjectId: item.subject.id,
        modality: item.modality,
        pointer: item.source.pointer,
        provider: item.provenance.provider,
        adapter: item.provenance.adapter,
      };
    });
  const sourceIds = [...new Set(evidence.map((item) => item.sourceId))].sort();
  return {
    schemaVersion: SOURCE_MAP_SCHEMA_VERSION,
    operationId,
    contracts,
    sources: sourceIds.flatMap((sourceId) => {
      const source = sourcesById.get(sourceId);
      if (!source) return [];
      const configuredSourceId = configuredSourceIdFor(sourceId, sourcesById);
      return [
        {
          sourceId,
          configuredSourceId:
            configuredSourceId !== sourceId ? configuredSourceId : undefined,
          kind: source.kind,
          locator: source.locator,
          provider: source.provider.name,
          label: source.label,
        },
      ];
    }),
    evidence,
    facts,
  };
}
