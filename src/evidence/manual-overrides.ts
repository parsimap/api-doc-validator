import { canonicalJson, operationId, sha256, stableId } from './identity.js';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type EvidenceSubject,
  type ExtractionResult,
  type OperationCandidate,
  type SourceDescriptor,
} from './model.js';
import type {
  ConfigValue,
  DocumentationContract,
  JsonValue,
} from '../types.js';
import { normalizeDocumentedContractValues } from '../value-normalization.js';

type MergeRecord = Record<string, ConfigValue>;
const SUPPORTED_METHODS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
  'TRACE',
  'CONNECT',
]);

export interface ContractFact {
  subject: EvidenceSubject;
  value: JsonValue;
  pointer: string;
}

export interface AppliedManualOverride {
  candidate: OperationCandidate;
  result?: ExtractionResult;
  matchedKey?: string;
}

function deepMerge(left: MergeRecord, right: MergeRecord): MergeRecord {
  if (!right || typeof right !== 'object' || Array.isArray(right))
    return right ?? left;
  const output = { ...left };
  for (const [key, value] of Object.entries(right)) {
    output[key] =
      value && typeof value === 'object' && !Array.isArray(value)
        ? deepMerge(
            (left[key] &&
            typeof left[key] === 'object' &&
            !Array.isArray(left[key])
              ? left[key]
              : {}) as MergeRecord,
            value as MergeRecord,
          )
        : value;
  }
  return output;
}

function matchOverride(
  contract: DocumentationContract,
  overrides: Record<string, unknown>,
): { key: string; value: MergeRecord } | undefined {
  const endpointKey =
    `${contract.endpoint?.method ?? ''} ${contract.endpoint?.path ?? ''}`.trim();
  const keys = [
    contract.documentationUrl,
    endpointKey,
    contract.endpoint?.path,
  ].filter((key): key is string => Boolean(key));
  for (const key of keys) {
    const value = overrides[key];
    if (value && typeof value === 'object' && !Array.isArray(value))
      return { key, value: value as MergeRecord };
  }
  return undefined;
}

function fact(
  subject: EvidenceSubject,
  value: JsonValue | undefined,
  pointer: string,
): ContractFact[] {
  return value === undefined ? [] : [{ subject, value, pointer }];
}

