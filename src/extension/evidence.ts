import { operationId, sha256, stableId } from '../evidence/identity.js';
import { contractFacts } from '../evidence/manual-overrides.js';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type EvidenceModality,
  type EvidenceState,
  type EvidenceSubject,
  type OperationCandidate,
  type SourceDescriptor,
  type SourceScope,
} from '../evidence/model.js';
import type { DocumentationContract, JsonValue } from '../types.js';
import { normalizeDocumentedContractValues } from '../value-normalization.js';

export interface ConfiguredSourceReference {
  id: string;
  label?: string;
  environment?: string;
}

function applyConfiguredSource(
  descriptor: SourceDescriptor,
  reference?: ConfiguredSourceReference,
): SourceDescriptor {
  if (!reference) return descriptor;
  return Object.fromEntries(
    Object.entries({
      ...descriptor,
      label: descriptor.label ?? reference.label,
      scope: reference.environment
        ? { ...descriptor.scope, environment: reference.environment }
        : descriptor.scope,
      lineage: [
        ...(descriptor.lineage ?? []),
        { relation: 'member-of', sourceId: reference.id },
      ],
    }).filter(([, value]) => value !== undefined),
  ) as unknown as SourceDescriptor;
}

export interface SourceDescriptorInput {
  kind: string;
  locator: string;
  /** A revision object, or the snapshot text whose SHA-256 becomes the revision. */
  revision: { kind: string; value: string } | { text: string };
  capturedAt: string;
  provider: { name: string; version: string };
  label?: string;
  scope?: SourceScope;
  /** The configured source this snapshot belongs to, from the adapter or provider input. */
  configuredSource?: ConfiguredSourceReference;
}

/**
 * Builds one immutable source snapshot. Its identity covers kind, locator, revision, and configured
 * source, so the same document under two configured sources stays two sources.
 */
export function createSourceDescriptor(
  input: SourceDescriptorInput,
): SourceDescriptor {
  const revision =
    'text' in input.revision
      ? { kind: 'sha256', value: sha256(input.revision.text) }
      : { ...input.revision };
  const configuredSourceId = input.configuredSource?.id;
  const descriptor: SourceDescriptor = {
    schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
    id: stableId('source', {
      kind: input.kind,
      locator: input.locator,
      revision,
      ...(configuredSourceId ? { configuredSourceId } : {}),
    }),
    kind: input.kind,
    locator: input.locator,
    revision,
    capturedAt: input.capturedAt,
    provider: { name: input.provider.name, version: input.provider.version },
  };
  if (input.label) descriptor.label = input.label;
  if (input.scope) descriptor.scope = { ...input.scope };
  return applyConfiguredSource(descriptor, input.configuredSource);
}

export interface EvidenceItemInput {
  source: SourceDescriptor;
  subject: EvidenceSubject;
  value?: JsonValue;
  pointer?: string;
  /** Defaults to `declared`; `decided` is reserved for explicit human and configured decisions. */
  modality?: EvidenceModality;
  state?: EvidenceState;
  adapter?: string;
  derivation?: { ruleId: string; inputEvidenceIds: string[] };
  /** Namespaced keys such as `vendor:key`. */
  metadata?: Record<string, JsonValue>;
}

/** Builds one evidence item whose ID is stable for the same source, subject, modality, and value. */
export function createEvidenceItem(input: EvidenceItemInput): EvidenceItem {
  const modality = input.modality ?? 'declared';
  const item: EvidenceItem = {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id: stableId('evidence', {
      sourceId: input.source.id,
      subjectId: input.subject.id,
      modality,
      value: input.value ?? null,
    }),
    subject: structuredClone(input.subject),
    modality,
    state: input.state ?? 'supports',
    source: {
      sourceId: input.source.id,
      locator: input.source.locator,
      pointer: input.pointer,
    },
    provenance: {
      provider: input.source.provider.name,
      capturedAt: input.source.capturedAt,
    },
  };
  if (input.value !== undefined) item.value = structuredClone(input.value);
  if (input.adapter) item.provenance.adapter = input.adapter;
  if (input.derivation) item.derivation = structuredClone(input.derivation);
  if (input.metadata) item.metadata = structuredClone(input.metadata);
  return item;
}

/** Subject helpers that match the identities built-in providers use, so claims group across sources. */
export const subjects = {
  operation(
    method: string,
    path: string,
    property: 'method' | 'path' | 'service',
  ): EvidenceSubject {
    const operation = operationId(method, path);
    return {
      id: `${operation}#${property}`,
      kind: 'operation',
      operationId: operation,
      property,
    };
  },
  parameter(
    method: string,
    path: string,
    location: string,
    name: string,
    property: string,
  ): EvidenceSubject {
    const operation = operationId(method, path);
    return {
      id: `${operation}#parameter:${location}:${name}:${property}`,
      kind: 'operation-parameter',
      operationId: operation,
      property,
      path: [location, name],
    };
  },
  responseField(
    method: string,
    path: string,
    fieldPath: string,
    property: string,
  ): EvidenceSubject {
    const operation = operationId(method, path);
    return {
      id: `${operation}#response-field:${fieldPath}:${property}`,
      kind: 'operation-response-field',
      operationId: operation,
      property,
      path: [fieldPath],
    };
  },
};

export interface DeclaredContract {
  candidate: OperationCandidate;
  evidence: EvidenceItem[];
}

/**
 * Turns one documented contract into declared evidence and an operation candidate, using the same
 * subject identities and value normalization as built-in providers.
 */
export function declaredContractEvidence(input: {
  source: SourceDescriptor;
  contract: DocumentationContract;
  adapter?: string;
  confidence?: OperationCandidate['confidence'];
}): DeclaredContract {
  if (!input.contract.endpoint?.method || !input.contract.endpoint.path)
    throw new TypeError(
      'A declared contract needs endpoint.method and endpoint.path',
    );
  const contract = normalizeDocumentedContractValues(
    structuredClone({
      parameters: [],
      documentedResponseFields: [],
      sampleRequests: [],
      sampleResponses: [],
      ...input.contract,
      endpoint: {
        ...input.contract.endpoint,
        method: input.contract.endpoint.method.toUpperCase(),
      },
    }),
  );
  const evidence = [...contractFacts(contract).values()].map((fact) =>
    createEvidenceItem({
      source: input.source,
      subject: fact.subject,
      value: fact.value,
      pointer: fact.pointer,
      adapter: input.adapter,
    }),
  );
  return {
    candidate: {
      id: operationId(contract.endpoint.method, contract.endpoint.path),
      contract,
      sourceEvidenceIds: evidence.map((item) => item.id).sort(),
      confidence: input.confidence ?? 'medium',
    },
    evidence,
  };
}
