import type { ResolvedSourceConfig } from '../configuration/model.js';
import type {
  ExtractionDiagnostic,
  ExtractionResult,
} from '../evidence/model.js';
import { configuredSourceReference } from '../evidence/configured-source.js';
import type { SourceInput } from '../sources/contracts.js';
import type { EvidenceProviderRegistry } from '../sources/default-registry.js';
import { htmlPageSourceDescriptor } from '../evidence/page-source.js';
import type { DocumentationPage } from '../types.js';
import { extractSpecification, referencePolicy } from './acquire.js';
import {
  discoverSpecifications,
  discoveryBoundary,
  type DiscoveryResult,
} from './discovery.js';
import type { TextFetcher } from './references.js';

/** The page records that it renders the specification; the specification records where it was found. */
export const GENERATED_FROM_RELATION = 'generated-from' as const;
const DEFAULT_MAX_SPECIFICATIONS = 5;

export interface DocumentationPageExtraction {
  page: ExtractionResult;
  /** Specifications discovered on the page, each its own source snapshot. */
  specifications: ExtractionResult[];
  discovery?: DiscoveryResult;
}

function withSource(
  diagnostics: readonly ExtractionDiagnostic[],
  sourceId: string,
): ExtractionDiagnostic[] {
  return diagnostics.map((diagnostic) => ({
    ...diagnostic,
    sourceId: diagnostic.sourceId ?? sourceId,
  }));
}

/** A specification that read as OpenAPI: operations were mapped and no error was reported. */
function mapsAsOpenApi(result: ExtractionResult): boolean {
  return (
    result.operationCandidates.length > 0 &&
    !result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')
  );
}

/**
 * Extracts one documentation page. When the page is a Swagger UI or Redoc shell whose specification
 * can be located statically, the specification is read with the OpenAPI provider instead of scraping
 * the rendered DOM, and both are registered as related but distinct snapshots.
 */
export async function extractDocumentationPage(
  source: ResolvedSourceConfig,
  page: DocumentationPage,
  input: SourceInput,
  registry: EvidenceProviderRegistry,
  fetcher: TextFetcher,
  capturedAt: string,
): Promise<DocumentationPageExtraction> {
  const settings = source.openapiDiscovery ?? {};
  if (settings.enabled === false)
    return {
      page: await registry.extract(input, capturedAt),
      specifications: [],
    };

  const discovery = await discoverSpecifications(page, {
    fetcher,
    allow: settings.allow,
    maxBytes: referencePolicy(source.openapi).maxBytes,
  });
  if (!discovery.candidates.length) {
    const result = await registry.extract(input, capturedAt);
    return {
      page: {
        ...result,
        diagnostics: [
          ...result.diagnostics,
          ...withSource(discovery.diagnostics, result.source.id),
        ],
      },
      specifications: [],
      discovery,
    };
  }

  const provider = registry.provider('html-documentation') ?? {
    name: 'html-documentation',
    version: 'unknown',
  };
  const configuredSource = configuredSourceReference(source);
  const pageDescriptor = htmlPageSourceDescriptor(page, {
    capturedAt,
    provider,
    configuredSource,
  });
  const limit = settings.maxSpecifications ?? DEFAULT_MAX_SPECIFICATIONS;
  const diagnostics: ExtractionDiagnostic[] = [...discovery.diagnostics];
  if (discovery.candidates.length > limit) {
    diagnostics.push({
      code: 'OPENAPI_DISCOVERY_LIMIT_REACHED',
      severity: 'warning',
      message: `Only the first ${limit} of ${discovery.candidates.length} discovered specifications were read.`,
      suggestion:
        'Raise openapiDiscovery.maxSpecifications or configure the specifications as openapi/document sources.',
    });
  }
  const specifications: ExtractionResult[] = [];
  // Specifications the page renders, as opposed to ones it only links to.
  const rendered: ExtractionResult[] = [];
  for (const [index, candidate] of discovery.candidates
    .slice(0, limit)
    .entries()) {
    const embedded = candidate.mode === 'embedded';
    const result = await extractSpecification(
      {
        location: embedded ? page.url : candidate.url,
        locator: embedded
          ? `${page.url}#embedded-specification-${index + 1}`
          : candidate.url,
        text: embedded
          ? (candidate.text ?? JSON.stringify(candidate.document))
          : undefined,
        settings: source.openapi,
        configuredSource,
        discoveredFrom: pageDescriptor.id,
        // A discovered specification, and any redirect it takes, stays within the page's discovery boundary.
        boundary: discoveryBoundary(page.url, settings.allow),
      },
      registry,
      fetcher,
      capturedAt,
    );
    if (candidate.confidence === 'filename' && !mapsAsOpenApi(result)) {
      diagnostics.push({
        code: 'OPENAPI_DISCOVERY_CANDIDATE_REJECTED',
        severity: 'info',
        message: `${candidate.url} is linked under an OpenAPI file name, but it did not read as an OpenAPI document with operations, so it was not used.`,
        details: {
          framework: candidate.framework,
          pattern: candidate.pattern,
          foundIn: candidate.foundIn,
          specification: result.source.locator,
        },
      });
      continue;
    }
    specifications.push(result);
    if (candidate.framework !== 'generic') rendered.push(result);
    diagnostics.push({
      code: 'OPENAPI_SPECIFICATION_DISCOVERED',
      severity: 'info',
      message: `Found a ${candidate.mode} ${
        {
          redoc: 'Redoc',
          'swagger-ui': 'Swagger UI',
          scalar: 'Scalar',
          'docusaurus-openapi-docs': 'Docusaurus OpenAPI Docs',
          gitbook: 'GitBook',
          generic: 'OpenAPI',
        }[candidate.framework]
      } specification through ${candidate.pattern}.`,
      details: {
        framework: candidate.framework,
        mode: candidate.mode,
        pattern: candidate.pattern,
        foundIn: candidate.foundIn,
        specification: result.source.locator,
        specificationSourceId: result.source.id,
        ...(candidate.name ? { name: candidate.name } : {}),
      },
    });
  }

  // A page that only links to a specification, or whose file-name guesses did not read as OpenAPI,
  // is ordinary documentation: its HTML is extracted and it records no generated-from lineage.
  if (!rendered.length) {
    const result = await registry.extract(input, capturedAt);
    return {
      page: {
        ...result,
        diagnostics: [
          ...result.diagnostics,
          ...withSource(diagnostics, result.source.id),
        ],
      },
      specifications,
      discovery,
    };
  }

  const lineage = [
    ...(pageDescriptor.lineage ?? []),
    ...rendered.map((result) => ({
      relation: GENERATED_FROM_RELATION,
      sourceId: result.source.id,
    })),
  ];
  if (settings.extractHtml) {
    const result = await registry.extract(input, capturedAt);
    return {
      page: {
        ...result,
        source: { ...result.source, lineage },
        diagnostics: [
          ...result.diagnostics,
          ...withSource(diagnostics, result.source.id),
        ],
      },
      specifications,
      discovery,
    };
  }
  diagnostics.push({
    code: 'HTML_EXTRACTION_DEFERRED_TO_SPECIFICATION',
    severity: 'info',
    message:
      'The page renders a discovered specification, so its rendered DOM was not scraped.',
    suggestion:
      'Set openapiDiscovery.extractHtml to also extract prose and examples from the page.',
  });
  return {
    page: {
      source: { ...pageDescriptor, lineage },
      operationCandidates: [],
      evidence: [],
      diagnostics: withSource(diagnostics, pageDescriptor.id),
      completeness: 'unavailable',
    },
    specifications,
    discovery,
  };
}