/** Normalized, subject-addressed facts of a contract, shared by every contract-shaped provider. */
export function contractFacts(
  contract: DocumentationContract,
): Map<string, ContractFact> {
  if (!contract.endpoint) return new Map();
  const operation = operationId(
    contract.endpoint.method,
    contract.endpoint.path,
  );
  const values: ContractFact[] = [
    ...fact(
      {
        id: `${operation}#method`,
        kind: 'operation',
        operationId: operation,
        property: 'method',
      },
      contract.endpoint.method,
      'endpoint/method',
    ),
    ...fact(
      {
        id: `${operation}#path`,
        kind: 'operation',
        operationId: operation,
        property: 'path',
      },
      contract.endpoint.path,
      'endpoint/path',
    ),
    ...fact(
      {
        id: `${operation}#service`,
        kind: 'operation',
        operationId: operation,
        property: 'service',
      },
      contract.service,
      'service',
    ),
  ];
  for (const [index, parameter] of (contract.parameters ?? []).entries()) {
    const location = parameter.location ?? 'unknown';
    const base = `${operation}#parameter:${location}:${parameter.name}`;
    const subject = (property: string): EvidenceSubject => ({
      id: `${base}:${property}`,
      kind: 'operation-parameter',
      operationId: operation,
      property,
      path: [location, parameter.name],
    });
    values.push(
      ...fact(subject('name'), parameter.name, `parameters/${index}/name`),
      ...fact(subject('location'), location, `parameters/${index}/location`),
      ...fact(subject('type'), parameter.type, `parameters/${index}/type`),
      ...fact(
        subject('required'),
        parameter.required,
        `parameters/${index}/required`,
      ),
      ...fact(
        subject('example'),
        parameter.example,
        `parameters/${index}/example`,
      ),
      ...fact(
        subject('default'),
        parameter.default,
        `parameters/${index}/default`,
      ),
      ...fact(subject('minimum'), parameter.min, `parameters/${index}/min`),
      ...fact(subject('maximum'), parameter.max, `parameters/${index}/max`),
      ...fact(
        subject('enum'),
        parameter.allowedValues,
        `parameters/${index}/allowedValues`,
      ),
      ...fact(
        subject('description'),
        parameter.description,
        `parameters/${index}/description`,
      ),
      ...fact(
        subject('format'),
        parameter.format,
        `parameters/${index}/format`,
      ),
      ...fact(
        subject('nullable'),
        parameter.nullable,
        `parameters/${index}/nullable`,
      ),
    );
  }
  const metadata = contract.operationMetadata ?? {};
  for (const property of [
    'operationId',
    'summary',
    'description',
    'tags',
    'deprecated',
  ] as const) {
    values.push(
      ...fact(
        {
          id: `${operation}#${property}`,
          kind: 'operation-metadata',
          operationId: operation,
          property,
        },
        metadata[property],
        `operationMetadata/${property}`,
      ),
    );
  }
  if (contract.requestBody) {
    const body = contract.requestBody;
    const subject = (property: string, path?: string[]): EvidenceSubject => ({
      id: `${operation}#request-body:${path?.length ? `${path.join(':')}:` : ''}${property}`,
      kind: 'operation-request-body',
      operationId: operation,
      property,
      path,
    });
    values.push(
      ...fact(subject('required'), body.required, 'requestBody/required'),
      ...fact(
        subject('media-types'),
        body.content.map((entry) => entry.mediaType).sort(),
        'requestBody/content',
      ),
    );
    body.content.forEach((entry, index) =>
      values.push(
        ...fact(
          subject('schema', [entry.mediaType]),
          entry.schema,
          `requestBody/content/${index}/schema`,
        ),
      ),
    );
  }
  for (const [index, response] of (
    contract.documentedResponses ?? []
  ).entries()) {
    const subject = (property: string, path: string[]): EvidenceSubject => ({
      id: `${operation}#response:${path.join(':')}:${property}`,
      kind: 'operation-response',
      operationId: operation,
      property,
      path,
    });
    values.push(
      ...fact(
        subject('media-types', [response.status]),
        response.content.map((entry) => entry.mediaType).sort(),
        `documentedResponses/${index}/content`,
      ),
    );
    response.content.forEach((entry, contentIndex) =>
      values.push(
        ...fact(
          subject('schema', [response.status, entry.mediaType]),
          entry.schema,
          `documentedResponses/${index}/content/${contentIndex}/schema`,
        ),
      ),
    );
  }
  values.push(
    ...fact(
      {
        id: `${operation}#security`,
        kind: 'operation-security',
        operationId: operation,
        property: 'security',
      },
      contract.security as unknown as JsonValue | undefined,
      'security',
    ),
    ...fact(
      {
        id: `${operation}#servers`,
        kind: 'operation-servers',
        operationId: operation,
        property: 'servers',
      },
      contract.servers,
      'servers',
    ),
  );
  for (const [index, field] of (
    contract.documentedResponseFields ?? []
  ).entries()) {
    const fieldPath = field.path ?? field.name;
    const base = `${operation}#response-field:${fieldPath}`;
    const subject = (property: string): EvidenceSubject => ({
      id: `${base}:${property}`,
      kind: 'operation-response-field',
      operationId: operation,
      property,
      path: [fieldPath],
    });
    values.push(
      ...fact(
        subject('path'),
        field.path,
        `documentedResponseFields/${index}/path`,
      ),
      ...fact(
        subject('pathConfidence'),
        field.pathConfidence,
        `documentedResponseFields/${index}/pathConfidence`,
      ),
      ...fact(
        subject('type'),
        field.type,
        `documentedResponseFields/${index}/type`,
      ),
      ...fact(
        subject('nullable'),
        field.nullable,
        `documentedResponseFields/${index}/nullable`,
      ),
      ...fact(
        subject('required'),
        field.required,
        `documentedResponseFields/${index}/required`,
      ),
    );
  }
  return new Map(values.map((value) => [value.subject.id, value]));
}

function evidenceItem(
  source: SourceDescriptor,
  entry: ContractFact,
  matchedKey: string,
): EvidenceItem {
  return {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id: stableId('evidence', {
      sourceId: source.id,
      subjectId: entry.subject.id,
      modality: 'declared',
      value: entry.value,
    }),
    subject: entry.subject,
    modality: 'declared',
    state: 'supports',
    value: structuredClone(entry.value),
    source: {
      sourceId: source.id,
      locator: source.locator,
      pointer: entry.pointer,
    },
    provenance: {
      provider: source.provider.name,
      capturedAt: source.capturedAt,
    },
    metadata: { 'override:matchedKey': matchedKey },
  };
}

