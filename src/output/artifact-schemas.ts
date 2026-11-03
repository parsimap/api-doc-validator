import path from 'node:path';
import { schemaValidator } from '../core/schema-validator.js';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
} from '../evidence/model.js';
import { EVIDENCE_LEDGER_SCHEMA_VERSION } from '../evidence/ledger.js';
import {
  CLAIM_GROUP_SCHEMA_VERSION,
  SOURCE_CONFLICT_SCHEMA_VERSION,
} from '../evidence/claim-groups.js';
import { ENDPOINT_CONTRACT_SCHEMA_VERSION } from '../contracts/model.js';
import { PLANNING_CONTRACT_SCHEMA_VERSION } from '../reconciliation/planning.js';
import { RESOLVED_CONTRACT_SCHEMA_VERSION } from '../reconciliation/resolved.js';
import {
  MANUAL_CONTRACT_SCHEMA_PATH,
  manualContractSchema,
} from '../contracts/manual-contract.js';

export { MANUAL_CONTRACT_SCHEMA_PATH } from '../contracts/manual-contract.js';
import { writeJson } from './write.js';

export type JsonSchema = Readonly<Record<string, unknown>>;
export const SOURCE_REGISTRY_ARTIFACT_VERSION = '1.0.0' as const;
export const CLAIM_GROUPS_ARTIFACT_VERSION = '1.0.0' as const;
export const SOURCE_CONFLICTS_ARTIFACT_VERSION = '1.0.0' as const;
export const MANIFEST_SCHEMA_VERSION = '1.1.0' as const;
export const INVENTORY_SCHEMA_VERSION = '1.0.0' as const;
export const FINDINGS_CATALOG_SCHEMA_VERSION = '2.0.0' as const;
export const DECISIONS_CATALOG_SCHEMA_VERSION = '2.0.0' as const;
export const RELEASE_READINESS_SCHEMA_VERSION = '1.2.0' as const;
export const EVIDENCE_INDEX_SCHEMA_VERSION = '1.0.0' as const;
export const ENDPOINT_REPORT_SCHEMA_VERSION = 6 as const;
export const EXECUTION_EVIDENCE_SCHEMA_VERSION = '1.0.0' as const;
export const PROBE_PLAN_SCHEMA_VERSION = '1.2.0' as const;
export const EXTRACTION_COVERAGE_SCHEMA_VERSION = '1.1.0' as const;
export const SOURCE_MAP_SCHEMA_VERSION = '1.0.0' as const;
export const INSPECTION_REPORT_SCHEMA_VERSION = '1.1.0' as const;
export const RESPONSE_CATALOG_SCHEMA_VERSION = '1.0.0' as const;
export const OPENAPI_PROVENANCE_SCHEMA_VERSION = '1.0.0' as const;
export const OPENAPI_UNRESOLVED_SCHEMA_VERSION = '1.1.0' as const;
export const PLUGINS_SCHEMA_VERSION = '1.0.0' as const;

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
export const ENDPOINT_CONTRACT_SCHEMA_PATH =
  'schemas/endpoint-contract.schema.json' as const;
export const PLANNING_CONTRACT_SCHEMA_PATH =
  'schemas/planning-contract.schema.json' as const;
export const RESOLVED_CONTRACT_SCHEMA_PATH =
  'schemas/resolved-contract.schema.json' as const;
export const MANIFEST_SCHEMA_PATH = 'schemas/manifest.schema.json' as const;
export const INVENTORY_SCHEMA_PATH = 'schemas/inventory.schema.json' as const;
export const FINDINGS_CATALOG_SCHEMA_PATH =
  'schemas/findings.schema.json' as const;
export const DECISIONS_CATALOG_SCHEMA_PATH =
  'schemas/decisions.schema.json' as const;
export const RELEASE_READINESS_SCHEMA_PATH =
  'schemas/release-readiness.schema.json' as const;
export const EVIDENCE_INDEX_SCHEMA_PATH =
  'schemas/evidence-index.schema.json' as const;
export const ENDPOINT_REPORT_SCHEMA_PATH =
  'schemas/endpoint-report.schema.json' as const;
export const EXECUTION_EVIDENCE_SCHEMA_PATH =
  'schemas/execution-evidence.schema.json' as const;
export const PROBE_PLAN_SCHEMA_PATH = 'schemas/probe-plan.schema.json' as const;
export const EXTRACTION_COVERAGE_SCHEMA_PATH =
  'schemas/extraction-coverage.schema.json' as const;
export const SOURCE_MAP_SCHEMA_PATH = 'schemas/source-map.schema.json' as const;
export const INSPECTION_REPORT_SCHEMA_PATH =
  'schemas/inspection-report.schema.json' as const;
export const RESPONSE_CATALOG_SCHEMA_PATH =
  'schemas/response-catalog.schema.json' as const;
export const OPENAPI_PROVENANCE_SCHEMA_PATH =
  'schemas/openapi-provenance.schema.json' as const;
export const OPENAPI_UNRESOLVED_SCHEMA_PATH =
  'schemas/openapi-unresolved.schema.json' as const;
export const PLUGINS_SCHEMA_PATH = 'schemas/plugins.schema.json' as const;
export const DISCOVERY_SCHEMA_PATH = 'schemas/discovery.schema.json' as const;

export const discoverySchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: DISCOVERY_SCHEMA_PATH,
  title: 'DiscoveryArtifact',
  type: 'object',
  required: [
    'generatedAt',
    'docsRoot',
    'mode',
    'selectedPages',
    'stats',
    'truncated',
    'failures',
    'sources',
    'extraction',
    'manualContracts',
    'specifications',
    'pluginSources',
    'configuredOverrides',
    'reconciliation',
    'endpointPages',
    'duplicateEndpointPages',
    'mergedFactConflicts',
    'nonEndpointPages',
  ],
  properties: {
    generatedAt: { type: 'string', format: 'date-time' },
    docsRoot: { type: ['string', 'null'] },
    mode: { type: 'string' },
    selectedPages: { type: 'array', items: { type: 'string' } },
    stats: { type: 'object' },
    truncated: { type: 'boolean' },
    failures: { type: 'array' },
    sources: { type: 'array', items: { type: 'object' } },
    extraction: { type: 'array', items: { type: 'object' } },
    manualContracts: { type: 'array', items: { type: 'object' } },
    specifications: { type: 'array', items: { type: 'object' } },
    pluginSources: { type: 'array', items: { type: 'object' } },
    configuredOverrides: { type: 'array', items: { type: 'object' } },
    reconciliation: { type: 'object' },
    endpointPages: { type: 'array', items: { type: 'object' } },
    duplicateEndpointPages: { type: 'array', items: { type: 'object' } },
    mergedFactConflicts: { type: 'array', items: { type: 'object' } },
    nonEndpointPages: { type: 'integer', minimum: 0 },
  },
  additionalProperties: false,
};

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
  required: ['schemaVersion', 'sourceConflicts'],
  properties: {
    schemaVersion: { const: SOURCE_CONFLICTS_ARTIFACT_VERSION },
    sourceConflicts: {
      type: 'array',
      items: { $ref: 'source-conflict.schema.json' },
    },
  },
  additionalProperties: false,
};

