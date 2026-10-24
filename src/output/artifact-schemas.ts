import path from 'node:path';
import { EVIDENCE_ITEM_SCHEMA_VERSION, SOURCE_DESCRIPTOR_SCHEMA_VERSION } from '../evidence/model.js';
import { EVIDENCE_LEDGER_SCHEMA_VERSION } from '../evidence/ledger.js';
import { CLAIM_GROUP_SCHEMA_VERSION, SOURCE_CONFLICT_SCHEMA_VERSION } from '../evidence/claim-groups.js';
import { ENDPOINT_CONTRACT_SCHEMA_VERSION } from '../contracts/model.js';
import { PLANNING_CONTRACT_SCHEMA_VERSION } from '../reconciliation/planning.js';
import { RESOLVED_CONTRACT_SCHEMA_VERSION } from '../reconciliation/resolved.js';
import { writeJson } from '../util.js';

export type JsonSchema = Readonly<Record<string, unknown>>;
export const SOURCE_REGISTRY_ARTIFACT_VERSION = '1.0.0' as const;
export const CLAIM_GROUPS_ARTIFACT_VERSION = '1.0.0' as const;
export const SOURCE_CONFLICTS_ARTIFACT_VERSION = '1.0.0' as const;

const nonEmptyString = { type: 'string', minLength: 1 } as const;
const sourceScope = {
  type: 'object',
  properties: {
    environment: nonEmptyString,
    service: nonEmptyString,
    validFrom: { type: 'string', format: 'date-time' },
    validTo: { type: 'string', format: 'date-time' },
  },
  additionalProperties: false,
} as const;

export const SOURCE_DESCRIPTOR_SCHEMA_PATH = 'schemas/source-descriptor.schema.json' as const;
export const EVIDENCE_ITEM_SCHEMA_PATH = 'schemas/evidence-item.schema.json' as const;
export const SOURCE_REGISTRY_SCHEMA_PATH = 'schemas/source-registry.schema.json' as const;
export const EVIDENCE_LEDGER_SCHEMA_PATH = 'schemas/evidence-ledger.schema.json' as const;
export const CLAIM_GROUP_SCHEMA_PATH = 'schemas/claim-group.schema.json' as const;
export const CLAIM_GROUPS_SCHEMA_PATH = 'schemas/claim-groups.schema.json' as const;
export const SOURCE_CONFLICT_SCHEMA_PATH = 'schemas/source-conflict.schema.json' as const;
export const SOURCE_CONFLICTS_SCHEMA_PATH = 'schemas/source-conflicts.schema.json' as const;
export const ENDPOINT_CONTRACT_SCHEMA_PATH = 'schemas/endpoint-contract.schema.json' as const;
export const PLANNING_CONTRACT_SCHEMA_PATH = 'schemas/planning-contract.schema.json' as const;
export const RESOLVED_CONTRACT_SCHEMA_PATH = 'schemas/resolved-contract.schema.json' as const;

