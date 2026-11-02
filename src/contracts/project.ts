import type { ClaimGroup } from '../evidence/claim-groups.js';
import type { EvidenceItem, OperationCandidate } from '../evidence/model.js';
import { operationId } from '../evidence/identity.js';
import { impliedContainerType } from '../path-model.js';
import { definedOnly } from '../util.js';
import type { ReconciliationResolution } from '../reconciliation/planning.js';
import type {
  BodyContent,
  DocumentationContract,
  JsonValue,
  ResponseField,
  SecurityRequirement,
} from '../types.js';

import {
  ENDPOINT_CONTRACT_SCHEMA_VERSION,
  type CompletenessStatus,
  type ContractParameter,
  type ContractResponseField,
  type ContractStage,
  type EndpointContractProjection,
  type ParameterLocation,
  type PathConfidence,
} from './model.js';

const LOCATIONS = new Set<ParameterLocation>([
  'path',
  'query',
  'header',
  'cookie',
  'body',
  'unknown',
]);
const PATH_CONFIDENCE = new Set<PathConfidence>([
  'explicit',
  'structural-root',
  'structural-parent',
  'synthetic-array-item',
  'unresolved',
]);

function evidenceFor(
  evidence: readonly EvidenceItem[],
  operation: string,
  predicate: (item: EvidenceItem) => boolean,
  fallback: readonly string[],
): string[] {
  const ids = evidence
    .filter((item) => item.subject.operationId === operation && predicate(item))
    .map((item) => item.id);
  return ids.length ? [...new Set(ids)].sort() : [...fallback];
}

function completenessStatus(value: unknown): CompletenessStatus {
  return value === 'complete' || value === 'partial' || value === 'unavailable'
    ? value
    : 'unavailable';
}

function responseField(
  field: ResponseField,
  evidenceIds: string[],
): ContractResponseField {
  return {
    name: field.name,
    path: field.path ?? null,
    pathSegments: field.pathSegments
      ? structuredClone(field.pathSegments)
      : undefined,
    pathConfidence: PATH_CONFIDENCE.has(field.pathConfidence as PathConfidence)
      ? (field.pathConfidence as PathConfidence)
      : 'unresolved',
    type: field.type,
    itemsType: field.itemsType,
    nullable: field.nullable,
    required: field.required,
    description: field.description,
    example: field.example,
    enum: field.allowedValues
      ? structuredClone(field.allowedValues)
      : undefined,
    synthetic: field.synthetic,
    evidenceIds,
  };
}

function sourceStatus(
  contract: DocumentationContract,
  key: 'parameters' | 'responses' | 'semantics',
): CompletenessStatus {
  const section = contract.sourceCompleteness?.[key];
  return completenessStatus(
    section && typeof section === 'object' && 'status' in section
      ? section.status
      : undefined,
  );
}

