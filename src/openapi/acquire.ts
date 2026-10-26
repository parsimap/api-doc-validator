import fs from 'node:fs/promises';
import type { OpenApiSourceSettings } from '../configuration/model.js';
import { sha256, stableId } from '../evidence/identity.js';
import { SOURCE_DESCRIPTOR_SCHEMA_VERSION, type ExtractionDiagnostic, type ExtractionResult } from '../evidence/model.js';
import { applyConfiguredSource, type ConfiguredSourceReference } from '../sources/configured.js';
import type { EvidenceProviderRegistry } from '../sources/default-registry.js';
import { DISCOVERED_FROM_RELATION } from '../sources/providers/openapi-document.js';
import { documentVersion, OpenApiParseError, parseSpecification } from './document.js';
import { DEFAULT_REFERENCE_POLICY, loadDocumentSet, type ReferencePolicy, type TextFetcher } from './references.js';

export function referencePolicy(settings?: OpenApiSourceSettings): ReferencePolicy {
  return { ...DEFAULT_REFERENCE_POLICY, ...(settings?.references ?? {}), allow: settings?.references?.allow ?? [] };
}

export interface SpecificationRequest {
  /** Absolute file path or http(s) URL used to read the document and resolve its references. */
  location: string;
  /** Sanitized locator recorded in artifacts. */
  locator: string;
  /** Document text when already read, for example a specification embedded in a page. */
  text?: string;
  settings?: OpenApiSourceSettings;
  configuredSource?: ConfiguredSourceReference;
  discoveredFrom?: string;
}

/** A source snapshot that could not be read or interpreted; it is registered so the failure stays visible. */
function unavailableResult(request: SpecificationRequest, revision: string, capturedAt: string, diagnostics: ExtractionDiagnostic[]): ExtractionResult {
  const configuredSourceId = request.configuredSource?.id;
  const source = applyConfiguredSource({
    schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
    id: stableId('source', { kind: 'openapi/document', locator: request.locator, revision, ...(configuredSourceId ? { configuredSourceId } : {}) }),
    kind: 'openapi/document',
    locator: request.locator,
    revision: { kind: 'sha256', value: revision },
    capturedAt,
    provider: { name: 'openapi-document', version: '1.0.0' },
  }, request.configuredSource);
  const withLineage = request.discoveredFrom ? { ...source, lineage: [...(source.lineage ?? []), { relation: DISCOVERED_FROM_RELATION, sourceId: request.discoveredFrom }] } : source;
  return {
    source: withLineage,
    operationCandidates: [],
    evidence: [],
    diagnostics: diagnostics.map((diagnostic) => ({ ...diagnostic, sourceId: withLineage.id })),
    completeness: 'unavailable',
  };
}

async function readText(request: SpecificationRequest, policy: ReferencePolicy, fetcher: TextFetcher): Promise<{ text?: string; error?: string }> {
  if (request.text !== undefined) return { text: request.text };
  if (/^https?:\/\//i.test(request.location)) {
    const result = await fetcher(request.location, policy.maxBytes);
    return result.ok && result.text !== undefined ? { text: result.text } : { error: result.error ?? `HTTP ${result.status}` };
  }
  try {
    const stat = await fs.stat(request.location);
    if (stat.size > policy.maxBytes) return { error: `exceeds ${policy.maxBytes} bytes` };
    return { text: await fs.readFile(request.location, 'utf8') };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Reads a specification, loads its external references under the configured policy, and hands the
 * result to the OpenAPI provider. Every failure is returned as diagnostics on an unavailable snapshot.
 */
export async function extractSpecification(
  request: SpecificationRequest,
  registry: EvidenceProviderRegistry,
  fetcher: TextFetcher,
  capturedAt: string,
): Promise<ExtractionResult> {
  const policy = referencePolicy(request.settings);
  const read = await readText(request, policy, fetcher);
  if (read.text === undefined) {
    return unavailableResult(request, sha256(`unavailable:${request.locator}`), capturedAt, [{
      code: 'OPENAPI_DOCUMENT_UNAVAILABLE',
      severity: 'error',
      message: `The OpenAPI document ${request.locator} could not be read: ${read.error}.`,
      suggestion: 'Check the source location, network access, and openapi.references.maxBytes.',
    }]);
  }
  let parsed: ReturnType<typeof parseSpecification>;
  try {
    parsed = parseSpecification(read.text, request.locator);
  } catch (error) {
    return unavailableResult(request, sha256(read.text), capturedAt, [{
      code: 'OPENAPI_PARSE_FAILED',
      severity: 'error',
      message: error instanceof OpenApiParseError ? error.message : String(error),
      suggestion: 'Fix the JSON or YAML syntax of the specification.',
    }]);
  }
  const version = documentVersion(parsed.value);
  if (version.kind !== 'openapi') {
    return unavailableResult(request, parsed.revision, capturedAt, [{
      code: 'OPENAPI_UNSUPPORTED_VERSION',
      severity: 'error',
      message: version.kind === 'swagger'
        ? `Swagger ${version.declared} documents are not supported; only OpenAPI 3.0 and 3.1 are imported.`
        : `The document does not declare a supported OpenAPI version${version.declared ? ` (found ${version.declared})` : ''}.`,
      suggestion: version.kind === 'swagger' ? 'Convert the document to OpenAPI 3.x (for example with swagger2openapi) and configure the converted file.' : 'Configure an OpenAPI 3.0 or 3.1 document.',
    }]);
  }
  const documents = await loadDocumentSet(request.location, request.locator, parsed.value, policy, fetcher);
  return registry.extract({
    kind: 'openapi/document',
    openapiDocument: {
      locator: request.locator,
      revision: parsed.revision,
      version: version.version,
      documents,
      pathPrefix: request.settings?.pathPrefix,
      discoveredFrom: request.discoveredFrom,
    },
    configuredSource: request.configuredSource,
  }, capturedAt);
}