export const sourceDescriptorSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: SOURCE_DESCRIPTOR_SCHEMA_PATH,
  title: 'SourceDescriptor',
  type: 'object',
  required: ['schemaVersion', 'id', 'kind', 'locator', 'revision', 'capturedAt', 'provider'],
  properties: {
    schemaVersion: { const: SOURCE_DESCRIPTOR_SCHEMA_VERSION },
    id: nonEmptyString,
    kind: nonEmptyString,
    locator: nonEmptyString,
    revision: {
      type: 'object',
      required: ['kind', 'value'],
      properties: { kind: nonEmptyString, value: nonEmptyString },
      additionalProperties: false,
    },
    capturedAt: { type: 'string', format: 'date-time' },
    provider: {
      type: 'object',
      required: ['name', 'version'],
      properties: { name: nonEmptyString, version: nonEmptyString },
      additionalProperties: false,
    },
    scope: sourceScope,
    lineage: {
      type: 'array',
      items: {
        type: 'object',
        required: ['relation', 'sourceId'],
        properties: { relation: nonEmptyString, sourceId: nonEmptyString },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

export const evidenceItemSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: EVIDENCE_ITEM_SCHEMA_PATH,
  title: 'EvidenceItem',
  type: 'object',
  required: ['schemaVersion', 'id', 'subject', 'modality', 'state', 'source', 'provenance'],
  properties: {
    schemaVersion: { const: EVIDENCE_ITEM_SCHEMA_VERSION },
    id: nonEmptyString,
    subject: {
      type: 'object',
      required: ['id', 'kind', 'property'],
      properties: {
        id: nonEmptyString,
        kind: nonEmptyString,
        operationId: nonEmptyString,
        property: nonEmptyString,
        path: { type: 'array', items: { type: ['string', 'number'] } },
      },
      additionalProperties: false,
    },
    modality: { enum: ['declared', 'observed', 'decided', 'derived'] },
    state: { enum: ['supports', 'contradicts', 'unresolved'] },
    value: { $ref: '#/$defs/jsonValue' },
    source: {
      type: 'object',
      required: ['sourceId'],
      properties: { sourceId: nonEmptyString, locator: { type: 'string' }, pointer: { type: 'string' } },
      additionalProperties: false,
    },
    provenance: {
      type: 'object',
      required: ['provider', 'capturedAt'],
      properties: { provider: nonEmptyString, adapter: nonEmptyString, capturedAt: { type: 'string', format: 'date-time' } },
      additionalProperties: false,
    },
    scope: sourceScope,
    derivation: {
      type: 'object',
      required: ['ruleId', 'inputEvidenceIds'],
      properties: {
        ruleId: nonEmptyString,
        inputEvidenceIds: { type: 'array', minItems: 1, items: nonEmptyString },
      },
      additionalProperties: false,
    },
    metadata: {
      type: 'object',
      propertyNames: { pattern: '^[^:]+:.+$' },
      additionalProperties: { $ref: '#/$defs/jsonValue' },
    },
  },
  allOf: [
    {
      if: { properties: { modality: { const: 'derived' } }, required: ['modality'] },
      then: { required: ['derivation'] },
      else: { not: { required: ['derivation'] } },
    },
  ],
  $defs: {
    jsonValue: {
      anyOf: [
        { type: ['string', 'number', 'boolean', 'null'] },
        { type: 'array', items: { $ref: '#/$defs/jsonValue' } },
        { type: 'object', additionalProperties: { $ref: '#/$defs/jsonValue' } },
      ],
    },
  },
  additionalProperties: false,
};

export const sourceRegistrySchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: SOURCE_REGISTRY_SCHEMA_PATH,
  title: 'SourceRegistryArtifact',
  type: 'object',
  required: ['schemaVersion', 'sources'],
  properties: {
    schemaVersion: { const: SOURCE_REGISTRY_ARTIFACT_VERSION },
    sources: { type: 'array', items: { $ref: 'source-descriptor.schema.json' } },
  },
  additionalProperties: false,
};

export const evidenceLedgerSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: EVIDENCE_LEDGER_SCHEMA_PATH,
  title: 'EvidenceLedgerArtifact',
  type: 'object',
  required: ['schemaVersion', 'evidence'],
  properties: {
    schemaVersion: { const: EVIDENCE_LEDGER_SCHEMA_VERSION },
    evidence: { type: 'array', items: { $ref: 'evidence-item.schema.json' } },
  },
  additionalProperties: false,
};

const claimValueSchema = {
  type: 'object',
  required: ['evidenceIds'],
  properties: {
    value: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
    evidenceIds: { type: 'array', minItems: 1, items: nonEmptyString },
  },
  additionalProperties: false,
} as const;

export const claimGroupSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: CLAIM_GROUP_SCHEMA_PATH,
  title: 'ClaimGroup',
  type: 'object',
  required: ['schemaVersion', 'id', 'subject', 'status', 'evidenceIds', 'values', 'modalities'],
  properties: {
    schemaVersion: { const: CLAIM_GROUP_SCHEMA_VERSION },
    id: nonEmptyString,
    subject: { $ref: 'evidence-item.schema.json#/properties/subject' },
    status: { enum: ['agreement', 'conflict', 'unresolved'] },
    evidenceIds: { type: 'array', minItems: 1, items: nonEmptyString },
    values: { type: 'array', minItems: 1, items: claimValueSchema },
    modalities: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: ['declared', 'observed', 'decided', 'derived'] } },
  },
  additionalProperties: false,
};

