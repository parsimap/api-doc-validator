import * as cheerio from 'cheerio';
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
import type { DocumentationPage, JsonValue, ParameterContract, ResponseField } from '../../types.js';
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

interface ExtractionSourceSummary {
  formatEvidence?: { responseStructureSection?: boolean };
  tables?: Array<{ heading?: string; normalizedHeaders?: string[] }>;
  codeBlocks?: Array<{ index?: number; heading?: string; text?: string }>;
  staticContentLikelyIncomplete?: boolean;
}

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function explicitOperationPages(input: DocumentationPage): DocumentationPage[] {
  const $ = cheerio.load(input.html);
  const pages = $('[data-method][data-path]').toArray().flatMap((element) => {
    const method = String($(element).attr('data-method') ?? '').toUpperCase();
    const endpointPath = String($(element).attr('data-path') ?? '');
    if (!HTTP_METHODS.has(method) || !endpointPath.startsWith('/') || /[<>]/.test(endpointPath)) return [];
    return [{
      ...input,
      html: `<main><p><code>${escapeHtml(method)} ${escapeHtml(endpointPath)}</code> </p> ${$(element).html() ?? ''}</main>`,
    }];
  });
  return pages.length > 1 ? pages : [];
}

function structuredDiagnostics(
  contract: ReturnType<typeof extractDocumentationPage>,
  sourceId: string,
): ExtractionDiagnostic[] {
  const diagnostics: ExtractionDiagnostic[] = [];
  const source = (contract.source ?? {}) as ExtractionSourceSummary;
  const parsedRequestBlocks = new Set((contract.sampleRequests ?? [])
    .map((request) => String(request.evidence?.source ?? ''))
    .filter((reference) => reference.startsWith('code:')));
  const unparsedRequestBlocks = (source.codeBlocks ?? []).filter((block) => {
    const reference = `code:${block.index}`;
    const looksLikeRequest = /request|example/i.test(block.heading ?? '') || /\bcurl\b|\b(?:GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/i.test(block.text ?? '');
    return looksLikeRequest && !parsedRequestBlocks.has(reference);
  });
  if (unparsedRequestBlocks.length) {
    diagnostics.push({
      code: 'REQUEST_EXAMPLE_UNPARSED',
      severity: 'warning',
      message: `${unparsedRequestBlocks.length} request-like code block(s) could not be parsed as executable examples.`,
      sourceId,
      suggestion: 'Provide a complete cURL command, METHOD URL example, or an adapter for the documented request format.',
      details: { count: unparsedRequestBlocks.length, codeBlockIndexes: unparsedRequestBlocks.map((block) => block.index ?? -1) },
    });
  }

  const unsupportedParameterTables = (source.tables ?? []).map((table, index) => ({ table, index }))
    .filter(({ table }) => /parameter|request|query|header/i.test(table.heading ?? '') && !(table.normalizedHeaders ?? []).includes('name'));
  if (unsupportedParameterTables.length) {
    diagnostics.push({
      code: 'UNSUPPORTED_PARAMETER_TABLE_HEADERS',
      severity: 'warning',
      message: `${unsupportedParameterTables.length} parameter-like table(s) did not expose a recognized name column.`,
      sourceId,
      suggestion: 'Use a recognized parameter-name header or register a documentation adapter for this table layout.',
      details: { count: unsupportedParameterTables.length, tableIndexes: unsupportedParameterTables.map(({ index }) => index) },
    });
  }

  if (source.formatEvidence?.responseStructureSection && !(contract.documentedResponseFields ?? []).length && !contract.documentedResponse) {
    diagnostics.push({
      code: 'RESPONSE_HIERARCHY_UNAVAILABLE',
      severity: 'warning',
      message: 'A response-structure section was found, but no response field hierarchy could be reconstructed.',
      sourceId,
      operationId: contract.endpoint ? operationId(contract.endpoint.method, contract.endpoint.path) : undefined,
      suggestion: 'Use explicit field paths, nested list structure, or an adapter for this response layout.',
    });
  }

  const alternatives = ((contract.endpoint as { alternatives?: Array<{ method?: string; raw?: string }> } | undefined)?.alternatives ?? []);
  const requestIdentities = (contract.sampleRequests ?? []).map((request) => {
    try {
      return `${request.method ?? 'GET'} ${new URL(request.url).pathname}`;
    } catch {
      return `${request.method ?? 'GET'} ${request.url.split('?')[0]}`;
    }
  });
  const distinctAlternatives = new Set([
    ...alternatives.map((candidate) => `${candidate.method ?? '?'} ${candidate.raw ?? '?'}`),
    ...requestIdentities,
  ]);
  if (distinctAlternatives.size > 1) {
    diagnostics.push({
      code: 'MULTIPLE_ENDPOINT_CANDIDATES',
      severity: 'warning',
      message: `Multiple endpoint identities were detected; one candidate was selected deterministically.`,
      sourceId,
      operationId: contract.endpoint ? operationId(contract.endpoint.method, contract.endpoint.path) : undefined,
      suggestion: 'Split the page into explicit endpoint blocks or provide an adapter that can return multiple operation candidates.',
      details: { candidateCount: distinctAlternatives.size },
    });
  }
  return diagnostics;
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
    const wholeContract = extractDocumentationPage(input);
    const operationPages = explicitOperationPages(input);
    const contracts = operationPages.length ? operationPages.map((page) => extractDocumentationPage(page)) : [wholeContract];
    const diagnostics: ExtractionDiagnostic[] = [];
    const evidence: EvidenceItem[] = [];
    const candidates: ExtractionResult['operationCandidates'] = [];

    if (operationPages.length) {
      diagnostics.push({
        code: 'MULTIPLE_ENDPOINT_BLOCKS',
        severity: 'info',
        message: `${operationPages.length} explicit endpoint blocks were extracted independently.`,
        sourceId: source.id,
        details: { operationCount: operationPages.length },
      });
    }

    for (const contract of contracts) {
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
          operationId: operationId(contract.endpoint.method, contract.endpoint.path),
        });
      } else {
        const operation = operationId(contract.endpoint.method, contract.endpoint.path);
        if (candidates.some((candidate) => candidate.id === operation)) {
          diagnostics.push({
            code: 'DUPLICATE_OPERATION_BLOCK',
            severity: 'warning',
            message: 'A later endpoint block resolved to an operation identity already emitted by this source.',
            sourceId: source.id,
            operationId: operation,
            suggestion: 'Give each endpoint block a unique method and path.',
          });
          continue;
        }
        const evidenceStart = evidence.length;
        evidence.push(
          evidenceItem(source, semanticHtmlAdapter, subject('method', 'operation', operation, 'method'), contract.endpoint.method, String(contract.endpoint.evidence?.source ?? 'endpoint')),
          evidenceItem(source, semanticHtmlAdapter, subject('path', 'operation', operation, 'path'), contract.endpoint.path, String(contract.endpoint.evidence?.source ?? 'endpoint')),
        );
        if (contract.service) evidence.push(evidenceItem(source, semanticHtmlAdapter, subject('service', 'operation', operation, 'service'), contract.service, 'title'));
        for (const [index, parameter] of (contract.parameters ?? []).entries()) evidence.push(...parameterEvidence(source, semanticHtmlAdapter, operation, parameter, index));
        for (const [index, field] of (contract.documentedResponseFields ?? []).entries()) evidence.push(...responseFieldEvidence(source, semanticHtmlAdapter, operation, field, index));
        candidates.push({ id: operation, contract, sourceEvidenceIds: evidence.slice(evidenceStart).map((item) => item.id), confidence: 'high' });
      }
      diagnostics.push(...structuredDiagnostics(contract, source.id));
    }

    if (wholeContract.source?.staticContentLikelyIncomplete) {
      diagnostics.push({
        code: 'STATIC_HTML_LIKELY_INCOMPLETE',
        severity: 'warning',
        message: 'The static HTML contains very little readable content.',
        sourceId: source.id,
        suggestion: 'Check whether the documentation is rendered client-side or whether another source is available.',
      });
    }

    const completenessStates = contracts.map(completeness);
    const resultCompleteness: ExtractionResult['completeness'] = completenessStates.every((state) => state === 'complete')
      ? 'complete'
      : completenessStates.every((state) => state === 'unavailable') ? 'unavailable' : 'partial';

    const result: ExtractionResult = {
      source,
      operationCandidates: candidates,
      evidence,
      diagnostics,
      completeness: resultCompleteness,
    };
    assertValidExtractionBoundary(result.source, result.evidence);
    return result;
  },
};
