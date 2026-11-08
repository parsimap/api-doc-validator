import fs from 'node:fs/promises';
import type { OpenApiSourceSettings } from '../configuration/model.js';
import { sha256, stableId } from '../evidence/identity.js';
import {
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type ExtractionDiagnostic,
  type ExtractionResult,
} from '../evidence/model.js';
import {
  applyConfiguredSource,
  type ConfiguredSourceReference,
} from '../evidence/configured-source.js';
import type { EvidenceProviderRegistry } from '../sources/default-registry.js';
import { DISCOVERED_FROM_RELATION } from './model.js';
import { convertSwagger2, SWAGGER2 } from './swagger2.js';
import {
  documentVersion,
  type DocumentVersion,
  OpenApiParseError,
  parseSpecification,
} from './document.js';
import {
  DEFAULT_REFERENCE_POLICY,
  loadDocumentSet,
  urlWithinPrefix,
  type FetchBoundary,
  type ReferencePolicy,
  type TextFetcher,
} from './references.js';

export function referencePolicy(
  settings?: OpenApiSourceSettings,
): ReferencePolicy {
  return {
    ...DEFAULT_REFERENCE_POLICY,
    ...(settings?.references ?? {}),
    allow: settings?.references?.allow ?? [],
  };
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
  /**
   * Locations the root document may be fetched from, including redirect targets. Defaults to the
   * location's own origin plus `openapi.references.allow` prefixes when the policy is `allow-list`.
   */
  boundary?: FetchBoundary;
}

/** Default root boundary: stay on the configured origin unless the reference allow list says otherwise. */
export function rootBoundary(
  location: string,
  policy: ReferencePolicy,
): FetchBoundary {
  return (url) => {
    try {
      if (new URL(url).origin === new URL(location).origin) return undefined;
    } catch {
      return 'not a valid URL';
    }
    if (
      policy.external === 'allow-list' &&
      policy.allow.some((prefix) => urlWithinPrefix(url, prefix))
    )
      return undefined;
    return 'outside the specification origin (list the target in openapi.references.allow with external "allow-list")';
  };
}

/** A source snapshot that could not be read or interpreted; it is registered so the failure stays visible. */
function unavailableResult(
  request: SpecificationRequest,
  revision: string,
  capturedAt: string,
  diagnostics: ExtractionDiagnostic[],
): ExtractionResult {
  const configuredSourceId = request.configuredSource?.id;
  const source = applyConfiguredSource(
    {
      schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
      id: stableId('source', {
        kind: 'openapi/document',
        locator: request.locator,
        revision,
        ...(configuredSourceId ? { configuredSourceId } : {}),
      }),
      kind: 'openapi/document',
      locator: request.locator,
      revision: { kind: 'sha256', value: revision },
      capturedAt,
      provider: { name: 'openapi-document', version: '1.0.0' },
    },
    request.configuredSource,
  );
  const withLineage = request.discoveredFrom
    ? {
        ...source,
        lineage: [
          ...(source.lineage ?? []),
          {
            relation: DISCOVERED_FROM_RELATION,
            sourceId: request.discoveredFrom,
          },
        ],
      }
    : source;
  return {
    source: withLineage,
    operationCandidates: [],
    evidence: [],
    diagnostics: diagnostics.map((diagnostic) => ({
      ...diagnostic,
      sourceId: withLineage.id,
    })),
    completeness: 'unavailable',
  };
}