export const sourceConflictSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: SOURCE_CONFLICT_SCHEMA_PATH,
  title: 'SourceConflict',
  type: 'object',
  required: ['schemaVersion', 'id', 'claimGroupId', 'subjectId', 'evidenceIds', 'values'],
  properties: {
    schemaVersion: { const: SOURCE_CONFLICT_SCHEMA_VERSION },
    id: nonEmptyString,
    claimGroupId: nonEmptyString,
    subjectId: nonEmptyString,
    evidenceIds: { type: 'array', minItems: 1, items: nonEmptyString },
    values: { type: 'array', minItems: 1, items: claimValueSchema },
  },
  additionalProperties: false,
};

export const claimGroupsSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: CLAIM_GROUPS_SCHEMA_PATH,
  title: 'ClaimGroupsArtifact',
  type: 'object',
  required: ['schemaVersion', 'claimGroups'],
  properties: {
    schemaVersion: { const: CLAIM_GROUPS_ARTIFACT_VERSION },
    claimGroups: { type: 'array', items: { $ref: 'claim-group.schema.json' } },
  },
  additionalProperties: false,
};

export const sourceConflictsSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: SOURCE_CONFLICTS_SCHEMA_PATH,
  title: 'SourceConflictsArtifact',
  type: 'object',
  required: ['schemaVersion', 'sourceConflicts'],
  properties: {
    schemaVersion: { const: SOURCE_CONFLICTS_ARTIFACT_VERSION },
    sourceConflicts: { type: 'array', items: { $ref: 'source-conflict.schema.json' } },
  },
  additionalProperties: false,
};

const evidenceIdsSchema = { type: 'array', minItems: 1, items: nonEmptyString } as const;
const optionalEvidenceIdsSchema = { type: 'array', items: nonEmptyString } as const;
const reconciliationResolutionSchema = {
  type: 'object',
  required: ['ruleId', 'claimGroupId', 'status', 'evidenceIds', 'reason'],
  properties: {
    ruleId: nonEmptyString,
    claimGroupId: nonEmptyString,
    status: { enum: ['selected', 'unresolved'] },
    selectedValue: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
    evidenceIds: evidenceIdsSchema,
    reason: nonEmptyString,
  },
  additionalProperties: false,
} as const;

