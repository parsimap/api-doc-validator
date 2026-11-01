import type {
  DocumentationContract,
  JsonValue,
  ParameterContract,
  ResponseField,
} from '../types.js';
import { normalizeDocumentedContractValues } from '../value-normalization.js';
import { arrayContainerPath, canonicalPath } from '../path-model.js';

export const MANUAL_CONTRACT_SCHEMA_VERSION = '1.0.0' as const;
export const MANUAL_CONTRACT_SCHEMA_PATH =
  'schemas/manual-contract.schema.json' as const;

export interface ManualContractParameter {
  name: string;
  location: 'path' | 'query' | 'header' | 'cookie' | 'body';
  type?: string;
  required?: boolean;
  description?: string;
  example?: JsonValue;
  default?: JsonValue;
  minimum?: number;
  maximum?: number;
  enum?: JsonValue[];
}

export interface ManualContractResponseField {
  path: string;
  type?: string;
  required?: boolean;
  description?: string;
  example?: JsonValue;
  enum?: JsonValue[];
}

export interface ManualContractOperation {
  documentationUrl?: string;
  service?: string;
  endpoint: { method: string; path: string };
  authentication?: string[];
  parameters?: ManualContractParameter[];
  requestExamples?: Array<{
    method?: string;
    url: string;
    headers?: Record<string, string>;
  }>;
  responseExamples?: JsonValue[];
  responseFields?: ManualContractResponseField[];
  /** Authors may assert that a section is exhaustive; otherwise declared sections are partial. */
  completeness?: {
    parameters?: 'complete' | 'partial';
    responses?: 'complete' | 'partial';
  };
}

/** A hand-authored contract fragment registered as its own `manual/contract` evidence source. */
export interface ManualContractDocument {
  schemaVersion: typeof MANUAL_CONTRACT_SCHEMA_VERSION;
  description?: string;
  operations: ManualContractOperation[];
}

const nonEmptyString = { type: 'string', minLength: 1 } as const;

