import path from 'node:path';
import { EVIDENCE_ITEM_SCHEMA_VERSION, SOURCE_DESCRIPTOR_SCHEMA_VERSION } from '../evidence/model.js';
import { EVIDENCE_LEDGER_SCHEMA_VERSION } from '../evidence/ledger.js';
import { writeJson } from '../util.js';

export type JsonSchema = Readonly<Record<string, unknown>>;
export const SOURCE_REGISTRY_ARTIFACT_VERSION = '1.0.0' as const;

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

export const foundationalArtifactSchemas = {
  sourceDescriptor: { path: SOURCE_DESCRIPTOR_SCHEMA_PATH, schema: sourceDescriptorSchema },
  evidenceItem: { path: EVIDENCE_ITEM_SCHEMA_PATH, schema: evidenceItemSchema },
  sourceRegistry: { path: SOURCE_REGISTRY_SCHEMA_PATH, schema: sourceRegistrySchema },
  evidenceLedger: { path: EVIDENCE_LEDGER_SCHEMA_PATH, schema: evidenceLedgerSchema },
} as const;

export async function writeFoundationalArtifactSchemas(outputDir: string, secrets: string[]): Promise<void> {
  await Promise.all(Object.values(foundationalArtifactSchemas).map((entry) => writeJson(
    path.join(outputDir, ...entry.path.split('/')),
    entry.schema,
    secrets,
  )));
}