function buildApplication(
  candidate: OperationCandidate,
  matched: { key: string; value: MergeRecord },
  capturedAt: string,
  original: DocumentationContract,
  diagnosticCode:
    'MANUAL_OVERRIDE_APPLIED' | 'MANUAL_OVERRIDE_RESCUED_OPERATION',
): AppliedManualOverride {
  const overridden = normalizeDocumentedContractValues(
    deepMerge(original as MergeRecord, matched.value) as DocumentationContract,
  );
  if (!overridden.endpoint)
    return {
      candidate: { ...candidate, contract: overridden },
      matchedKey: matched.key,
    };
  const originalFacts = contractFacts(
    normalizeDocumentedContractValues(original),
  );
  const changedFacts = [...contractFacts(overridden).values()].filter(
    (entry) =>
      canonicalJson(originalFacts.get(entry.subject.id)?.value) !==
      canonicalJson(entry.value),
  );
  const revision = sha256(canonicalJson(matched.value));
  const source: SourceDescriptor = {
    schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
    id: stableId('source', {
      kind: 'manual/override',
      matchedKey: matched.key,
      revision,
    }),
    kind: 'manual/override',
    locator: `config:manualOverrides/${encodeURIComponent(matched.key)}`,
    revision: { kind: 'sha256', value: revision },
    capturedAt,
    provider: { name: 'configured-override', version: '1.0.0' },
  };
  const evidence = changedFacts.map((entry) =>
    evidenceItem(source, entry, matched.key),
  );
  const id = operationId(overridden.endpoint.method, overridden.endpoint.path);
  const updatedCandidate: OperationCandidate = {
    ...candidate,
    id,
    contract: overridden,
    sourceEvidenceIds: [
      ...new Set([
        ...candidate.sourceEvidenceIds,
        ...evidence.map((item) => item.id),
      ]),
    ].sort(),
  };
  return {
    matchedKey: matched.key,
    candidate: updatedCandidate,
    result: {
      source,
      operationCandidates:
        diagnosticCode === 'MANUAL_OVERRIDE_RESCUED_OPERATION'
          ? [updatedCandidate]
          : [],
      evidence,
      diagnostics: [
        {
          code: diagnosticCode,
          severity: 'info',
          message:
            diagnosticCode === 'MANUAL_OVERRIDE_RESCUED_OPERATION'
              ? `Configured URL override ${matched.key} supplied endpoint identity and rescued the operation.`
              : `Configured override ${matched.key} changed ${evidence.length} normalized contract facts.`,
          sourceId: source.id,
          operationId: id,
        },
      ],
      completeness: evidence.length ? 'partial' : 'unavailable',
    },
  };
}

export function applyManualOverrideEvidence(
  candidate: OperationCandidate,
  overrides: Record<string, unknown>,
  capturedAt: string,
): AppliedManualOverride {
  const matched = matchOverride(candidate.contract, overrides);
  if (!matched) return { candidate };
  return buildApplication(
    candidate,
    matched,
    capturedAt,
    candidate.contract,
    'MANUAL_OVERRIDE_APPLIED',
  );
}

export function rescueOperationWithManualOverride(
  extraction: ExtractionResult,
  overrides: Record<string, unknown>,
  capturedAt: string,
): AppliedManualOverride | undefined {
  if (extraction.operationCandidates.length) return undefined;
  const value = overrides[extraction.source.locator];
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return undefined;
  const manual = value as MergeRecord;
  const endpoint = manual.endpoint;
  if (!endpoint || typeof endpoint !== 'object' || Array.isArray(endpoint))
    return undefined;
  const method = String((endpoint as MergeRecord).method ?? '').trim();
  const endpointPath = String((endpoint as MergeRecord).path ?? '').trim();
  if (
    !SUPPORTED_METHODS.has(method.toUpperCase()) ||
    !endpointPath.startsWith('/')
  )
    return undefined;
  const base: DocumentationContract = {
    documentationUrl: extraction.source.locator,
    isEndpointPage: true,
    endpoint: null,
    parameters: [],
    sampleRequests: [],
    sampleResponses: [],
    documentedResponseFields: [],
    semanticAssertions: [],
  };
  const candidate: OperationCandidate = {
    id: operationId(method, endpointPath),
    contract: base,
    sourceEvidenceIds: [],
    confidence: 'high',
  };
  return buildApplication(
    candidate,
    { key: extraction.source.locator, value: manual },
    capturedAt,
    base,
    'MANUAL_OVERRIDE_RESCUED_OPERATION',
  );
}