const evidenceIdsSchema = {
  type: 'array',
  minItems: 1,
  items: nonEmptyString,
} as const;
const optionalEvidenceIdsSchema = {
  type: 'array',
  items: nonEmptyString,
} as const;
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
  required: [
    'schemaVersion',
    'stage',
    'operation',
    'parameters',
    'requestExamples',
    'response',
    'semanticAssertions',
    'completeness',
    'behavioralStatements',
    'referencedUrls',
    'sourceEvidenceIds',
    'reconciliationBasis',
    'unresolvedClaimGroupIds',
  ],
  properties: {
    schemaVersion: { const: ENDPOINT_CONTRACT_SCHEMA_VERSION },
    stage: { enum: ['planning', 'resolved'] },
    operation: {
      type: 'object',
      required: ['id', 'method', 'path', 'evidenceIds'],
      properties: {
        id: nonEmptyString,
        method: {
          enum: [
            'GET',
            'HEAD',
            'POST',
            'PUT',
            'PATCH',
            'DELETE',
            'OPTIONS',
            'TRACE',
            'CONNECT',
          ],
        },
        path: { type: 'string', pattern: '^/' },
        evidenceIds: evidenceIdsSchema,
      },
      additionalProperties: false,
    },
    service: { type: 'string' },
    documentationUrl: { type: 'string' },
    authentication: {
      type: 'object',
      required: ['statements', 'evidenceIds'],
      properties: {
        statements: { type: 'array', items: { type: 'string' } },
        evidenceIds: evidenceIdsSchema,
      },
      additionalProperties: false,
    },
    parameters: { type: 'array', items: { $ref: '#/$defs/parameter' } },
    requestExamples: {
      type: 'array',
      items: { $ref: '#/$defs/requestExample' },
    },
    response: {
      type: 'object',
      required: ['examples', 'fields'],
      properties: {
        examples: {
          type: 'array',
          items: {
            type: 'object',
            required: ['value', 'evidenceIds'],
            properties: {
              value: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
              evidenceIds: evidenceIdsSchema,
            },
            additionalProperties: false,
          },
        },
        fields: { type: 'array', items: { $ref: '#/$defs/responseField' } },
        binary: {
          type: 'object',
          required: ['kind', 'evidenceIds'],
          properties: {
            kind: nonEmptyString,
            type: { type: 'string' },
            format: { type: 'string' },
            mediaTypes: { type: 'array', items: { type: 'string' } },
            evidenceIds: evidenceIdsSchema,
          },
          additionalProperties: false,
        },
        variants: {
          type: 'array',
          items: {
            type: 'object',
            required: ['status', 'content', 'evidenceIds'],
            properties: {
              status: {
                type: 'string',
                pattern: '^(?:[1-5](?:\\d\\d|XX)|default)$',
              },
              description: { type: 'string' },
              content: { $ref: '#/$defs/bodyContent' },
              evidenceIds: evidenceIdsSchema,
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    applicationStatus: { $ref: '#/$defs/applicationStatus' },
    metadata: {
      type: 'object',
      required: ['evidenceIds'],
      properties: {
        operationId: nonEmptyString,
        summary: { type: 'string' },
        description: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        deprecated: { type: 'boolean' },
        evidenceIds: evidenceIdsSchema,
      },
      additionalProperties: false,
    },
    requestBody: {
      type: 'object',
      required: ['content', 'evidenceIds'],
      properties: {
        required: { type: 'boolean' },
        description: { type: 'string' },
        content: { $ref: '#/$defs/bodyContent' },
        evidenceIds: evidenceIdsSchema,
      },
      additionalProperties: false,
    },
    security: {
      type: 'object',
      required: ['alternatives', 'evidenceIds'],
      properties: {
        alternatives: {
          type: 'array',
          items: {
            type: 'array',
            items: {
              type: 'object',
              required: ['scheme', 'scopes'],
              properties: {
                scheme: nonEmptyString,
                type: { type: 'string' },
                in: { type: 'string' },
                name: { type: 'string' },
                httpScheme: { type: 'string' },
                scopes: { type: 'array', items: { type: 'string' } },
              },
              additionalProperties: false,
            },
          },
        },
        evidenceIds: evidenceIdsSchema,
      },
      additionalProperties: false,
    },
    servers: {
      type: 'object',
      required: ['urls', 'evidenceIds'],
      properties: {
        urls: { type: 'array', items: nonEmptyString },
        evidenceIds: evidenceIdsSchema,
      },
      additionalProperties: false,
    },
    semanticAssertions: {
      type: 'array',
      items: { $ref: '#/$defs/semanticAssertion' },
    },
    completeness: {
      type: 'object',
      required: ['parameters', 'responses', 'semantics'],
      properties: {
        parameters: { $ref: '#/$defs/completeness' },
        responses: { $ref: '#/$defs/completeness' },
        semantics: { $ref: '#/$defs/completeness' },
      },
      additionalProperties: false,
    },
    behavioralStatements: {
      type: 'array',
      items: {
        type: 'object',
        required: ['text', 'evidenceIds'],
        properties: {
          text: { type: 'string' },
          evidenceIds: evidenceIdsSchema,
        },
        additionalProperties: false,
      },
    },
    referencedUrls: {
      type: 'array',
      items: {
        type: 'object',
        required: ['url', 'evidenceIds'],
        properties: { url: { type: 'string' }, evidenceIds: evidenceIdsSchema },
        additionalProperties: false,
      },
    },
    sourceEvidenceIds: evidenceIdsSchema,
    reconciliationBasis: {
      type: 'array',
      items: reconciliationResolutionSchema,
    },
    unresolvedClaimGroupIds: optionalEvidenceIdsSchema,
    resolutionStatus: { enum: ['resolved', 'review-required'] },
  },
  allOf: [
    {
      if: { properties: { stage: { const: 'resolved' } }, required: ['stage'] },
      then: { required: ['resolutionStatus'] },
      else: { not: { required: ['resolutionStatus'] } },
    },
  ],
  $defs: {
    parameter: {
      type: 'object',
      required: ['name', 'location', 'evidenceIds'],
      properties: {
        name: nonEmptyString,
        location: {
          enum: ['path', 'query', 'header', 'cookie', 'body', 'unknown'],
        },
        type: { type: 'string' },
        itemsType: { type: 'string' },
        required: { type: 'boolean' },
        description: { type: 'string' },
        example: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
        default: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
        minimum: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
        maximum: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
        enum: {
          type: 'array',
          items: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
        },
        format: { type: 'string' },
        nullable: { type: 'boolean' },
        evidenceIds: evidenceIdsSchema,
      },
      additionalProperties: false,
    },
    bodyContent: {
      type: 'array',
      items: {
        type: 'object',
        required: ['mediaType'],
        properties: {
          mediaType: nonEmptyString,
          schema: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
          example: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
        },
        additionalProperties: false,
      },
    },
    requestExample: {
      type: 'object',
      required: ['evidenceIds'],
      properties: {
        method: { type: 'string' },
        url: { type: 'string' },
        headers: { type: 'object', additionalProperties: { type: 'string' } },
        body: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
        evidenceIds: evidenceIdsSchema,
      },
      additionalProperties: false,
    },
    responseField: {
      type: 'object',
      required: ['name', 'path', 'pathConfidence', 'evidenceIds'],
      properties: {
        name: nonEmptyString,
        path: { type: ['string', 'null'] },
        pathSegments: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: { enum: ['field', 'arrayItem'] },
              name: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
        pathConfidence: {
          enum: [
            'explicit',
            'structural-root',
            'structural-parent',
            'synthetic-array-item',
            'unresolved',
          ],
        },
        type: { type: 'string' },
        itemsType: { type: 'string' },
        nullable: { type: 'boolean' },
        required: { type: 'boolean' },
        description: { type: 'string' },
        example: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
        enum: {
          type: 'array',
          items: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
        },
        synthetic: { type: 'boolean' },
        evidenceIds: evidenceIdsSchema,
      },
      additionalProperties: false,
    },
    completeness: {
      type: 'object',
      required: ['status', 'evidenceIds'],
      properties: {
        status: { enum: ['complete', 'partial', 'unavailable'] },
        evidenceIds: evidenceIdsSchema,
      },
      additionalProperties: false,
    },
    applicationStatus: {
      type: 'object',
      required: ['path', 'pathConfidence', 'evidenceIds'],
      properties: {
        path: { type: ['string', 'null'] },
        name: { type: 'string' },
        pathConfidence: {
          enum: [
            'explicit',
            'structural-root',
            'structural-parent',
            'synthetic-array-item',
            'unresolved',
          ],
        },
        successValues: {
          type: 'array',
          items: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
        },
        failureValues: {
          type: 'array',
          items: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
        },
        evidenceIds: evidenceIdsSchema,
      },
      additionalProperties: false,
    },
    semanticAssertion: {
      type: 'object',
      required: ['evidenceIds'],
      properties: {
        id: { type: 'string' },
        when: {
          type: 'object',
          required: ['parameter'],
          properties: {
            parameter: nonEmptyString,
            equals: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
            notEquals: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
          },
          additionalProperties: false,
        },
        assert: {
          type: 'object',
          required: ['operation', 'path'],
          properties: {
            operation: nonEmptyString,
            path: nonEmptyString,
            value: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
          },
          additionalProperties: false,
        },
        confidence: { type: 'string' },
        evidenceIds: evidenceIdsSchema,
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
};

function contractProjectionSchema(
  id: string,
  title: string,
  version: string,
  stage: 'planning' | 'resolved',
): JsonSchema {
  const readinessProperty =
    stage === 'planning' ? 'executable' : 'publicationCandidate';
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: id,
    title,
    type: 'object',
    required: [
      'schemaVersion',
      'stage',
      'operationId',
      readinessProperty,
      'contract',
      'sourceEvidenceIds',
      'reconciliationBasis',
      'unresolvedClaimGroupIds',
    ],
    properties: {
      schemaVersion: { const: version },
      stage: { const: stage },
      operationId: nonEmptyString,
      [readinessProperty]: { type: 'boolean' },
      contract: { $ref: 'endpoint-contract.schema.json' },
      sourceEvidenceIds: evidenceIdsSchema,
      reconciliationBasis: {
        type: 'array',
        items: reconciliationResolutionSchema,
      },
      unresolvedClaimGroupIds: optionalEvidenceIdsSchema,
    },
    additionalProperties: false,
  };
}

export const planningContractSchema = contractProjectionSchema(
  PLANNING_CONTRACT_SCHEMA_PATH,
  'PlanningContractProjection',
  PLANNING_CONTRACT_SCHEMA_VERSION,
  'planning',
);
export const resolvedContractSchema = contractProjectionSchema(
  RESOLVED_CONTRACT_SCHEMA_PATH,
  'ResolvedContractProjection',
  RESOLVED_CONTRACT_SCHEMA_VERSION,
  'resolved',
);

const artifactPath = { type: 'string', minLength: 1 } as const;
const readinessOutcome = {
  enum: ['candidate-ready', 'review-required', 'blocked'],
} as const;

export const inventorySchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: INVENTORY_SCHEMA_PATH,
  title: 'InventoryArtifact',
  type: 'object',
  required: ['schemaVersion', 'operations'],
  properties: {
    schemaVersion: { const: INVENTORY_SCHEMA_VERSION },
    operations: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'operationId',
          'slug',
          'contributingSourceIds',
          'validationResult',
          'responseExtractionCompleteness',
          'findingCount',
          'highSeverityFindingCount',
          'pendingDecisionCount',
          'readiness',
          'artifacts',
        ],
        properties: {
          operationId: nonEmptyString,
          slug: nonEmptyString,
          service: { type: 'string' },
          documentationUrl: { type: 'string' },
          method: { type: 'string' },
          path: { type: 'string' },
          contributingSourceIds: {
            type: 'array',
            uniqueItems: true,
            items: nonEmptyString,
          },
          validationResult: {
            enum: [
              'pass',
              'fail',
              'indeterminate',
              'execution-error',
              'not-run',
            ],
          },
          responseExtractionCompleteness: { type: 'string' },
          findingCount: { type: 'integer', minimum: 0 },
          highSeverityFindingCount: { type: 'integer', minimum: 0 },
          pendingDecisionCount: { type: 'integer', minimum: 0 },
          readiness: {
            enum: [
              'candidate-ready',
              'review-required',
              'blocked',
              'not-evaluated',
            ],
          },
          artifacts: {
            type: 'object',
            required: ['evidenceIndex', 'openapiInput', 'report', 'review'],
            properties: {
              planningContract: artifactPath,
              planningContractCandidates: {
                type: 'array',
                items: artifactPath,
              },
              resolvedContract: artifactPath,
              resolvedContractCandidates: {
                type: 'array',
                items: artifactPath,
              },
              evidenceIndex: artifactPath,
              openapiInput: artifactPath,
              report: artifactPath,
              review: artifactPath,
              probePlan: artifactPath,
              sourceMap: artifactPath,
              responseCatalog: artifactPath,
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

const runFindingSchema = {
  type: 'object',
  required: [
    'id',
    'reportId',
    'category',
    'evidence',
    'operationId',
    'endpointSlug',
    'endpointReport',
  ],
  properties: {
    id: nonEmptyString,
    reportId: nonEmptyString,
    severity: { type: 'string' },
    category: nonEmptyString,
    parameter: { type: 'string' },
    probeValue: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
    requestAccepted: { type: 'boolean' },
    behaviorRelativeToBaseline: { type: 'string' },
    summary: { type: 'string' },
    interpretation: { type: 'string' },
    evidenceClass: { type: 'string' },
    evidence: { type: 'array', items: { type: 'string' } },
    details: { type: 'object' },
    operationId: nonEmptyString,
    endpointSlug: nonEmptyString,
    endpointReport: artifactPath,
  },
  additionalProperties: false,
} as const;

export const findingsCatalogSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: FINDINGS_CATALOG_SCHEMA_PATH,
  title: 'FindingsCatalog',
  type: 'object',
  required: ['schemaVersion', 'findings'],
  properties: {
    schemaVersion: { const: FINDINGS_CATALOG_SCHEMA_VERSION },
    findings: { type: 'array', items: runFindingSchema },
  },
  additionalProperties: false,
};

export const decisionsCatalogSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: DECISIONS_CATALOG_SCHEMA_PATH,
  title: 'DecisionsCatalog',
  type: 'object',
  required: ['schemaVersion', 'decisions'],
  properties: {
    schemaVersion: { const: DECISIONS_CATALOG_SCHEMA_VERSION },
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'id',
          'reportId',
          'operationId',
          'endpointSlug',
          'endpointReport',
        ],
        properties: {
          id: nonEmptyString,
          reportId: nonEmptyString,
          status: { type: 'string' },
          question: { type: 'string' },
          parameter: { type: 'string' },
          resolution: {
            anyOf: [
              { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
              { type: 'null' },
            ],
          },
          evidence: { $ref: 'evidence-item.schema.json#/$defs/jsonValue' },
          operationId: nonEmptyString,
          endpointSlug: nonEmptyString,
          endpointReport: artifactPath,
        },
        additionalProperties: {
          $ref: 'evidence-item.schema.json#/$defs/jsonValue',
        },
      },
    },
  },
  additionalProperties: false,
};

const readinessExceptionSchema = {
  type: 'object',
  required: ['operation', 'gate', 'reason', 'approvedBy', 'references'],
  properties: {
    operation: nonEmptyString,
    gate: nonEmptyString,
    reason: nonEmptyString,
    approvedBy: nonEmptyString,
    references: { type: 'array', minItems: 1, items: nonEmptyString },
  },
  additionalProperties: false,
} as const;

export const releaseReadinessSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: RELEASE_READINESS_SCHEMA_PATH,
  title: 'ReleaseReadinessArtifact',
  type: 'object',
  required: [
    'schemaVersion',
    'outcome',
    'summary',
    'configuration',
    'operations',
    'unusedExceptions',
  ],
  properties: {
    schemaVersion: { const: RELEASE_READINESS_SCHEMA_VERSION },
    outcome: readinessOutcome,
    summary: { type: 'string' },
    configuration: {
      type: 'object',
      required: ['gates', 'exceptions'],
      properties: {
        gates: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'enabled', 'unmet', 'configured'],
            properties: {
              id: nonEmptyString,
              enabled: { type: 'boolean' },
              unmet: { enum: ['review-required', 'blocked'] },
              configured: { type: 'boolean' },
            },
            additionalProperties: false,
          },
        },
        exceptions: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
    unusedExceptions: { type: 'array', items: readinessExceptionSchema },
    operations: {
      type: 'array',
      items: {
        type: 'object',
        required: ['operationId', 'slug', 'outcome', 'gates'],
        properties: {
          operationId: nonEmptyString,
          slug: nonEmptyString,
          outcome: readinessOutcome,
          notRun: {
            type: 'object',
            required: ['reason', 'schemes'],
            properties: {
              reason: { const: 'security-unsatisfied' },
              schemes: { type: 'array', minItems: 1, items: nonEmptyString },
            },
            additionalProperties: false,
          },
          gates: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'outcome', 'summary', 'references'],
              properties: {
                id: nonEmptyString,
                outcome: {
                  enum: ['pass', 'excepted', 'review-required', 'blocked'],
                },
                summary: { type: 'string' },
                references: { type: 'array', items: artifactPath },
                exception: {
                  type: 'object',
                  required: [
                    'reason',
                    'approvedBy',
                    'references',
                    'unmetOutcome',
                  ],
                  properties: {
                    reason: nonEmptyString,
                    approvedBy: nonEmptyString,
                    references: {
                      type: 'array',
                      minItems: 1,
                      items: nonEmptyString,
                    },
                    unmetOutcome: { enum: ['review-required', 'blocked'] },
                  },
                  additionalProperties: false,
                },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

export const evidenceIndexSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: EVIDENCE_INDEX_SCHEMA_PATH,
  title: 'EvidenceIndexArtifact',
  type: 'object',
  required: ['schemaVersion', 'executions'],
  properties: {
    schemaVersion: { const: EVIDENCE_INDEX_SCHEMA_VERSION },
    executions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['executionId', 'payloadKind', 'observations', 'artifact'],
        properties: {
          executionId: nonEmptyString,
          probeFamily: { type: 'string' },
          result: { type: 'string' },
          httpStatus: { type: 'integer' },
          acceptance: { type: 'string' },
          latencyMs: { type: 'number', minimum: 0 },
          payloadKind: {
            enum: ['json', 'binary', 'text', 'empty', 'unavailable'],
          },
          observations: {
            type: 'object',
            required: ['structuralComparison', 'semanticAssertionResults'],
            properties: {
              structuralComparison: { type: 'boolean' },
              semanticAssertionResults: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            additionalProperties: false,
          },
          artifact: artifactPath,
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

export const manifestSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: MANIFEST_SCHEMA_PATH,
  title: 'RunManifest',
  type: 'object',
  required: [
    'schemaVersion',
    'tool',
    'run',
    'execution',
    'configuration',
    'providers',
    'adapters',
    'plugins',
    'schemaVersions',
    'statistics',
    'warnings',
    'artifacts',
  ],
  properties: {
    schemaVersion: { const: MANIFEST_SCHEMA_VERSION },
    plugins: {
      type: 'array',
      items: {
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
    tool: {
      type: 'object',
      required: ['name', 'version'],
      properties: { name: nonEmptyString, version: nonEmptyString },
      additionalProperties: false,
    },
    run: {
      type: 'object',
      required: ['id', 'startedAt', 'completedAt', 'status'],
      properties: {
        id: nonEmptyString,
        startedAt: { type: 'string', format: 'date-time' },
        completedAt: { type: 'string', format: 'date-time' },
        status: { enum: ['completed', 'completed-with-warnings'] },
      },
      additionalProperties: false,
    },
    execution: {
      type: 'object',
      required: ['mode', 'allowWriteMethods'],
      properties: {
        mode: { enum: ['dry-run', 'live'] },
        allowWriteMethods: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    configuration: { type: 'object' },
    providers: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'version'],
        properties: { name: nonEmptyString, version: nonEmptyString },
        additionalProperties: false,
      },
    },
    adapters: { type: 'array', uniqueItems: true, items: nonEmptyString },
    schemaVersions: {
      type: 'object',
      additionalProperties: {
        anyOf: [{ type: 'string' }, { type: 'integer' }],
      },
    },
    statistics: { type: 'object' },
    warnings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['code', 'count'],
        properties: {
          code: nonEmptyString,
          count: { type: 'integer', minimum: 1 },
        },
        additionalProperties: false,
      },
    },
    artifacts: { type: 'object', additionalProperties: true },
  },
  additionalProperties: false,
};

export const endpointReportSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: ENDPOINT_REPORT_SCHEMA_PATH,
  title: 'EndpointValidationReport',
  type: 'object',
  required: ['schemaVersion', 'generatedAt', 'operation', 'openapiInputRef'],
  properties: {
    schemaVersion: { const: ENDPOINT_REPORT_SCHEMA_VERSION },
    generatedAt: { type: 'string', format: 'date-time' },
    service: { type: 'string' },
    documentationUrl: { type: 'string' },
    operation: {
      type: 'object',
      properties: {
        service: { type: 'string' },
        method: { type: 'string' },
        path: { type: 'string' },
      },
      additionalProperties: false,
    },
    sourceCompleteness: {
      type: 'object',
      additionalProperties: { type: 'object' },
    },
    applicationStatus: { type: 'object' },
    openapiInputRef: { const: 'openapi-input.json' },
    postman: { type: 'object' },
    probeSummary: { type: 'object' },
    executions: { type: 'array', items: { type: 'object' } },
    findings: { type: 'array', items: { type: 'object' } },
    sourceConflicts: { type: 'array', items: { type: 'object' } },
    decisions: { type: 'array', items: { type: 'object' } },
    responseObservations: { type: 'object' },
    responseVariants: { type: 'object' },
    evidenceIndex: { type: 'object', additionalProperties: artifactPath },
  },
  additionalProperties: false,
};

export const executionEvidenceSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: EXECUTION_EVIDENCE_SCHEMA_PATH,
  title: 'ExecutionEvidenceArtifact',
  type: 'object',
  required: ['schemaVersion', 'response'],
  properties: {
    schemaVersion: { const: EXECUTION_EVIDENCE_SCHEMA_VERSION },
    id: { type: 'string' },
    rule: { type: 'string' },
    source: { type: 'object' },
    probe: { type: 'object' },
    expectation: { type: 'object' },
    expectedAcceptance: { type: 'string' },
    request: { type: 'object' },
    attempts: { type: 'array', items: { type: 'object' } },
    response: { type: 'object' },
    validation: { type: 'object' },
    responseObservations: { type: 'object' },
    structuralComparison: { type: 'object' },
    semanticValidation: { type: 'object' },
  },
  additionalProperties: false,
};

const plannedRequestSchema = {
  type: 'object',
  required: ['method', 'url', 'headerNames', 'hasBody'],
  properties: {
    method: nonEmptyString,
    url: nonEmptyString,
    headerNames: { type: 'array', items: nonEmptyString },
    hasBody: { type: 'boolean' },
  },
  additionalProperties: false,
} as const;

export const probePlanSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: PROBE_PLAN_SCHEMA_PATH,
  title: 'ProbePlan',
  type: 'object',
  required: [
    'schemaVersion',
    'operationId',
    'mode',
    'baseline',
    'blockedReason',
    'notRun',
    'security',
    'selection',
    'counts',
    'cases',
    'omitted',
  ],
  properties: {
    schemaVersion: { const: PROBE_PLAN_SCHEMA_VERSION },
    operationId: nonEmptyString,
    mode: { enum: ['dry-run', 'live'] },
    baseline: { anyOf: [{ type: 'null' }, plannedRequestSchema] },
    blockedReason: { type: ['string', 'null'] },
    notRun: {
      anyOf: [
        { type: 'null' },
        {
          type: 'object',
          required: ['reason', 'schemes'],
          properties: {
            reason: { const: 'security-unsatisfied' },
            schemes: { type: 'array', minItems: 1, items: nonEmptyString },
          },
          additionalProperties: false,
        },
      ],
    },
    security: {
      type: 'object',
      required: ['status', 'schemes', 'mappings'],
      properties: {
        status: {
          enum: ['not-required', 'satisfied', 'unsatisfied', 'negative-probe'],
        },
        schemes: { type: 'array', items: nonEmptyString },
        mappings: {
          type: 'array',
          items: {
            type: 'object',
            required: ['scheme', 'source', 'credentialSource'],
            properties: {
              scheme: nonEmptyString,
              source: { enum: ['explicit', 'inferred'] },
              credentialSource: nonEmptyString,
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    selection: {
      type: 'object',
      required: [
        'documented',
        'generatedTotal',
        'generatedSelected',
        'omitted',
        'maxGeneratedPerEndpoint',
        'disabledFamilies',
      ],
      properties: {
        documented: { type: 'integer', minimum: 0 },
        generatedTotal: { type: 'integer', minimum: 0 },
        generatedSelected: { type: 'integer', minimum: 0 },
        omitted: { type: 'integer', minimum: 0 },
        maxGeneratedPerEndpoint: { type: 'integer', minimum: 0 },
        disabledFamilies: { type: 'array', items: nonEmptyString },
      },
      additionalProperties: false,
    },
    counts: {
      type: 'object',
      required: ['planned', 'executable', 'blocked'],
      properties: {
        planned: { type: 'integer', minimum: 0 },
        executable: { type: 'integer', minimum: 0 },
        blocked: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
    cases: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'rule', 'expectedAcceptance', 'request', 'safety'],
        properties: {
          id: nonEmptyString,
          rule: nonEmptyString,
          expectedAcceptance: nonEmptyString,
          description: { type: 'string' },
          change: {
            type: 'object',
            required: ['action', 'parameter'],
            properties: {
              action: { enum: ['set', 'omit'] },
              parameter: nonEmptyString,
              location: { type: 'string' },
              value: {},
            },
            additionalProperties: false,
          },
          evidence: { type: 'string' },
          request: plannedRequestSchema,
          safety: {
            type: 'object',
            required: ['classification'],
            properties: {
              classification: { enum: ['executable', 'blocked'] },
              code: {
                enum: [
                  'dry-run',
                  'unresolved-placeholder',
                  'request-origin-outside-api-base',
                  'server-origin-mismatch',
                  'write-method-blocked',
                ],
              },
              reason: { type: 'string' },
            },
            additionalProperties: false,
          },
          origin: {
            type: 'object',
            required: [
              'plugin',
              'pluginVersion',
              'provider',
              'probeId',
              'safety',
              'basis',
            ],
            properties: {
              plugin: nonEmptyString,
              pluginVersion: nonEmptyString,
              provider: nonEmptyString,
              probeId: nonEmptyString,
              safety: { enum: ['read-only', 'state-changing'] },
              basis: {
                type: 'object',
                required: ['parameters', 'examples'],
                properties: {
                  parameters: { type: 'array', items: nonEmptyString },
                  examples: {
                    type: 'array',
                    items: { type: 'integer', minimum: 0 },
                  },
                },
                additionalProperties: false,
              },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
    },
    omitted: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'rule', 'reason'],
        properties: {
          id: nonEmptyString,
          rule: nonEmptyString,
          parameter: { type: 'string' },
          reason: nonEmptyString,
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

const count = { type: 'integer', minimum: 0 } as const;
const completenessCounts = {
  type: 'object',
  required: ['complete', 'partial', 'unavailable'],
  properties: { complete: count, partial: count, unavailable: count },
  additionalProperties: false,
} as const;
const completenessStatus = {
  enum: ['complete', 'partial', 'unavailable'],
} as const;

export const extractionCoverageSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: EXTRACTION_COVERAGE_SCHEMA_PATH,
  title: 'ExtractionCoverage',
  type: 'object',
  required: [
    'schemaVersion',
    'totals',
    'sources',
    'operations',
    'inputsNeedingAttention',
  ],
  properties: {
    schemaVersion: { const: EXTRACTION_COVERAGE_SCHEMA_VERSION },
    totals: {
      type: 'object',
      required: [
        'sources',
        'inputs',
        'inputsWithOperations',
        'inputsNeedingAttention',
        'operations',
        'parameters',
        'responses',
        'operationsWithRequestExamples',
        'responseFields',
        'reproducibleBaselines',
        'operationsExecuted',
        'operationsNeedingAttention',
      ],
      properties: {
        sources: count,
        inputs: count,
        inputsWithOperations: count,
        inputsNeedingAttention: count,
        operations: count,
        parameters: completenessCounts,
        responses: completenessCounts,
        operationsWithRequestExamples: count,
        responseFields: {
          type: 'object',
          required: ['explicit', 'structural', 'unresolved'],
          properties: { explicit: count, structural: count, unresolved: count },
          additionalProperties: false,
        },
        reproducibleBaselines: count,
        operationsExecuted: count,
        operationsNeedingAttention: count,
      },
      additionalProperties: false,
    },
    sources: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'sourceId',
          'kind',
          'provider',
          'profiles',
          'inputs',
          'inputsWithOperations',
          'operations',
          'completeness',
          'diagnostics',
        ],
        properties: {
          sourceId: nonEmptyString,
          kind: nonEmptyString,
          provider: nonEmptyString,
          profiles: { type: 'array', items: nonEmptyString },
          inputs: count,
          inputsWithOperations: count,
          operations: count,
          completeness: completenessCounts,
          diagnostics: { type: 'object', additionalProperties: count },
        },
        additionalProperties: false,
      },
    },
    operations: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'operationId',
          'slug',
          'sourceIds',
          'parameters',
          'responses',
          'requestExamples',
          'responseExamples',
          'reproducibleBaseline',
          'testedClaims',
          'unsupportedStructures',
          'needs',
        ],
        properties: {
          operationId: nonEmptyString,
          slug: nonEmptyString,
          documentationUrl: { type: 'string' },
          sourceIds: { type: 'array', items: nonEmptyString },
          parameters: {
            type: 'object',
            required: ['status', 'count'],
            properties: { status: completenessStatus, count },
            additionalProperties: false,
          },
          responses: {
            type: 'object',
            required: [
              'status',
              'fields',
              'explicitPaths',
              'structuralPaths',
              'unresolvedPaths',
              'binary',
            ],
            properties: {
              status: completenessStatus,
              fields: count,
              explicitPaths: count,
              structuralPaths: count,
              unresolvedPaths: count,
              binary: { type: 'boolean' },
            },
            additionalProperties: false,
          },
          requestExamples: count,
          responseExamples: count,
          reproducibleBaseline: { type: 'boolean' },
          notRun: {
            type: 'object',
            required: ['reason', 'schemes'],
            properties: {
              reason: { const: 'security-unsatisfied' },
              schemes: { type: 'array', minItems: 1, items: nonEmptyString },
            },
            additionalProperties: false,
          },
          testedClaims: {
            type: 'object',
            required: ['planned', 'executed', 'blocked'],
            properties: { planned: count, executed: count, blocked: count },
            additionalProperties: false,
          },
          unsupportedStructures: { type: 'array', items: nonEmptyString },
          needs: {
            type: 'array',
            items: {
              type: 'object',
              required: ['code', 'action'],
              properties: { code: nonEmptyString, action: nonEmptyString },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
    inputsNeedingAttention: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'sourceId',
          'locator',
          'completeness',
          'diagnostics',
          'suggestions',
        ],
        properties: {
          sourceId: nonEmptyString,
          locator: nonEmptyString,
          completeness: completenessStatus,
          diagnostics: { type: 'array', items: nonEmptyString },
          suggestions: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

export const sourceMapSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: SOURCE_MAP_SCHEMA_PATH,
  title: 'OperationSourceMap',
  type: 'object',
  required: [
    'schemaVersion',
    'operationId',
    'contracts',
    'sources',
    'evidence',
    'facts',
  ],
  properties: {
    schemaVersion: { const: SOURCE_MAP_SCHEMA_VERSION },
    operationId: nonEmptyString,
    contracts: {
      type: 'array',
      items: {
        type: 'object',
        required: ['stage', 'artifact', 'canonical'],
        properties: {
          stage: { enum: ['planning', 'resolved'] },
          artifact: artifactPath,
          canonical: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    },
    sources: {
      type: 'array',
      items: {
        type: 'object',
        required: ['sourceId', 'kind', 'locator', 'provider'],
        properties: {
          sourceId: nonEmptyString,
          configuredSourceId: nonEmptyString,
          kind: nonEmptyString,
          locator: nonEmptyString,
          provider: nonEmptyString,
          label: nonEmptyString,
        },
        additionalProperties: false,
      },
    },
    evidence: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'evidenceId',
          'sourceId',
          'subjectId',
          'modality',
          'provider',
        ],
        properties: {
          evidenceId: nonEmptyString,
          sourceId: nonEmptyString,
          subjectId: nonEmptyString,
          modality: { enum: ['declared', 'observed', 'decided', 'derived'] },
          pointer: { type: 'string' },
          provider: nonEmptyString,
          adapter: nonEmptyString,
        },
        additionalProperties: false,
      },
    },
    facts: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'artifact',
          'stage',
          'pointer',
          'subjectIds',
          'evidenceIds',
          'resolutions',
        ],
        properties: {
          artifact: artifactPath,
          stage: { enum: ['planning', 'resolved'] },
          pointer: { type: 'string', pattern: '^/' },
          subjectIds: { type: 'array', items: nonEmptyString },
          evidenceIds: { type: 'array', items: nonEmptyString },
          resolutions: {
            type: 'array',
            items: {
              type: 'object',
              required: ['claimGroupId', 'ruleId', 'status', 'reason'],
              properties: {
                claimGroupId: nonEmptyString,
                ruleId: nonEmptyString,
                status: { enum: ['selected', 'unresolved'] },
                reason: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

const jsonValue = {
  $ref: 'evidence-item.schema.json#/$defs/jsonValue',
} as const;

export const responseCatalogSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: RESPONSE_CATALOG_SCHEMA_PATH,
  title: 'ResponseCatalog',
  type: 'object',
  required: [
    'schemaVersion',
    'operationId',
    'documented',
    'observed',
    'summary',
  ],
  properties: {
    schemaVersion: { const: RESPONSE_CATALOG_SCHEMA_VERSION },
    operationId: nonEmptyString,
    documented: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'status', 'mediaTypes', 'evidenceIds'],
        properties: {
          id: nonEmptyString,
          status: {
            type: 'string',
            pattern: '^(?:[1-5](?:\\d\\d|XX)|default|unspecified)$',
          },
          description: { type: 'string' },
          mediaTypes: { type: 'array', items: nonEmptyString },
          schema: jsonValue,
          fields: {
            type: 'array',
            items: {
              type: 'object',
              required: ['path'],
              properties: {
                path: { type: 'string' },
                type: { type: 'string' },
                required: { type: 'boolean' },
              },
              additionalProperties: false,
            },
          },
          sample: jsonValue,
          evidenceIds: { type: 'array', items: nonEmptyString },
        },
        additionalProperties: false,
      },
    },
    observed: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'id',
          'httpStatus',
          'acceptance',
          'schema',
          'conditionalFields',
          'executions',
        ],
        properties: {
          id: nonEmptyString,
          httpStatus: { type: 'integer', minimum: 100, maximum: 599 },
          acceptance: {
            enum: ['accepted', 'application-error', 'rejected', 'unknown'],
          },
          mediaType: nonEmptyString,
          applicationStatus: { type: 'array', items: jsonValue },
          schema: {
            type: 'object',
            required: ['executions', 'fields'],
            properties: {
              executions: { type: 'integer', minimum: 1 },
              fields: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['path', 'types', 'observedIn'],
                  properties: {
                    path: nonEmptyString,
                    types: { type: 'array', items: nonEmptyString },
                    observedIn: { type: 'integer', minimum: 1 },
                  },
                  additionalProperties: false,
                },
              },
            },
            additionalProperties: false,
          },
          conditionalFields: { type: 'array', items: nonEmptyString },
          sample: jsonValue,
          matchesDocumented: nonEmptyString,
          executions: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              required: ['executionId', 'artifact'],
              properties: {
                executionId: nonEmptyString,
                artifact: artifactPath,
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
    summary: {
      type: 'object',
      required: [
        'documentedStatuses',
        'observedStatuses',
        'documentedOnly',
        'observedOnly',
      ],
      properties: {
        documentedStatuses: { type: 'array', items: { type: 'string' } },
        observedStatuses: { type: 'array', items: { type: 'integer' } },
        documentedOnly: { type: 'array', items: { type: 'string' } },
        observedOnly: { type: 'array', items: { type: 'integer' } },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
};

const stringArray = { type: 'array', items: nonEmptyString } as const;

export const openApiProvenanceSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: OPENAPI_PROVENANCE_SCHEMA_PATH,
  title: 'OpenApiCandidateProvenance',
  type: 'object',
  required: ['schemaVersion', 'specification', 'candidate', 'entries'],
  properties: {
    schemaVersion: { const: OPENAPI_PROVENANCE_SCHEMA_VERSION },
    specification: nonEmptyString,
    candidate: { const: true },
    entries: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'pointer',
          'evidenceIds',
          'resolutionRules',
          'claimGroupIds',
          'projectionRules',
          'humanDecision',
        ],
        properties: {
          pointer: { type: 'string', pattern: '^/' },
          operationId: nonEmptyString,
          evidenceIds: stringArray,
          resolutionRules: stringArray,
          claimGroupIds: stringArray,
          projectionRules: stringArray,
          humanDecision: { type: 'boolean' },
        },
        // Every generated fact is backed by evidence or a named deterministic projection rule.
        anyOf: [
          { properties: { evidenceIds: { minItems: 1 } } },
          { properties: { projectionRules: { minItems: 1 } } },
        ],
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

export const openApiUnresolvedSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: OPENAPI_UNRESOLVED_SCHEMA_PATH,
  title: 'OpenApiCandidateUnresolved',
  type: 'object',
  required: ['schemaVersion', 'specification', 'entries'],
  properties: {
    schemaVersion: { const: OPENAPI_UNRESOLVED_SCHEMA_VERSION },
    specification: nonEmptyString,
    entries: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'id',
          'operationId',
          'kind',
          'summary',
          'subjectIds',
          'claimGroupIds',
          'evidenceIds',
          'executions',
        ],
        properties: {
          id: nonEmptyString,
          operationId: nonEmptyString,
          kind: {
            enum: [
              'conflicting-evidence',
              'observed-undocumented-status',
              'inexpressible-fact',
              'undeclared-path-parameter',
              'no-documented-response',
              'circular-schema',
              'unstructured-authentication',
              'duplicate-operation-id',
              'conflicting-security-scheme',
              'body-parameter-not-projected',
              'enum-type-mismatch',
            ],
          },
          summary: nonEmptyString,
          pointer: { type: 'string', pattern: '^/' },
          subjectIds: stringArray,
          claimGroupIds: stringArray,
          evidenceIds: stringArray,
          executions: {
            type: 'array',
            items: {
              type: 'object',
              required: ['executionId', 'artifact'],
              properties: {
                executionId: nonEmptyString,
                artifact: artifactPath,
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

const sectionStatus = { enum: ['complete', 'partial', 'unavailable'] } as const;

export const inspectionReportSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: INSPECTION_REPORT_SCHEMA_PATH,
  title: 'InspectionReport',
  type: 'object',
  required: [
    'schemaVersion',
    'generatedAt',
    'mode',
    'runtimeRequests',
    'summary',
    'sources',
    'inputs',
    'failures',
  ],
  properties: {
    schemaVersion: { const: INSPECTION_REPORT_SCHEMA_VERSION },
    generatedAt: { type: 'string', format: 'date-time' },
    mode: { const: 'read-only' },
    runtimeRequests: { const: 0 },
    summary: {
      type: 'object',
      required: [
        'inputs',
        'inputsWithOperations',
        'operations',
        'failures',
        'diagnostics',
      ],
      properties: {
        inputs: count,
        inputsWithOperations: count,
        operations: count,
        failures: count,
        diagnostics: { type: 'object', additionalProperties: count },
      },
      additionalProperties: false,
    },
    sources: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'kind', 'provider', 'location', 'profiles'],
        properties: {
          id: nonEmptyString,
          kind: nonEmptyString,
          provider: nonEmptyString,
          location: nonEmptyString,
          profiles: { type: 'array', items: nonEmptyString },
        },
        additionalProperties: false,
      },
    },
    inputs: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'sourceId',
          'kind',
          'locator',
          'configuredProfiles',
          'likelyProfiles',
          'completeness',
          'operations',
          'diagnostics',
          'suggestedActions',
        ],
        properties: {
          sourceId: nonEmptyString,
          kind: nonEmptyString,
          locator: nonEmptyString,
          provider: nonEmptyString,
          adapter: nonEmptyString,
          configuredProfiles: { type: 'array', items: nonEmptyString },
          likelyProfiles: {
            type: 'array',
            items: {
              type: 'object',
              required: ['profile', 'reason'],
              properties: { profile: nonEmptyString, reason: nonEmptyString },
              additionalProperties: false,
            },
          },
          completeness: sectionStatus,
          operations: {
            type: 'array',
            items: {
              type: 'object',
              required: [
                'operationId',
                'method',
                'path',
                'endpointIdentity',
                'requestExamples',
                'parameters',
                'responses',
              ],
              properties: {
                operationId: nonEmptyString,
                method: nonEmptyString,
                path: nonEmptyString,
                endpointIdentity: {
                  enum: [
                    'detected',
                    'declared-attribute',
                    'explicit-contract',
                    'specification',
                  ],
                },
                requestExamples: {
                  type: 'object',
                  required: ['detected', 'parsed'],
                  properties: { detected: count, parsed: count },
                  additionalProperties: false,
                },
                parameters: {
                  type: 'object',
                  required: ['count', 'status'],
                  properties: { count, status: sectionStatus },
                  additionalProperties: false,
                },
                responses: {
                  type: 'object',
                  required: ['status', 'fields', 'unresolvedPaths', 'binary'],
                  properties: {
                    status: sectionStatus,
                    fields: count,
                    unresolvedPaths: count,
                    binary: { type: 'boolean' },
                  },
                  additionalProperties: false,
                },
              },
              additionalProperties: false,
            },
          },
          diagnostics: {
            type: 'array',
            items: {
              type: 'object',
              required: ['code', 'severity', 'message'],
              properties: {
                code: nonEmptyString,
                severity: { enum: ['info', 'warning', 'error'] },
                message: nonEmptyString,
                suggestion: { type: 'string' },
                operationId: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
          suggestedActions: {
            type: 'array',
            items: {
              type: 'object',
              required: ['code', 'action'],
              properties: { code: nonEmptyString, action: nonEmptyString },
              additionalProperties: false,
            },
          },
          fixture: nonEmptyString,
        },
        additionalProperties: false,
      },
    },
    failures: {
      type: 'array',
      items: {
        type: 'object',
        required: ['sourceId', 'url', 'status'],
        properties: {
          sourceId: nonEmptyString,
          url: { type: 'string' },
          status: { type: 'integer' },
          error: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
    fixtures: {
      type: 'object',
      required: ['directory', 'stability', 'files'],
      properties: {
        directory: nonEmptyString,
        stability: { const: 'unstable-debug' },
        files: { type: 'array', items: nonEmptyString },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
};

const pluginIdentitySchema = {
  type: 'object',
  required: ['name', 'version'],
  properties: { name: nonEmptyString, version: nonEmptyString },
  additionalProperties: false,
} as const;
const extensionKinds = [
  'documentation-adapter',
  'evidence-provider',
  'request-builder',
  'authentication-provider',
  'acceptance-classifier',
  'probe-provider',
];

export const pluginsSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: PLUGINS_SCHEMA_PATH,
  title: 'PluginRegistry',
  type: 'object',
  required: ['schemaVersion', 'extensionApiVersion', 'plugins', 'diagnostics'],
  properties: {
    schemaVersion: { const: PLUGINS_SCHEMA_VERSION },
    extensionApiVersion: nonEmptyString,
    plugins: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'name',
          'version',
          'apiVersion',
          'module',
          'provides',
          'requires',
          'extensions',
        ],
        properties: {
          name: nonEmptyString,
          version: nonEmptyString,
          apiVersion: nonEmptyString,
          module: nonEmptyString,
          provides: {
            type: 'array',
            uniqueItems: true,
            items: { enum: extensionKinds },
          },
          requires: {
            type: 'object',
            required: ['network', 'credentials'],
            properties: {
              network: { type: 'boolean' },
              credentials: { type: 'array', items: nonEmptyString },
            },
            additionalProperties: false,
          },
          extensions: {
            type: 'array',
            items: {
              type: 'object',
              required: ['kind', 'name', 'version'],
              properties: {
                kind: { enum: extensionKinds },
                name: nonEmptyString,
                version: nonEmptyString,
                sourceKinds: { type: 'array', items: nonEmptyString },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
    diagnostics: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'code',
          'severity',
          'plugin',
          'extension',
          'operation',
          'message',
          'recovery',
        ],
        properties: {
          code: {
            enum: [
              'PLUGIN_EXTENSION_FAILED',
              'PLUGIN_OUTPUT_INVALID',
              'PLUGIN_EXTENSION_AMBIGUOUS',
            ],
          },
          severity: { const: 'warning' },
          plugin: pluginIdentitySchema,
          extension: {
            type: 'object',
            required: ['kind', 'name'],
            properties: {
              kind: { enum: extensionKinds },
              name: nonEmptyString,
            },
            additionalProperties: false,
          },
          operation: nonEmptyString,
          message: nonEmptyString,
          recovery: nonEmptyString,
          operationId: nonEmptyString,
          configuredSourceId: nonEmptyString,
          locator: nonEmptyString,
          endpointReport: artifactPath,
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

export const foundationalArtifactSchemas = {
  sourceDescriptor: {
    path: SOURCE_DESCRIPTOR_SCHEMA_PATH,
    schema: sourceDescriptorSchema,
  },
  evidenceItem: { path: EVIDENCE_ITEM_SCHEMA_PATH, schema: evidenceItemSchema },
  sourceRegistry: {
    path: SOURCE_REGISTRY_SCHEMA_PATH,
    schema: sourceRegistrySchema,
  },
  evidenceLedger: {
    path: EVIDENCE_LEDGER_SCHEMA_PATH,
    schema: evidenceLedgerSchema,
  },
  claimGroup: { path: CLAIM_GROUP_SCHEMA_PATH, schema: claimGroupSchema },
  claimGroups: { path: CLAIM_GROUPS_SCHEMA_PATH, schema: claimGroupsSchema },
  sourceConflict: {
    path: SOURCE_CONFLICT_SCHEMA_PATH,
    schema: sourceConflictSchema,
  },
  sourceConflicts: {
    path: SOURCE_CONFLICTS_SCHEMA_PATH,
    schema: sourceConflictsSchema,
  },
  endpointContract: {
    path: ENDPOINT_CONTRACT_SCHEMA_PATH,
    schema: endpointContractSchema,
  },
  planningContract: {
    path: PLANNING_CONTRACT_SCHEMA_PATH,
    schema: planningContractSchema,
  },
  resolvedContract: {
    path: RESOLVED_CONTRACT_SCHEMA_PATH,
    schema: resolvedContractSchema,
  },
  manifest: { path: MANIFEST_SCHEMA_PATH, schema: manifestSchema },
  inventory: { path: INVENTORY_SCHEMA_PATH, schema: inventorySchema },
  findings: {
    path: FINDINGS_CATALOG_SCHEMA_PATH,
    schema: findingsCatalogSchema,
  },
  decisions: {
    path: DECISIONS_CATALOG_SCHEMA_PATH,
    schema: decisionsCatalogSchema,
  },
  releaseReadiness: {
    path: RELEASE_READINESS_SCHEMA_PATH,
    schema: releaseReadinessSchema,
  },
  evidenceIndex: {
    path: EVIDENCE_INDEX_SCHEMA_PATH,
    schema: evidenceIndexSchema,
  },
  endpointReport: {
    path: ENDPOINT_REPORT_SCHEMA_PATH,
    schema: endpointReportSchema,
  },
  executionEvidence: {
    path: EXECUTION_EVIDENCE_SCHEMA_PATH,
    schema: executionEvidenceSchema,
  },
  manualContract: {
    path: MANUAL_CONTRACT_SCHEMA_PATH,
    schema: manualContractSchema,
  },
  probePlan: { path: PROBE_PLAN_SCHEMA_PATH, schema: probePlanSchema },
  extractionCoverage: {
    path: EXTRACTION_COVERAGE_SCHEMA_PATH,
    schema: extractionCoverageSchema,
  },
  sourceMap: { path: SOURCE_MAP_SCHEMA_PATH, schema: sourceMapSchema },
  inspectionReport: {
    path: INSPECTION_REPORT_SCHEMA_PATH,
    schema: inspectionReportSchema,
  },
  responseCatalog: {
    path: RESPONSE_CATALOG_SCHEMA_PATH,
    schema: responseCatalogSchema,
  },
  openapiProvenance: {
    path: OPENAPI_PROVENANCE_SCHEMA_PATH,
    schema: openApiProvenanceSchema,
  },
  openapiUnresolved: {
    path: OPENAPI_UNRESOLVED_SCHEMA_PATH,
    schema: openApiUnresolvedSchema,
  },
  plugins: { path: PLUGINS_SCHEMA_PATH, schema: pluginsSchema },
  discovery: { path: DISCOVERY_SCHEMA_PATH, schema: discoverySchema },
} as const;

for (const { schema } of Object.values(foundationalArtifactSchemas)) {
  const id = String(schema.$id);
  if (!schemaValidator.getSchema(id)) schemaValidator.addSchema(schema);
}

export async function writeFoundationalArtifactSchemas(
  outputDir: string,
  secrets: string[],
): Promise<void> {
  await Promise.all(
    Object.values(foundationalArtifactSchemas).map((entry) =>
      writeJson(
        path.join(outputDir, ...entry.path.split('/')),
        entry.schema,
        secrets,
      ),
    ),
  );
}
