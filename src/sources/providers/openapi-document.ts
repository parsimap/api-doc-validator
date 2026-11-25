import { Validator } from '@seriousme/openapi-schema-validator';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type ExtractionDiagnostic,
  type ExtractionResult,
  type OperationCandidate,
  type SourceDescriptor,
} from '../../evidence/model.js';
import { stableId } from '../../evidence/identity.js';
import {
  contractFacts,
  type ContractFact,
} from '../../evidence/manual-overrides.js';
import { assertValidExtractionBoundary } from '../../evidence/validate.js';
import {
  declaresRoute,
  ROUTE_DECLARATION,
  ROUTE_DECLARATION_METADATA,
} from '../../evidence/route-declaration.js';
import { mapOpenApiDocument, type MappedOperation } from '../../openapi/map.js';
import { DISCOVERED_FROM_RELATION } from '../../openapi/model.js';
import { pointerTranslator } from '../../openapi/swagger2.js';
import { applyConfiguredSource } from '../configured.js';
import type {
  EvidenceProvider,
  OpenApiDocumentConversion,
  OpenApiDocumentInput,
  SourceInput,
} from '../contracts.js';

const PROVIDER = { name: 'openapi-document', version: '1.0.0' } as const;
const MAX_SCHEMA_DIAGNOSTICS = 10;

export { DISCOVERED_FROM_RELATION } from '../../openapi/model.js';

// Contract lists whose entries carry their own evidence pointer.
const INDEXED_SECTIONS = new Set([
  'parameters',
  'documentedResponseFields',
  'documentedResponses',
]);

function factPointer(operation: MappedOperation, fact: ContractFact): string {
  const { contract } = operation;
  const [section, index] = fact.pointer.split('/');
  if (INDEXED_SECTIONS.has(section)) {
    const entries = contract[section as 'parameters'] as
      Array<{ evidence?: { source?: unknown } }> | undefined;
    return String(
      entries?.[Number(index)]?.evidence?.source ?? operation.pointer,
    );
  }
  if (section === 'requestBody')
    return String(
      contract.requestBody?.evidence?.source ??
        `${operation.pointer}/requestBody`,
    );
  if (section === 'operationMetadata')
    return `${operation.pointer}/${fact.pointer.slice('operationMetadata/'.length)}`;
  if (fact.pointer === 'security') return operation.pointers.security;
  if (fact.pointer === 'servers') return operation.pointers.servers;
  return operation.pointer;
}

/**
 * What a Swagger 2.0 conversion changes about extraction: pointers translate back to the original, the original
 * is what gets schema-validated, and the conversion's own diagnostics and notice are reported.
 */
function conversionView(document: OpenApiDocumentInput, sourceId: string) {
  const { conversion, documents } = document;
  if (!conversion)
    return {
      label: `an OpenAPI ${document.version}`,
      validated: documents.refs.get(`${documents.rootLocation}#`),
      diagnostics: [] as ExtractionDiagnostic[],
      notices: [] as ExtractionDiagnostic[],
    };
  return {
    label: 'a Swagger 2.0',
    translatePointer: pointerTranslator(conversion.pointers),
    validated: conversion.original,
    diagnostics: conversion.diagnostics.map((diagnostic) => ({
      ...diagnostic,
      sourceId,
    })),
    notices: [conversionDiagnostic(conversion, sourceId)],
  };
}

/** The info diagnostic recorded whenever a Swagger 2.0 document was converted before mapping. */
function conversionDiagnostic(
  conversion: OpenApiDocumentConversion,
  sourceId: string,
): ExtractionDiagnostic {
  const unsupported = conversion.diagnostics.length;
  return {
    code: 'OPENAPI_CONVERTED_FROM_SWAGGER2',
    severity: 'info',
    message: [
      'The Swagger 2.0 document was converted to OpenAPI 3.0 for import; evidence points into the original document.',
      ...conversion.notes,
      ...(unsupported
        ? [
            `${unsupported} construct(s) could not be converted (OPENAPI_SWAGGER2_UNSUPPORTED).`,
          ]
        : []),
    ].join(' '),
    sourceId,
    details: {
      from: conversion.from,
      to: '3.0',
      unsupportedCount: unsupported,
    },
  };
}

function evidenceItem(
  source: SourceDescriptor,
  fact: ContractFact,
  pointer: string,
  refs?: string[],
): EvidenceItem {
  return {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id: stableId('evidence', {
      sourceId: source.id,
      subjectId: fact.subject.id,
      modality: 'declared',
      value: fact.value,
    }),
    subject: fact.subject,
    modality: 'declared',
    state: 'supports',
    value: structuredClone(fact.value),
    source: {
      sourceId: source.id,
      locator: source.locator,
      pointer: `#${pointer}`,
    },
    provenance: { provider: PROVIDER.name, capturedAt: source.capturedAt },
    ...(refs?.length || declaresRoute(fact)
      ? {
          metadata: {
            ...(refs?.length ? { 'openapi:refs': refs } : {}),
            ...(declaresRoute(fact)
              ? { [ROUTE_DECLARATION_METADATA]: ROUTE_DECLARATION }
              : {}),
          },
        }
      : {}),
  };
}

let validator: Validator | undefined;

