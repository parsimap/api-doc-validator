import { extractDocumentationPage } from '../../extract.js';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type EvidenceSubject,
  type ExtractionDiagnostic,
  type ExtractionResult,
  type SourceDescriptor,
} from '../../evidence/model.js';
import { operationId, sha256, stableId } from '../../evidence/identity.js';
import { assertValidExtractionBoundary } from '../../evidence/validate.js';
import type { JsonValue, ParameterContract, ResponseField } from '../../types.js';
import type { AdapterContext, DocumentationAdapter } from '../contracts.js';

function evidenceItem(
  source: SourceDescriptor,
  adapter: DocumentationAdapter,
  subject: EvidenceSubject,
  value: JsonValue,
  pointer?: string,
): EvidenceItem {
  const id = stableId('evidence', {
    sourceId: source.id,
    subjectId: subject.id,
    modality: 'declared',
    value,
  });
  return {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id,
    subject,
    modality: 'declared',
    state: 'supports',
    value,
    source: { sourceId: source.id, locator: source.locator, pointer },
    provenance: { provider: source.provider.name, adapter: adapter.name, capturedAt: source.capturedAt },
  };
}

function subject(id: string, kind: string, operation: string, property: string, path?: Array<string | number>): EvidenceSubject {
  return { id: `${operation}#${id}`, kind, operationId: operation, property, path };
}

function parameterEvidence(source: SourceDescriptor, adapter: DocumentationAdapter, operation: string, parameter: ParameterContract, index: number): EvidenceItem[] {
  const location = parameter.location ?? 'unknown';
  const base = `parameter:${location}:${parameter.name}`;
  const pointer = parameter.evidence?.source ? String(parameter.evidence.source) : `parameters/${index}`;
  const values: Array<[string, JsonValue | undefined]> = [
    ['name', parameter.name],
    ['location', location],
    ['type', parameter.type],
    ['required', parameter.required],
    ['example', parameter.example],
    ['default', parameter.default],
    ['minimum', parameter.min],
    ['maximum', parameter.max],
    ['enum', parameter.allowedValues],
  ];
  return values.flatMap(([property, value]) => value === undefined ? [] : [
    evidenceItem(source, adapter, subject(`${base}:${property}`, 'operation-parameter', operation, property, [location, parameter.name]), value, pointer),
  ]);
}

function responseFieldEvidence(source: SourceDescriptor, adapter: DocumentationAdapter, operation: string, field: ResponseField, index: number): EvidenceItem[] {
  const fieldPath = field.path ?? field.name;
  const base = `response-field:${fieldPath}`;
  const pointer = field.evidence?.source ? String(field.evidence.source) : `documentedResponseFields/${index}`;
  const values: Array<[string, JsonValue | undefined]> = [
    ['path', field.path ?? undefined],
    ['pathConfidence', field.pathConfidence],
    ['type', field.type],
    ['required', field.required],
  ];
  return values.flatMap(([property, value]) => value === undefined ? [] : [
    evidenceItem(source, adapter, subject(`${base}:${property}`, 'operation-response-field', operation, property, [fieldPath]), value, pointer),
  ]);
}

function completeness(contract: ReturnType<typeof extractDocumentationPage>): ExtractionResult['completeness'] {
  if (!contract.isEndpointPage) return 'unavailable';
  const states = Object.values(contract.sourceCompleteness ?? {})
    .flatMap((entry) => entry && typeof entry === 'object' && 'status' in entry ? [String(entry.status)] : []);
  return states.length > 0 && states.every((state) => state === 'complete') ? 'complete' : 'partial';
}

export const semanticHtmlAdapter: DocumentationAdapter = {
  name: 'html-semantic',
  version: '1.0.0',
  canHandle(input) {
    const contentType = input.contentType?.toLowerCase() ?? '';
    const htmlLike = contentType.includes('html') || /<(?:html|body|main|h1|title)\b/i.test(input.html);
    return htmlLike ? { score: 0.5, reason: 'input contains static HTML markup' } : false;
  },
  async extract(input, context) {
    const revision = sha256(input.html);
    const source: SourceDescriptor = {
      schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
      id: stableId('source', { kind: 'documentation/html', locator: input.url, revision }),
      kind: 'documentation/html',
      locator: input.url,
      revision: { kind: 'sha256', value: revision },
      capturedAt: context.capturedAt,
      provider: context.provider,
    };
    const contract = extractDocumentationPage(input);
    const diagnostics: ExtractionDiagnostic[] = [];
    const evidence: EvidenceItem[] = [];
    const candidates: ExtractionResult['operationCandidates'] = [];

    if (!contract.endpoint) {
      diagnostics.push({
        code: 'NO_ENDPOINT_IDENTITY',
        severity: 'warning',
        message: 'No endpoint method and path could be identified in the static HTML.',
        sourceId: source.id,
        suggestion: 'Provide explicit endpoint evidence or use a documentation adapter for this format.',
      });
    } else if (!contract.isEndpointPage) {
      diagnostics.push({
        code: 'INSUFFICIENT_ENDPOINT_EVIDENCE',
        severity: 'warning',
        message: 'An endpoint identity was found, but no supporting request, parameter, or response evidence was extracted.',
        sourceId: source.id,
      });
    } else {
      const operation = operationId(contract.endpoint.method, contract.endpoint.path);
      evidence.push(
        evidenceItem(source, semanticHtmlAdapter, subject('method', 'operation', operation, 'method'), contract.endpoint.method, String(contract.endpoint.evidence?.source ?? 'endpoint')),
        evidenceItem(source, semanticHtmlAdapter, subject('path', 'operation', operation, 'path'), contract.endpoint.path, String(contract.endpoint.evidence?.source ?? 'endpoint')),
      );
      if (contract.service) evidence.push(evidenceItem(source, semanticHtmlAdapter, subject('service', 'operation', operation, 'service'), contract.service, 'title'));
      for (const [index, parameter] of (contract.parameters ?? []).entries()) evidence.push(...parameterEvidence(source, semanticHtmlAdapter, operation, parameter, index));
      for (const [index, field] of (contract.documentedResponseFields ?? []).entries()) evidence.push(...responseFieldEvidence(source, semanticHtmlAdapter, operation, field, index));
      candidates.push({ id: operation, contract, sourceEvidenceIds: evidence.map((item) => item.id), confidence: 'high' });
    }

    if (contract.source?.staticContentLikelyIncomplete) {
      diagnostics.push({
        code: 'STATIC_HTML_LIKELY_INCOMPLETE',
        severity: 'warning',
        message: 'The static HTML contains very little readable content.',
        sourceId: source.id,
        suggestion: 'Check whether the documentation is rendered client-side or whether another source is available.',
      });
    }

    const result: ExtractionResult = {
      source,
      operationCandidates: candidates,
      evidence,
      diagnostics,
      completeness: completeness(contract),
    };
    assertValidExtractionBoundary(result.source, result.evidence);
    return result;
  },
};
