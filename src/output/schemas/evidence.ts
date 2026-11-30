import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
} from '../../evidence/model.js';
import { EVIDENCE_LEDGER_SCHEMA_VERSION } from '../../evidence/ledger.js';
import {
  CLAIM_GROUP_SCHEMA_VERSION,
  SOURCE_CONFLICT_SCHEMA_VERSION,
} from '../../evidence/claim-groups.js';
import { OPERATION_SET_CONFLICT_SCHEMA_VERSION } from '../../evidence/operation-sets.js';

type JsonSchema = Readonly<Record<string, unknown>>;

export const SOURCE_REGISTRY_ARTIFACT_VERSION = '1.0.0' as const;
export const CLAIM_GROUPS_ARTIFACT_VERSION = '1.0.0' as const;
export const SOURCE_CONFLICTS_ARTIFACT_VERSION = '1.2.0' as const;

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

export const SOURCE_DESCRIPTOR_SCHEMA_PATH =
  'schemas/source-descriptor.schema.json' as const;
export const EVIDENCE_ITEM_SCHEMA_PATH =
  'schemas/evidence-item.schema.json' as const;
export const SOURCE_REGISTRY_SCHEMA_PATH =
  'schemas/source-registry.schema.json' as const;
export const EVIDENCE_LEDGER_SCHEMA_PATH =
  'schemas/evidence-ledger.schema.json' as const;
export const CLAIM_GROUP_SCHEMA_PATH =
  'schemas/claim-group.schema.json' as const;
export const CLAIM_GROUPS_SCHEMA_PATH =
  'schemas/claim-groups.schema.json' as const;
export const SOURCE_CONFLICT_SCHEMA_PATH =
  'schemas/source-conflict.schema.json' as const;
export const SOURCE_CONFLICTS_SCHEMA_PATH =
  'schemas/source-conflicts.schema.json' as const;

export const sourceDescriptorSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: SOURCE_DESCRIPTOR_SCHEMA_PATH,
  title: 'SourceDescriptor',
  type: 'object',
  required: [
    'schemaVersion',
    'id',
    'kind',
    'locator',
    'revision',
    'capturedAt',
    'provider',
  ],
  properties: {
    schemaVersion: { const: SOURCE_DESCRIPTOR_SCHEMA_VERSION },
    id: nonEmptyString,
    kind: nonEmptyString,
    locator: nonEmptyString,
    label: nonEmptyString,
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
    plugin: {
      type: 'object',
      required: ['name', 'version', 'apiVersion'],
      properties: {
        name: nonEmptyString,
        version: nonEmptyString,
        apiVersion: nonEmptyString,
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
};

export const evidenceItemSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: EVIDENCE_ITEM_SCHEMA_PATH,
  title: 'EvidenceItem',
  type: 'object',
  required: [
    'schemaVersion',
    'id',
    'subject',
    'modality',
    'state',
    'source',
    'provenance',
  ],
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
      properties: {
        sourceId: nonEmptyString,
        locator: { type: 'string' },
        pointer: { type: 'string' },
      },
      additionalProperties: false,
    },
    provenance: {
      type: 'object',
      required: ['provider', 'capturedAt'],
      properties: {
        provider: nonEmptyString,
        adapter: nonEmptyString,
        capturedAt: { type: 'string', format: 'date-time' },
      },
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
      if: {
        properties: { modality: { const: 'derived' } },
        required: ['modality'],
      },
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
    sources: {
      type: 'array',
      items: { $ref: 'source-descriptor.schema.json' },
    },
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
  required: [
    'schemaVersion',
    'id',
    'subject',
    'status',
    'evidenceIds',
    'values',
    'modalities',
  ],
  properties: {
    schemaVersion: { const: CLAIM_GROUP_SCHEMA_VERSION },
    id: nonEmptyString,
    subject: { $ref: 'evidence-item.schema.json#/properties/subject' },
    status: { enum: ['agreement', 'conflict', 'unresolved'] },
    evidenceIds: { type: 'array', minItems: 1, items: nonEmptyString },
    values: { type: 'array', minItems: 1, items: claimValueSchema },
    modalities: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: { enum: ['declared', 'observed', 'decided', 'derived'] },
    },
  },
  additionalProperties: false,
};

export const sourceConflictSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: SOURCE_CONFLICT_SCHEMA_PATH,
  title: 'SourceConflict',
  type: 'object',
  required: [
    'schemaVersion',
    'id',
    'claimGroupId',
    'subjectId',
    'evidenceIds',
    'values',
  ],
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
  required: ['schemaVersion', 'sourceConflicts', 'operationSetConflicts'],
  properties: {
    schemaVersion: { const: SOURCE_CONFLICTS_ARTIFACT_VERSION },
    sourceConflicts: {
      type: 'array',
      items: { $ref: 'source-conflict.schema.json' },
    },
    operationSetConflicts: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'schemaVersion',
          'id',
          'operationId',
          'kind',
          'requiresReview',
          'supportingSourceIds',
          'missingSourceIds',
          'relatedOperationIds',
          'evidenceIds',
        ],
        properties: {
          schemaVersion: { const: OPERATION_SET_CONFLICT_SCHEMA_VERSION },
          id: nonEmptyString,
          operationId: nonEmptyString,
          kind: {
            enum: [
              'outside-coverage',
              'missing-in-coverage',
              'method-difference',
              'spelling-difference',
            ],
          },
          requiresReview: { type: 'boolean' },
          relatedOperationIds: {
            type: 'array',
            uniqueItems: true,
            items: nonEmptyString,
          },
          supportingSourceIds: {
            type: 'array',
            minItems: 1,
            uniqueItems: true,
            items: nonEmptyString,
          },
          missingSourceIds: {
            type: 'array',
            minItems: 1,
            uniqueItems: true,
            items: nonEmptyString,
          },
          evidenceIds: {
            type: 'array',
            minItems: 2,
            uniqueItems: true,
            items: nonEmptyString,
          },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};
