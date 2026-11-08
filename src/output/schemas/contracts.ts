import { ENDPOINT_CONTRACT_SCHEMA_VERSION } from '../../contracts/model.js';
import { PLANNING_CONTRACT_SCHEMA_VERSION } from '../../reconciliation/planning.js';
import { RESOLVED_CONTRACT_SCHEMA_VERSION } from '../../reconciliation/resolved.js';

type JsonSchema = Readonly<Record<string, unknown>>;

const nonEmptyString = { type: 'string', minLength: 1 } as const;

export const ENDPOINT_CONTRACT_SCHEMA_PATH =
  'schemas/endpoint-contract.schema.json' as const;
export const PLANNING_CONTRACT_SCHEMA_PATH =
  'schemas/planning-contract.schema.json' as const;
export const RESOLVED_CONTRACT_SCHEMA_PATH =
  'schemas/resolved-contract.schema.json' as const;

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
