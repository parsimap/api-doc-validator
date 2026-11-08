type JsonSchema = Readonly<Record<string, unknown>>;

export const OPENAPI_PROVENANCE_SCHEMA_VERSION = '1.0.0' as const;
export const OPENAPI_UNRESOLVED_SCHEMA_VERSION = '1.1.0' as const;

const nonEmptyString = { type: 'string', minLength: 1 } as const;
const artifactPath = { type: 'string', minLength: 1 } as const;
const stringArray = { type: 'array', items: nonEmptyString } as const;

export const OPENAPI_PROVENANCE_SCHEMA_PATH =
  'schemas/openapi-provenance.schema.json' as const;
export const OPENAPI_UNRESOLVED_SCHEMA_PATH =
  'schemas/openapi-unresolved.schema.json' as const;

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