/** Structural validation of the root document by an independent OpenAPI schema validator. */
async function schemaDiagnostics(
  document: unknown,
  sourceId: string,
): Promise<ExtractionDiagnostic[]> {
  // Compiling the OpenAPI meta-schemas is the expensive part, so one validator serves the process.
  validator ??= new Validator();
  const result = await validator.validate(
    structuredClone(document) as Record<string, unknown>,
  );
  if (result.valid) return [];
  const errors =
    typeof result.errors === 'string'
      ? [{ instancePath: '', message: result.errors }]
      : (result.errors ?? []);
  const diagnostics: ExtractionDiagnostic[] = errors
    .slice(0, MAX_SCHEMA_DIAGNOSTICS)
    .map((error) => ({
      code: 'OPENAPI_SCHEMA_VIOLATION',
      severity: 'warning',
      message: `The specification does not conform to the OpenAPI schema at ${error.instancePath || '/'}: ${error.message ?? 'invalid'}.`,
      sourceId,
      suggestion:
        'Fix the specification; extraction continues, but facts near this location may be incomplete.',
      details: { pointer: error.instancePath || '/' },
    }));
  if (errors.length > MAX_SCHEMA_DIAGNOSTICS) {
    diagnostics.push({
      code: 'OPENAPI_SCHEMA_VIOLATION',
      severity: 'warning',
      message: `${errors.length - MAX_SCHEMA_DIAGNOSTICS} further schema violations were not listed.`,
      sourceId,
    });
  }
  return diagnostics;
}

export const openApiDocumentProvider: EvidenceProvider = {
  name: PROVIDER.name,
  version: PROVIDER.version,
  canHandle(input: SourceInput) {
    if (!input.openapiDocument) return false;
    return input.kind === 'openapi/document'
      ? {
          score: 1,
          reason: 'input is explicitly identified as an OpenAPI document',
        }
      : { score: 0.5, reason: 'input includes a parsed OpenAPI document' };
  },
  async extract(input, context): Promise<ExtractionResult> {
    const document = input.openapiDocument;
    if (!document)
      throw new Error('OpenAPI provider requires a parsed specification');
    const configuredSourceId = input.configuredSource?.id;
    const described = applyConfiguredSource(
      {
        schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
        id: stableId('source', {
          kind: 'openapi/document',
          locator: document.locator,
          revision: document.revision,
          ...(configuredSourceId ? { configuredSourceId } : {}),
        }),
        kind: 'openapi/document',
        locator: document.locator,
        revision: { kind: 'sha256', value: document.revision },
        capturedAt: context.capturedAt,
        provider: PROVIDER,
      },
      input.configuredSource,
    );
    const source: SourceDescriptor = document.discoveredFrom
      ? {
          ...described,
          lineage: [
            ...(described.lineage ?? []),
            {
              relation: DISCOVERED_FROM_RELATION,
              sourceId: document.discoveredFrom,
            },
          ],
        }
      : described;

    const view = conversionView(document, source.id);
    const mapping = mapOpenApiDocument(document.documents, {
      locator: document.locator,
      sourceId: source.id,
      version: document.version,
      pathPrefix: document.pathPrefix,
      translatePointer: view.translatePointer,
    });
    const diagnostics: ExtractionDiagnostic[] = [
      // A converted document is validated as the user wrote it, so violations point into the original.
      ...(await schemaDiagnostics(view.validated, source.id)),
      ...view.diagnostics,
      ...mapping.diagnostics.map((diagnostic) => ({
        ...diagnostic,
        sourceId: source.id,
      })),
    ];
    const evidence: EvidenceItem[] = [];
    const candidates: OperationCandidate[] = [];
    for (const operation of mapping.operations) {
      if (candidates.some((candidate) => candidate.id === operation.id)) {
        diagnostics.push({
          code: 'OPENAPI_DUPLICATE_OPERATION',
          severity: 'warning',
          message: `Operation ${operation.pointer} normalizes to an operation identity already declared in this specification and was skipped.`,
          sourceId: source.id,
          operationId: operation.id,
          suggestion:
            'Check for paths that differ only by template parameter names.',
        });
        continue;
      }
      const parameterRefs = new Map(
        [...operation.parameterRefs].map(([index, refs]) => [
          `parameters/${index}/`,
          refs,
        ]),
      );
      const items = [...contractFacts(operation.contract).values()].map(
        (fact) => {
          const refs = [...parameterRefs].find(([prefix]) =>
            fact.pointer.startsWith(prefix),
          )?.[1];
          return evidenceItem(source, fact, factPointer(operation, fact), refs);
        },
      );
      evidence.push(...items);
      candidates.push({
        id: operation.id,
        contract: operation.contract,
        sourceEvidenceIds: items.map((item) => item.id).sort(),
        confidence: 'high',
      });
    }
    diagnostics.unshift({
      code: 'OPENAPI_DOCUMENT_LOADED',
      severity: 'info',
      message: `Loaded ${candidates.length} operation(s) from ${view.label} document as declared evidence.`,
      sourceId: source.id,
      details: {
        operationCount: candidates.length,
        evidenceItemCount: evidence.length,
        documents: document.documents.documents,
        pathPrefix: mapping.pathPrefix,
      },
    });
    diagnostics.splice(1, 0, ...view.notices);
    const completeOperations = mapping.operations.filter(
      (operation) => operation.complete,
    ).length;
    const referenceLimited = document.documents.diagnostics.some(
      (diagnostic) => diagnostic.code === 'OPENAPI_REFERENCE_LIMIT_REACHED',
    );
    const result: ExtractionResult = {
      source,
      operationCandidates: candidates,
      evidence,
      diagnostics,
      completeness: !candidates.length
        ? 'unavailable'
        : !referenceLimited &&
            !view.diagnostics.length &&
            completeOperations === mapping.operations.length
          ? 'complete'
          : 'partial',
    };
    assertValidExtractionBoundary(result.source, result.evidence);
    return result;
  },
};
