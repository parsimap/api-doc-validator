import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type SourceDescriptor,
} from '../../evidence/model.js';
import { operationId, stableId } from '../../evidence/identity.js';
import type {
  JsonValue,
  ParameterContract,
  PostmanCollectionEvidence,
} from '../../types.js';
import { loadPostmanCollection, operationPathsMatch } from '../../postman.js';
import type {
  ConfiguredOperationProvider,
  EvidenceProviderResult,
  SourceInput,
} from '../contracts.js';
import {
  applyConfiguredSource,
  configuredSourceReference,
  type ConfiguredSourceReference,
} from '../configured.js';
import { credentialSafeExample } from '../../evidence/credentials.js';

const PROVIDER = { name: 'postman-collection', version: '1.0.0' } as const;

function sourceDescriptor(
  collection: PostmanCollectionEvidence,
  capturedAt: string,
  configuredSource?: ConfiguredSourceReference,
): SourceDescriptor {
  const locator =
    collection.source?.locator ?? `postman:${collection.name ?? 'collection'}`;
  const revision = collection.source?.revision ?? {
    kind: 'version' as const,
    value: stableId('snapshot', collection as unknown as JsonValue),
  };
  return applyConfiguredSource(
    {
      schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
      id: stableId('source', {
        kind: 'collection/postman',
        locator,
        revision,
        ...(configuredSource
          ? { configuredSourceId: configuredSource.id }
          : {}),
      }),
      kind: 'collection/postman',
      locator,
      revision,
      capturedAt,
      provider: PROVIDER,
    },
    configuredSource,
  );
}

function evidenceItem(
  source: SourceDescriptor,
  operation: string,
  kind: string,
  property: string,
  value: JsonValue,
  pointer: string,
  path?: string[],
): EvidenceItem {
  const subject = {
    id: path?.length
      ? `${operation}#${kind.replace(/^operation-/, '')}:${path.join(':')}:${property}`
      : `${operation}#${property}`,
    kind,
    operationId: operation,
    property,
    path,
  };
  return {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id: stableId('evidence', {
      sourceId: source.id,
      subjectId: subject.id,
      value,
      pointer,
    }),
    subject,
    modality: 'declared',
    state: 'supports',
    value,
    source: { sourceId: source.id, locator: source.locator, pointer },
    provenance: { provider: PROVIDER.name, capturedAt: source.capturedAt },
  };
}

function parameterEvidence(
  source: SourceDescriptor,
  operation: string,
  parameter: ParameterContract,
  requestIndex: number,
  parameterIndex: number,
): EvidenceItem[] {
  const location = parameter.location ?? 'query';
  const base = `requests/${requestIndex}/parameters/${parameterIndex}`;
  const path = [location, parameter.name];
  const items = [
    evidenceItem(
      source,
      operation,
      'operation-parameter',
      'location',
      location,
      `${base}/location`,
      path,
    ),
  ];
  if (parameter.example !== undefined) {
    items.push(
      evidenceItem(
        source,
        operation,
        'operation-parameter',
        'example',
        credentialSafeExample(parameter.name, parameter.example) as JsonValue,
        `${base}/example`,
        path,
      ),
    );
  }
  if (parameter.allowedValues?.length)
    items.push(
      evidenceItem(
        source,
        operation,
        'operation-parameter',
        'enum',
        parameter.allowedValues,
        `${base}/allowedValues`,
        path,
      ),
    );
  if (parameter.description)
    items.push(
      evidenceItem(
        source,
        operation,
        'operation-parameter',
        'description',
        parameter.description,
        `${base}/description`,
        path,
      ),
    );
  return items;
}

export const postmanCollectionProvider: ConfiguredOperationProvider = {
  name: PROVIDER.name,
  version: PROVIDER.version,
  requiresOperationTargets: true,
  async prepareOperationSource(source, credentialLocations) {
    return {
      kind: source.kind,
      postmanCollection: await loadPostmanCollection(
        source.location,
        credentialLocations,
      ),
      configuredSource: configuredSourceReference(source),
    };
  },
  canHandle(input: SourceInput) {
    if (!input.postmanCollection) return false;
    return input.kind === 'collection/postman'
      ? {
          score: 1,
          reason: 'input is explicitly identified as a Postman collection',
        }
      : {
          score: 0.5,
          reason: 'input includes normalized Postman collection evidence',
        };
  },
  async extract(input, context): Promise<EvidenceProviderResult> {
    const collection = input.postmanCollection;
    if (!collection)
      throw new Error(
        'Postman collection provider requires a normalized collection',
      );
    const source = sourceDescriptor(
      collection,
      context.capturedAt,
      input.configuredSource,
    );
    const ambiguousRequests: number[] = [];
    const evidence = collection.requests.flatMap((request, requestIndex) => {
      if (!request.method || !request.path) return [];
      const targets = (input.operationTargets ?? []).filter(
        (target) =>
          target.method.toUpperCase() === request.method?.toUpperCase() &&
          operationPathsMatch(target.path, request.path ?? ''),
      );
      if (targets.length > 1) ambiguousRequests.push(requestIndex);
      const identities = targets.length
        ? targets.map((target) => operationId(target.method, target.path))
        : [operationId(request.method, request.path)];
      return identities.flatMap((operation) => [
        evidenceItem(
          source,
          operation,
          'operation',
          'method',
          request.method?.toUpperCase() ?? 'GET',
          `requests/${requestIndex}/method`,
        ),
        evidenceItem(
          source,
          operation,
          'operation',
          'path',
          targets.find(
            (target) => operationId(target.method, target.path) === operation,
          )?.path ??
            request.path ??
            '/',
          `requests/${requestIndex}/path`,
        ),
        ...(request.parameters ?? []).flatMap((parameter, parameterIndex) =>
          parameterEvidence(
            source,
            operation,
            parameter,
            requestIndex,
            parameterIndex,
          ),
        ),
      ]);
    });
    return {
      source,
      ...(collection.credentialLiterals?.length
        ? { runtimeSecrets: collection.credentialLiterals }
        : {}),
      operationCandidates: [],
      evidence,
      diagnostics: [
        {
          code: 'POSTMAN_COLLECTION_NORMALIZED',
          severity: 'info',
          message: `Normalized ${collection.requests.length} Postman requests as declared evidence.`,
          sourceId: source.id,
          details: {
            requestCount: collection.requests.length,
            evidenceItemCount: evidence.length,
          },
        },
        ...ambiguousRequests.map((requestIndex) => ({
          code: 'AMBIGUOUS_POSTMAN_OPERATION_MATCH',
          severity: 'warning' as const,
          message:
            'A Postman request matched multiple discovered operation identities.',
          sourceId: source.id,
          details: { requestIndex },
        })),
      ],
      completeness: evidence.length ? 'partial' : 'unavailable',
      operationSetComplete:
        ambiguousRequests.length === 0 &&
        collection.requests.every((request) =>
          Boolean(request.method && request.path && request.rawUrl),
        ),
    };
  },
};