async function readText(
  request: SpecificationRequest,
  policy: ReferencePolicy,
  fetcher: TextFetcher,
): Promise<{ text?: string; error?: string; location?: string }> {
  if (request.text !== undefined) return { text: request.text };
  if (/^https?:\/\//i.test(request.location)) {
    const result = await fetcher(
      request.location,
      policy.maxBytes,
      request.boundary ?? rootBoundary(request.location, policy),
    );
    return result.ok && result.text !== undefined
      ? { text: result.text, location: result.finalUrl }
      : { error: result.error ?? `HTTP ${result.status}` };
  }
  try {
    const stat = await fs.stat(request.location);
    if (stat.size > policy.maxBytes)
      return { error: `exceeds ${policy.maxBytes} bytes` };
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
    return unavailableResult(
      request,
      sha256(`unavailable:${request.locator}`),
      capturedAt,
      [
        {
          code: 'OPENAPI_DOCUMENT_UNAVAILABLE',
          severity: 'error',
          message: `The OpenAPI document ${request.locator} could not be read: ${read.error}.`,
          suggestion:
            'Check the source location, network access, and openapi.references.maxBytes.',
        },
      ],
    );
  }
  const rootBytes = Buffer.byteLength(read.text);
  if (rootBytes > policy.maxTotalBytes) {
    return unavailableResult(request, sha256(read.text), capturedAt, [
      {
        code: 'OPENAPI_REFERENCE_LIMIT_REACHED',
        severity: 'error',
        message: `The root OpenAPI document uses ${rootBytes} bytes, exceeding the ${policy.maxTotalBytes}-byte total document budget.`,
        suggestion:
          'Raise openapi.references.maxTotalBytes only after reviewing the specification size and trust boundary.',
        details: {
          partial: false,
          limits: { maxDocuments: 0, maxTotalBytes: 1 },
          skipped: [
            {
              reference: request.locator,
              limit: 'maxTotalBytes',
              bytes: rootBytes,
            },
          ],
        },
      },
    ]);
  }
  let parsed: ReturnType<typeof parseSpecification>;
  try {
    parsed = parseSpecification(read.text, request.locator);
  } catch (error) {
    return unavailableResult(request, sha256(read.text), capturedAt, [
      {
        code: 'OPENAPI_PARSE_FAILED',
        severity: 'error',
        message:
          error instanceof OpenApiParseError ? error.message : String(error),
        suggestion: 'Fix the JSON or YAML syntax of the specification.',
      },
    ]);
  }
  const declared = documentVersion(parsed.value);
  // Relative references resolve against where the document was actually served after redirects.
  const location = read.location ?? request.location;
  const conversion =
    declared.kind === 'swagger' && declared.declared === '2.0'
      ? convertSwagger2(parsed.value, location)
      : undefined;
  const version: DocumentVersion = conversion
    ? { kind: 'openapi', version: '3.0', declared: '3.0.3' }
    : declared;
  if (version.kind !== 'openapi') {
    return unavailableResult(request, parsed.revision, capturedAt, [
      {
        code: 'OPENAPI_UNSUPPORTED_VERSION',
        severity: 'error',
        message:
          version.kind === 'swagger'
            ? `Swagger ${version.declared} documents are not supported; only Swagger 2.0 and OpenAPI 3.0 and 3.1 are imported.`
            : `The document does not declare a supported OpenAPI version${version.declared ? ` (found ${version.declared})` : ''}.`,
        suggestion:
          version.kind === 'swagger'
            ? 'Convert the document to Swagger 2.0 or OpenAPI 3.x and configure the converted file.'
            : 'Configure an OpenAPI 3.0 or 3.1 document.',
      },
    ]);
  }
  const documents = await loadDocumentSet(
    location,
    request.locator,
    conversion ? conversion.document : parsed.value,
    policy,
    fetcher,
    undefined,
    rootBytes,
  );
  const result = await registry.extract(
    {
      kind: 'openapi/document',
      openapiDocument: {
        locator: request.locator,
        revision: parsed.revision,
        version: version.version,
        documents,
        pathPrefix: request.settings?.pathPrefix,
        discoveredFrom: request.discoveredFrom,
        ...(conversion
          ? {
              conversion: {
                from: SWAGGER2,
                original: parsed.value,
                pointers: conversion.pointers,
                diagnostics: conversion.diagnostics,
                notes: conversion.notes,
              },
            }
          : {}),
      },
      configuredSource: request.configuredSource,
    },
    capturedAt,
  );
  if (location === request.location) return result;
  return {
    ...result,
    diagnostics: [
      ...result.diagnostics,
      {
        code: 'OPENAPI_DOCUMENT_REDIRECTED',
        severity: 'info',
        message: `The OpenAPI document was served from ${location} after a redirect; its references resolve against that location.`,
        sourceId: result.source.id,
        details: { requested: request.location, served: location },
      },
    ],
  };
}