export function projectEndpointContract(
  candidate: OperationCandidate,
  groups: readonly ClaimGroup[],
  resolutions: readonly ReconciliationResolution[],
  stage: ContractStage,
  evidence: readonly EvidenceItem[] = [],
): EndpointContractProjection {
  const legacy = candidate.contract;
  if (!legacy.endpoint)
    throw new Error(
      `Operation candidate ${candidate.id} has no endpoint identity`,
    );
  const operation = operationId(legacy.endpoint.method, legacy.endpoint.path);
  const fallback = candidate.sourceEvidenceIds;
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const resolutionBySubject = new Map(
    resolutions.flatMap((resolution) => {
      const group = groupById.get(resolution.claimGroupId);
      return group ? [[group.subject.id, resolution] as const] : [];
    }),
  );
  // Subjects this projection has a slot for; a selection outside this set cannot be materialized.
  const materialized = new Set<string>([
    `${operation}#method`,
    `${operation}#path`,
  ]);
  const projectedValue = <T extends JsonValue>(
    subjectId: string,
    value: T | undefined,
  ): T | undefined => {
    materialized.add(subjectId);
    const resolution = resolutionBySubject.get(subjectId);
    if (!resolution) return value;
    return resolution.status === 'selected'
      ? (resolution.selectedValue as T)
      : undefined;
  };
  const parameterEvidence = (location: string, name: string) =>
    evidenceFor(
      evidence,
      operation,
      (item) =>
        item.subject.kind === 'operation-parameter' &&
        item.subject.path?.[0] === location &&
        item.subject.path?.[1] === name,
      fallback,
    );
  const fieldEvidence = (field: ResponseField) =>
    evidenceFor(
      evidence,
      operation,
      (item) =>
        item.subject.kind === 'operation-response-field' &&
        item.subject.path?.[0] === (field.path ?? field.name),
      fallback,
    );
  const generalEvidence = (kind: string) =>
    evidenceFor(
      evidence,
      operation,
      (item) => item.subject.kind === kind,
      fallback,
    );
  const sourceEvidenceIds = [
    ...new Set([
      ...fallback,
      ...resolutions.flatMap((resolution) => resolution.evidenceIds),
    ]),
  ].sort();

  const parameters: ContractParameter[] = (legacy.parameters ?? []).map(
    (parameter) => {
      const legacyLocation = LOCATIONS.has(
        parameter.location as ParameterLocation,
      )
        ? (parameter.location as ParameterLocation)
        : 'unknown';
      const base = `${operation}#parameter:${legacyLocation}:${parameter.name}`;
      materialized.add(`${base}:name`);
      const selectedLocation = projectedValue(
        `${base}:location`,
        legacyLocation,
      );
      const location = (selectedLocation ?? 'unknown') as ParameterLocation;
      return {
        name: parameter.name,
        location,
        type: projectedValue(`${base}:type`, parameter.type),
        itemsType: parameter.itemsType,
        required: projectedValue(`${base}:required`, parameter.required),
        description: projectedValue(
          `${base}:description`,
          parameter.description,
        ),
        example: projectedValue(`${base}:example`, parameter.example),
        default: projectedValue(`${base}:default`, parameter.default),
        minimum: projectedValue(`${base}:minimum`, parameter.min),
        maximum: projectedValue(`${base}:maximum`, parameter.max),
        enum: projectedValue(
          `${base}:enum`,
          parameter.allowedValues
            ? structuredClone(parameter.allowedValues)
            : undefined,
        ),
        format: projectedValue(`${base}:format`, parameter.format),
        nullable: projectedValue(`${base}:nullable`, parameter.nullable),
        evidenceIds: parameterEvidence(location, parameter.name),
      };
    },
  );
  const metadataSource = legacy.operationMetadata ?? {};
  const metadataValues = {
    operationId: projectedValue(
      `${operation}#operationId`,
      metadataSource.operationId,
    ),
    summary: projectedValue(`${operation}#summary`, metadataSource.summary),
    description: projectedValue(
      `${operation}#description`,
      metadataSource.description,
    ),
    tags: projectedValue(
      `${operation}#tags`,
      metadataSource.tags ? [...metadataSource.tags] : undefined,
    ),
    deprecated: projectedValue(
      `${operation}#deprecated`,
      metadataSource.deprecated,
    ),
  };
  const bodyContent = (
    subjectBase: string,
    content: readonly BodyContent[],
  ) => {
    materialized.add(`${subjectBase}:media-types`);
    return content.map((entry) =>
      definedOnly({
        mediaType: entry.mediaType,
        schema: projectedValue(
          `${subjectBase}:${entry.mediaType}:schema`,
          entry.schema === undefined
            ? undefined
            : structuredClone(entry.schema),
        ),
        example:
          entry.example === undefined
            ? undefined
            : structuredClone(entry.example),
      }),
    );
  };
  const requestBody = legacy.requestBody
    ? definedOnly({
        required: projectedValue(
          `${operation}#request-body:required`,
          legacy.requestBody.required,
        ),
        description: legacy.requestBody.description,
        content: bodyContent(
          `${operation}#request-body`,
          legacy.requestBody.content,
        ),
        evidenceIds: generalEvidence('operation-request-body'),
      })
    : undefined;
  const variants = legacy.documentedResponses?.length
    ? legacy.documentedResponses.map((response) =>
        definedOnly({
          status: response.status,
          description: response.description,
          content: bodyContent(
            `${operation}#response:${response.status}`,
            response.content,
          ),
          evidenceIds: evidenceFor(
            evidence,
            operation,
            (item) =>
              item.subject.kind === 'operation-response' &&
              item.subject.path?.[0] === response.status,
            fallback,
          ),
        }),
      )
    : undefined;
  const security = projectedValue(
    `${operation}#security`,
    legacy.security as unknown as JsonValue | undefined,
  ) as unknown as SecurityRequirement[][] | undefined;
  const servers = projectedValue(
    `${operation}#servers`,
    legacy.servers ? [...legacy.servers] : undefined,
  );
  const applicationStatus = legacy.successCriteria?.applicationStatus;
  const service = projectedValue(`${operation}#service`, legacy.service);
  const fields = (legacy.documentedResponseFields ?? []).map((field) => {
    const fieldPath = field.path ?? field.name;
    const base = `${operation}#response-field:${fieldPath}`;
    const projected = responseField(field, fieldEvidence(field));
    projected.path =
      projectedValue(`${base}:path`, projected.path ?? undefined) ?? null;
    projected.pathConfidence =
      projectedValue(`${base}:pathConfidence`, projected.pathConfidence) ??
      'unresolved';
    projected.type = projectedValue(`${base}:type`, projected.type);
    projected.nullable = projectedValue(`${base}:nullable`, projected.nullable);
    projected.required = projectedValue(`${base}:required`, projected.required);
    return projected;
  });
  // Documented fields imply their containers: the response root and, beneath items[].id, items[].
  // A selected container type that matches what the documented fields imply is part of the contract.
  const documentedPaths = (legacy.documentedResponseFields ?? []).flatMap(
    (field): string[] => {
      const path = field.path ?? field.name;
      return path ? [path] : [];
    },
  );
  for (const resolution of resolutions) {
    const subject = groupById.get(resolution.claimGroupId)?.subject;
    const fieldPath = subject?.path?.[0];
    if (
      resolution.status !== 'selected' ||
      subject?.kind !== 'operation-response-field' ||
      subject.property !== 'type' ||
      typeof fieldPath !== 'string'
    )
      continue;
    if (
      impliedContainerType(fieldPath, documentedPaths) ===
      resolution.selectedValue
    )
      materialized.add(subject.id);
  }
  // A selected value the contract cannot express is not a resolution of this contract: keep it
  // unresolved so the projection never claims a fact it does not contain.
  const basis = resolutions.map((resolution): ReconciliationResolution => {
    const subjectId = groupById.get(resolution.claimGroupId)?.subject.id;
    if (
      resolution.status !== 'selected' ||
      (subjectId && materialized.has(subjectId))
    )
      return structuredClone(resolution);
    return {
      ruleId: resolution.ruleId,
      claimGroupId: resolution.claimGroupId,
      status: 'unresolved',
      evidenceIds: [...resolution.evidenceIds],
      reason: `${resolution.reason} The selected value has no place in this contract projection, so it was not applied.`,
    };
  });
  const unresolvedClaimGroupIds = basis
    .filter((resolution) => resolution.status === 'unresolved')
    .map((resolution) => resolution.claimGroupId);

  return {
    schemaVersion: ENDPOINT_CONTRACT_SCHEMA_VERSION,
    stage,
    operation: {
      id: operation,
      method: legacy.endpoint.method.toUpperCase(),
      path: legacy.endpoint.path,
      evidenceIds: evidenceFor(
        evidence,
        operation,
        (item) =>
          item.subject.kind === 'operation' &&
          ['method', 'path'].includes(item.subject.property),
        fallback,
      ),
    },
    service,
    documentationUrl: legacy.documentationUrl,
    authentication: Array.isArray(legacy.authentication)
      ? {
          statements: legacy.authentication.map(String),
          evidenceIds: generalEvidence('operation-authentication'),
        }
      : undefined,
    parameters,
    requestExamples: (legacy.sampleRequests ?? []).map((request) => ({
      method: request.method,
      url: request.url,
      headers: request.headers ? structuredClone(request.headers) : undefined,
      body: request.body,
      evidenceIds: generalEvidence('operation-request-example'),
    })),
    response: {
      examples: (legacy.sampleResponses ?? []).map((example) => ({
        value: structuredClone(example.value),
        evidenceIds: generalEvidence('operation-response-example'),
      })),
      fields,
      binary: legacy.documentedResponse
        ? {
            kind: String(legacy.documentedResponse.kind ?? 'binary'),
            type: legacy.documentedResponse.type,
            format: legacy.documentedResponse.format,
            mediaTypes: legacy.documentedResponse.mediaTypes
              ? [...legacy.documentedResponse.mediaTypes]
              : undefined,
            evidenceIds: generalEvidence('operation-binary-response'),
          }
        : undefined,
      variants,
    },
    metadata: Object.values(metadataValues).some((value) => value !== undefined)
      ? definedOnly({
          ...metadataValues,
          evidenceIds: generalEvidence('operation-metadata'),
        })
      : undefined,
    requestBody,
    security: security
      ? {
          alternatives: security,
          evidenceIds: generalEvidence('operation-security'),
        }
      : undefined,
    servers: servers
      ? { urls: servers, evidenceIds: generalEvidence('operation-servers') }
      : undefined,
    applicationStatus: applicationStatus
      ? {
          path: applicationStatus.path ?? null,
          name: applicationStatus.name,
          pathConfidence: PATH_CONFIDENCE.has(
            applicationStatus.pathConfidence as PathConfidence,
          )
            ? (applicationStatus.pathConfidence as PathConfidence)
            : 'unresolved',
          successValues: structuredClone(
            applicationStatus.successValues ?? applicationStatus.acceptedValues,
          ),
          failureValues: structuredClone(applicationStatus.failureValues),
          evidenceIds: generalEvidence('operation-application-status'),
        }
      : undefined,
    semanticAssertions: (legacy.semanticAssertions ?? []).map((assertion) => ({
      id: assertion.id,
      when: assertion.when ? structuredClone(assertion.when) : undefined,
      assert: assertion.assert ? structuredClone(assertion.assert) : undefined,
      confidence: assertion.confidence,
      evidenceIds: generalEvidence('operation-semantic-assertion'),
    })),
    completeness: {
      parameters: {
        status: sourceStatus(legacy, 'parameters'),
        evidenceIds: generalEvidence('operation-completeness'),
      },
      responses: {
        status: sourceStatus(legacy, 'responses'),
        evidenceIds: generalEvidence('operation-completeness'),
      },
      semantics: {
        status: sourceStatus(legacy, 'semantics'),
        evidenceIds: generalEvidence('operation-completeness'),
      },
    },
    behavioralStatements: (Array.isArray(legacy.behavioralStatements)
      ? legacy.behavioralStatements
      : []
    ).flatMap((statement) => {
      if (!statement || typeof statement !== 'object' || !('text' in statement))
        return [];
      return [
        {
          text: String(statement.text),
          evidenceIds: generalEvidence('operation-behavioral-statement'),
        },
      ];
    }),
    referencedUrls: (Array.isArray(legacy.referencedUrls)
      ? legacy.referencedUrls
      : []
    ).map((url) => ({
      url: String(url),
      evidenceIds: generalEvidence('operation-referenced-url'),
    })),
    sourceEvidenceIds,
    reconciliationBasis: basis,
    unresolvedClaimGroupIds,
    resolutionStatus:
      stage === 'resolved'
        ? unresolvedClaimGroupIds.length
          ? 'review-required'
          : 'resolved'
        : undefined,
  };
}