export const endpointContractSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: ENDPOINT_CONTRACT_SCHEMA_PATH,
  title: 'EndpointContractProjection',
  type: 'object',
  required: ['schemaVersion', 'stage', 'operation', 'parameters', 'requestExamples', 'response', 'semanticAssertions', 'completeness', 'behavioralStatements', 'referencedUrls', 'sourceEvidenceIds', 'reconciliationBasis', 'unresolvedClaimGroupIds'],
  properties: {
    schemaVersion: { const: ENDPOINT_CONTRACT_SCHEMA_VERSION },
    stage: { enum: ['planning', 'resolved'] },
    operation: {
      type: 'object', required: ['id', 'method', 'path', 'evidenceIds'],
      properties: { id: nonEmptyString, method: { enum: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT'] }, path: { type: 'string', pattern: '^/' }, evidenceIds: evidenceIdsSchema },
      additionalProperties: false,
    },
    service: { type: 'string' },
    documentationUrl: { type: 'string' },
    authentication: {
      type: 'object', required: ['statements', 'evidenceIds'],
      properties: { statements: { type: 'array', items: { type: 'string' } }, evidenceIds: evidenceIdsSchema },
      additionalProperties: false,
    },
    parameters: { type: 'array', items: { $ref: '#/$defs/parameter' } },
    requestExamples: { type: 'array', items: { $ref: '#/$defs/requestExample' } },
    response: {
      type: 'object', required: ['examples', 'fields'],
      properties: {
        examples: { type: 'array', items: { type: 'object', required: ['value', 'evidenceIds'], properties: { value: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' }, evidenceIds: evidenceIdsSchema }, additionalProperties: false } },
        fields: { type: 'array', items: { $ref: '#/$defs/responseField' } },
        binary: { type: 'object', required: ['kind', 'evidenceIds'], properties: { kind: nonEmptyString, type: { type: 'string' }, format: { type: 'string' }, mediaTypes: { type: 'array', items: { type: 'string' } }, evidenceIds: evidenceIdsSchema }, additionalProperties: false },
      },
      additionalProperties: false,
    },
    applicationStatus: { $ref: '#/$defs/applicationStatus' },
    semanticAssertions: { type: 'array', items: { $ref: '#/$defs/semanticAssertion' } },
    completeness: {
      type: 'object', required: ['parameters', 'responses', 'semantics'],
      properties: {
        parameters: { $ref: '#/$defs/completeness' }, responses: { $ref: '#/$defs/completeness' }, semantics: { $ref: '#/$defs/completeness' },
      },
      additionalProperties: false,
    },
    behavioralStatements: { type: 'array', items: { type: 'object', required: ['text', 'evidenceIds'], properties: { text: { type: 'string' }, evidenceIds: evidenceIdsSchema }, additionalProperties: false } },
    referencedUrls: { type: 'array', items: { type: 'object', required: ['url', 'evidenceIds'], properties: { url: { type: 'string' }, evidenceIds: evidenceIdsSchema }, additionalProperties: false } },
    sourceEvidenceIds: evidenceIdsSchema,
    reconciliationBasis: { type: 'array', items: reconciliationResolutionSchema },
    unresolvedClaimGroupIds: optionalEvidenceIdsSchema,
    resolutionStatus: { enum: ['resolved', 'review-required'] },
  },
  allOf: [
    { if: { properties: { stage: { const: 'resolved' } }, required: ['stage'] }, then: { required: ['resolutionStatus'] }, else: { not: { required: ['resolutionStatus'] } } },
  ],
  $defs: {
    parameter: {
      type: 'object', required: ['name', 'location', 'evidenceIds'],
      properties: { name: nonEmptyString, location: { enum: ['path', 'query', 'header', 'cookie', 'body', 'unknown'] }, type: { type: 'string' }, itemsType: { type: 'string' }, required: { type: 'boolean' }, description: { type: 'string' }, example: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' }, default: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' }, minimum: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' }, maximum: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' }, enum: { type: 'array', items: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' } }, evidenceIds: evidenceIdsSchema },
      additionalProperties: false,
    },
    requestExample: {
      type: 'object', required: ['evidenceIds'],
      properties: { method: { type: 'string' }, url: { type: 'string' }, headers: { type: 'object', additionalProperties: { type: 'string' } }, body: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' }, evidenceIds: evidenceIdsSchema },
      additionalProperties: false,
    },
    responseField: {
      type: 'object', required: ['name', 'path', 'pathConfidence', 'evidenceIds'],
      properties: { name: nonEmptyString, path: { type: ['string', 'null'] }, pathSegments: { type: 'array', items: { type: 'object', properties: { kind: { enum: ['field', 'arrayItem'] }, name: { type: 'string' } }, additionalProperties: false } }, pathConfidence: { enum: ['explicit', 'structural-root', 'structural-parent', 'synthetic-array-item', 'unresolved'] }, type: { type: 'string' }, itemsType: { type: 'string' }, required: { type: 'boolean' }, description: { type: 'string' }, example: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' }, enum: { type: 'array', items: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' } }, synthetic: { type: 'boolean' }, evidenceIds: evidenceIdsSchema },
      additionalProperties: false,
    },
    completeness: { type: 'object', required: ['status', 'evidenceIds'], properties: { status: { enum: ['complete', 'partial', 'unavailable'] }, evidenceIds: evidenceIdsSchema }, additionalProperties: false },
    applicationStatus: { type: 'object', required: ['path', 'pathConfidence', 'evidenceIds'], properties: { path: { type: ['string', 'null'] }, name: { type: 'string' }, pathConfidence: { enum: ['explicit', 'structural-root', 'structural-parent', 'synthetic-array-item', 'unresolved'] }, successValues: { type: 'array', items: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' } }, failureValues: { type: 'array', items: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' } }, evidenceIds: evidenceIdsSchema }, additionalProperties: false },
    semanticAssertion: { type: 'object', required: ['evidenceIds'], properties: { id: { type: 'string' }, when: { type: 'object', required: ['parameter'], properties: { parameter: nonEmptyString, equals: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' }, notEquals: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' } }, additionalProperties: false }, assert: { type: 'object', required: ['operation', 'path'], properties: { operation: nonEmptyString, path: nonEmptyString, value: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' } }, additionalProperties: false }, confidence: { type: 'string' }, evidenceIds: evidenceIdsSchema }, additionalProperties: false },
  },
  additionalProperties: false,
};

function contractProjectionSchema(
  id: string,
  title: string,
  version: string,
  stage: 'planning' | 'resolved',
): JsonSchema {
  const readinessProperty = stage === 'planning' ? 'executable' : 'publicationCandidate';
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: id,
    title,
    type: 'object',
    required: ['schemaVersion', 'stage', 'operationId', readinessProperty, 'contract', 'sourceEvidenceIds', 'reconciliationBasis', 'unresolvedClaimGroupIds'],
    properties: {
      schemaVersion: { const: version },
      stage: { const: stage },
      operationId: nonEmptyString,
      [readinessProperty]: { type: 'boolean' },
      contract: { $ref: 'endpoint-contract.schema.json' },
      sourceEvidenceIds: evidenceIdsSchema,
      reconciliationBasis: { type: 'array', items: reconciliationResolutionSchema },
      unresolvedClaimGroupIds: optionalEvidenceIdsSchema,
    },
    additionalProperties: false,
  };
}

export const planningContractSchema = contractProjectionSchema(PLANNING_CONTRACT_SCHEMA_PATH, 'PlanningContractProjection', PLANNING_CONTRACT_SCHEMA_VERSION, 'planning');
export const resolvedContractSchema = contractProjectionSchema(RESOLVED_CONTRACT_SCHEMA_PATH, 'ResolvedContractProjection', RESOLVED_CONTRACT_SCHEMA_VERSION, 'resolved');

export const foundationalArtifactSchemas = {
  sourceDescriptor: { path: SOURCE_DESCRIPTOR_SCHEMA_PATH, schema: sourceDescriptorSchema },
  evidenceItem: { path: EVIDENCE_ITEM_SCHEMA_PATH, schema: evidenceItemSchema },
  sourceRegistry: { path: SOURCE_REGISTRY_SCHEMA_PATH, schema: sourceRegistrySchema },
  evidenceLedger: { path: EVIDENCE_LEDGER_SCHEMA_PATH, schema: evidenceLedgerSchema },
  claimGroup: { path: CLAIM_GROUP_SCHEMA_PATH, schema: claimGroupSchema },
  claimGroups: { path: CLAIM_GROUPS_SCHEMA_PATH, schema: claimGroupsSchema },
  sourceConflict: { path: SOURCE_CONFLICT_SCHEMA_PATH, schema: sourceConflictSchema },
  sourceConflicts: { path: SOURCE_CONFLICTS_SCHEMA_PATH, schema: sourceConflictsSchema },
  endpointContract: { path: ENDPOINT_CONTRACT_SCHEMA_PATH, schema: endpointContractSchema },
  planningContract: { path: PLANNING_CONTRACT_SCHEMA_PATH, schema: planningContractSchema },
  resolvedContract: { path: RESOLVED_CONTRACT_SCHEMA_PATH, schema: resolvedContractSchema },
} as const;

export async function writeFoundationalArtifactSchemas(outputDir: string, secrets: string[]): Promise<void> {
  await Promise.all(Object.values(foundationalArtifactSchemas).map((entry) => writeJson(
    path.join(outputDir, ...entry.path.split('/')),
    entry.schema,
    secrets,
  )));
}