export const manualContractSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: MANUAL_CONTRACT_SCHEMA_PATH,
  title: 'ManualContractDocument',
  type: 'object',
  required: ['schemaVersion', 'operations'],
  properties: {
    $schema: { type: 'string' },
    schemaVersion: { const: MANUAL_CONTRACT_SCHEMA_VERSION },
    description: { type: 'string' },
    operations: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['endpoint'],
        properties: {
          documentationUrl: { type: 'string', pattern: '^https?://' },
          service: nonEmptyString,
          endpoint: {
            type: 'object',
            required: ['method', 'path'],
            properties: {
              method: {
                enum: [
                  'GET',
                  'HEAD',
                  'POST',
                  'PUT',
                  'PATCH',
                  'DELETE',
                  'OPTIONS',
                ],
              },
              path: { type: 'string', pattern: '^/' },
            },
            additionalProperties: false,
          },
          authentication: { type: 'array', items: nonEmptyString },
          parameters: {
            type: 'array',
            items: {
              type: 'object',
              required: ['name', 'location'],
              properties: {
                name: nonEmptyString,
                location: {
                  enum: ['path', 'query', 'header', 'cookie', 'body'],
                },
                type: nonEmptyString,
                required: { type: 'boolean' },
                description: { type: 'string' },
                example: {},
                default: {},
                minimum: { type: 'number' },
                maximum: { type: 'number' },
                enum: { type: 'array', minItems: 1 },
              },
              additionalProperties: false,
            },
          },
          requestExamples: {
            type: 'array',
            items: {
              type: 'object',
              required: ['url'],
              properties: {
                method: nonEmptyString,
                url: nonEmptyString,
                headers: {
                  type: 'object',
                  additionalProperties: { type: 'string' },
                },
              },
              additionalProperties: false,
            },
          },
          responseExamples: { type: 'array' },
          completeness: {
            type: 'object',
            properties: {
              parameters: { enum: ['complete', 'partial'] },
              responses: { enum: ['complete', 'partial'] },
            },
            additionalProperties: false,
          },
          responseFields: {
            type: 'array',
            items: {
              type: 'object',
              required: ['path'],
              properties: {
                path: nonEmptyString,
                type: nonEmptyString,
                required: { type: 'boolean' },
                description: { type: 'string' },
                example: {},
                enum: { type: 'array', minItems: 1 },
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
} as const;

function parameter(
  entry: ManualContractParameter,
  pointer: string,
): ParameterContract {
  return {
    name: entry.name,
    location: entry.location,
    type: entry.type,
    required: entry.required,
    description: entry.description,
    example: entry.example,
    default: entry.default,
    min: entry.minimum,
    max: entry.maximum,
    allowedValues: entry.enum ? structuredClone(entry.enum) : undefined,
    evidence: { class: 'manual', source: pointer },
  };
}

function responseField(
  entry: ManualContractResponseField,
  pointer: string,
): ResponseField {
  const canonical = canonicalPath(entry.path);
  const path =
    entry.type === 'array' ? arrayContainerPath(canonical) : canonical;
  return {
    name: path
      .split('.')
      .at(-1)
      .replace(/(?:\[\])+$/, ''),
    path,
    pathConfidence: 'explicit',
    type: entry.type,
    required: entry.required,
    description: entry.description,
    example: entry.example,
    allowedValues: entry.enum ? structuredClone(entry.enum) : undefined,
    evidence: { class: 'manual', source: pointer },
  };
}

/** Converts one contract-file operation into the internal documentation contract shape. */
export function manualOperationContract(
  operation: ManualContractOperation,
  index: number,
  locator: string,
): DocumentationContract {
  const base = `operations/${index}`;
  const parameters = (operation.parameters ?? []).map((entry, parameterIndex) =>
    parameter(entry, `${base}/parameters/${parameterIndex}`),
  );
  const responseFields = (operation.responseFields ?? []).map(
    (entry, fieldIndex) =>
      responseField(entry, `${base}/responseFields/${fieldIndex}`),
  );
  return normalizeDocumentedContractValues({
    service: operation.service,
    documentationUrl: operation.documentationUrl ?? `${locator}#/${base}`,
    isEndpointPage: true,
    endpoint: {
      method: operation.endpoint.method,
      path: operation.endpoint.path,
      evidence: { class: 'manual', source: `${base}/endpoint` },
    },
    authentication: operation.authentication ?? [],
    parameters,
    sampleRequests: (operation.requestExamples ?? []).map(
      (example, exampleIndex) => ({
        method: example.method ?? operation.endpoint.method,
        url: example.url,
        headers: example.headers,
        evidence: {
          class: 'manual',
          source: `${base}/requestExamples/${exampleIndex}`,
        },
      }),
    ),
    sampleResponses: (operation.responseExamples ?? []).map(
      (value, exampleIndex) => ({
        value,
        likelyResponse: true,
        evidence: {
          class: 'manual',
          source: `${base}/responseExamples/${exampleIndex}`,
        },
      }),
    ),
    documentedResponseFields: responseFields,
    semanticAssertions: [],
    sourceCompleteness: {
      // An explicit contract states what its author chose to declare; it does not claim to be exhaustive.
      parameters: {
        status:
          operation.completeness?.parameters ??
          (parameters.length ? 'partial' : 'unavailable'),
        parsedCount: parameters.length,
      },
      responses: {
        status:
          operation.completeness?.responses ??
          (responseFields.length ? 'partial' : 'unavailable'),
        parsedCount: responseFields.length,
        unresolvedPathCount: 0,
      },
      semantics: { status: 'unavailable', assertionCount: 0 },
    },
    behavioralStatements: [],
    referencedUrls: [],
    successCriteria: { http: '2xx-3xx' },
    source: { format: 'manual-contract', locator },
  });
}
