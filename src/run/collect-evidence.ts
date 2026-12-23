import fs from 'node:fs/promises';
import {
  acquireDocumentation,
  combineCrawls,
  documentationSourceInput,
  type DocumentationAcquisition,
} from '../acquisition.js';
import { isOpenApiSource, isPluginSource } from '../configuration/sources.js';
import { EvidenceLedger } from '../evidence/ledger.js';
import { sha256 } from '../evidence/identity.js';
import type {
  ExtractionDiagnostic,
  ExtractionResult,
} from '../evidence/model.js';
import { serverOriginMismatch } from '../execution-safety.js';
import { extractSpecification } from '../openapi/acquire.js';
import { extractDocumentationPage } from '../openapi/discovered-sources.js';
import { createTextFetcher } from '../openapi/fetch.js';
import { PluginDiagnostics } from '../extension/diagnostics.js';
import { extractPluginSource } from '../plugins/sources.js';
import {
  createDefaultProviderRegistry,
  type EvidenceProviderRegistry,
} from '../sources/default-registry.js';
import { configuredSourceReference } from '../sources/configured.js';
import type { CrawlResult, ResolvedValidatorConfig } from '../types.js';
import { nowIso } from '../util.js';
import type { ExtensionRegistry } from '../plugins/registry.js';
import type { RunLog } from './execute-operations.js';

export interface ConfiguredExtractionResult {
  configuredSourceId: string;
  result: ExtractionResult;
}

export interface ExtractionInput {
  source: ResolvedValidatorConfig['sources'][number];
  page: CrawlResult['pages'][number];
}

export interface CollectedEvidence {
  config: ResolvedValidatorConfig;
  extensions: ExtensionRegistry;
  acquisitions: DocumentationAcquisition[];
  crawl: CrawlResult;
  documentationRootByPage: Map<string, string>;
  extractionCapturedAt: string;
  extractionInputs: ExtractionInput[];
  extractionResults: ExtractionResult[];
  manualContractResults: ExtractionResult[];
  openApiResults: ConfiguredExtractionResult[];
  pluginSourceResults: ConfiguredExtractionResult[];
  providerResults: ConfiguredExtractionResult[];
  evidenceLedger: EvidenceLedger;
  providerRegistry: EvidenceProviderRegistry;
  pluginDiagnostics: PluginDiagnostics;
  fetchText: ReturnType<typeof createTextFetcher>;
}

/**
 * One result per discovered specification snapshot. Several pages can link to the same document,
 * which yields the same source ID each time; the snapshot is kept once, with a `discovered-from`
 * lineage entry for every page that found it.
 */
function oneSnapshotPerSource(
  results: ConfiguredExtractionResult[],
): ConfiguredExtractionResult[] {
  const bySource = new Map<string, ConfiguredExtractionResult>();
  for (const entry of results) {
    const existing = bySource.get(entry.result.source.id);
    if (!existing) {
      bySource.set(entry.result.source.id, entry);
      continue;
    }
    const lineage = existing.result.source.lineage ?? [];
    const known = new Set(lineage.map((item) => JSON.stringify(item)));
    for (const item of entry.result.source.lineage ?? [])
      if (!known.has(JSON.stringify(item))) lineage.push(item);
    existing.result.source.lineage = lineage;
  }
  return [...bySource.values()];
}

/** `SERVER_ORIGIN_MISMATCH` for each operation whose declared server origin differs from `apiBaseUrl`. */
function serverOriginDiagnostics(
  result: ExtractionResult,
  apiBaseUrl: string | null | undefined,
): ExtractionDiagnostic[] {
  return result.operationCandidates.flatMap((candidate) => {
    const mismatch = serverOriginMismatch(
      candidate.contract.servers,
      apiBaseUrl,
    );
    if (!mismatch) return [];
    return [
      {
        code: 'SERVER_ORIGIN_MISMATCH',
        severity: 'warning' as const,
        message: `${mismatch.reason}; probe cases will be blocked.`,
        sourceId: result.source.id,
        operationId: candidate.id,
        suggestion:
          'Validate this operation in a separate source or run whose apiBaseUrl uses the documented server origin.',
        details: {
          documentedOrigins: mismatch.documentedOrigins,
          apiBaseUrl: apiBaseUrl ?? null,
        },
      },
    ];
  });
}

/** Acquires documentation and extracts every pre-planning source kind. */
// eslint-disable-next-line max-lines-per-function -- one explicit orchestration stage
export async function collectEvidence(
  config: ResolvedValidatorConfig,
  extensions: ExtensionRegistry,
  log: RunLog,
): Promise<CollectedEvidence> {
  const acquisitions = await acquireDocumentation(
    config,
    (source, { visited, url }) => {
      if (visited === 1)
        log(
          `[discover] source=${source.id} mode=${source.pages?.length ? 'selected-pages' : 'site-crawl'} root=${source.location}`,
        );
      if (visited === 1 || visited % 20 === 0)
        log(`[crawl] source=${source.id} visited=${visited} ${url}`);
    },
  );
  const crawl = combineCrawls(acquisitions);
  const documentationRootByPage = new Map(
    acquisitions.flatMap(({ source, crawl: sourceCrawl }) =>
      sourceCrawl.pages.map((page) => [page.url, source.location] as const),
    ),
  );
  log(`[extract] parsing ${crawl.pages.length} fetched HTML pages`);
  const pluginDiagnostics = new PluginDiagnostics();
  const providerRegistry = createDefaultProviderRegistry(
    extensions,
    pluginDiagnostics,
  );
  const extractionCapturedAt = nowIso();
  const extractionInputs = acquisitions.flatMap(
    ({ source, crawl: sourceCrawl }) =>
      sourceCrawl.pages.map((page) => ({ source, page })),
  );
  const fetchText = createTextFetcher({
    timeoutMs: config.request.timeoutMs,
    userAgent: config.request.userAgent,
  });
  const pageExtractions = await Promise.all(
    extractionInputs.map(({ source, page }) =>
      extractDocumentationPage(
        source,
        page,
        documentationSourceInput(source, page, config.apiBaseUrl),
        providerRegistry,
        fetchText,
        extractionCapturedAt,
      ),
    ),
  );
  const extractionResults = pageExtractions.map(
    (extraction) => extraction.page,
  );
  const openApiResults: ConfiguredExtractionResult[] = oneSnapshotPerSource(
    pageExtractions.flatMap((extraction, index) =>
      extraction.specifications.map((result) => ({
        configuredSourceId: extractionInputs[index].source.id,
        result,
      })),
    ),
  );
  for (const { result } of openApiResults)
    log(
      `[openapi] discovered ${result.source.locator} with ${result.operationCandidates.length} operations`,
    );

  const evidenceLedger = new EvidenceLedger();
  for (const result of extractionResults)
    evidenceLedger.addProviderResult(result);
  const providerResults: ConfiguredExtractionResult[] = extractionResults.map(
    (result, index) => ({
      configuredSourceId: extractionInputs[index].source.id,
      result,
    }),
  );
  const manualContractResults: ExtractionResult[] = [];
  const pluginSourceResults: ConfiguredExtractionResult[] = [];

  // HTML sources were handled by acquisition above. Operation-target providers run after merging.
  for (const source of config.sources) {
    if (providerRegistry.requiresOperationTargets(source.provider)) continue;
    if (source.kind === 'manual/contract') {
      const text = await fs.readFile(source.location, 'utf8');
      const result = await providerRegistry.extract(
        {
          kind: 'manual/contract',
          manualContract: {
            locator: source.configuredLocation,
            revision: sha256(text),
            document: JSON.parse(text),
          },
          configuredSource: configuredSourceReference(source),
        },
        extractionCapturedAt,
      );
      log(
        `[contract] source=${source.id} loaded ${result.operationCandidates.length} explicit operations`,
      );
      evidenceLedger.addProviderResult(result);
      manualContractResults.push(result);
      providerResults.push({ configuredSourceId: source.id, result });
      continue;
    }
    if (isOpenApiSource(source)) {
      const result = await extractSpecification(
        {
          location: source.location,
          locator: source.configuredLocation,
          settings: source.openapi,
          configuredSource: configuredSourceReference(source),
        },
        providerRegistry,
        fetchText,
        extractionCapturedAt,
      );
      log(
        `[openapi] source=${source.id} loaded ${result.operationCandidates.length} operations`,
      );
      openApiResults.push({ configuredSourceId: source.id, result });
      continue;
    }
    if (isPluginSource(source)) {
      const { result, failure } = await extractPluginSource(
        source,
        providerRegistry,
        fetchText,
        extractionCapturedAt,
        pluginDiagnostics,
      );
      log(
        failure
          ? `[plugin] source=${source.id} provider=${source.provider} failed; continuing without it`
          : `[plugin] source=${source.id} provider=${source.provider} loaded ${result.operationCandidates.length} operations`,
      );
      evidenceLedger.addProviderResult(result);
      const entry = { configuredSourceId: source.id, result };
      pluginSourceResults.push(entry);
      providerResults.push(entry);
    }
  }

  // Any source can declare an operation's server origin: an OpenAPI document, a reference card on a
  // page, or a plugin. One diagnostic explains why such an operation's probes will be blocked.
  for (const { result } of [
    ...providerResults.filter((entry) => !openApiResults.includes(entry)),
    ...openApiResults,
  ])
    result.diagnostics.push(
      ...serverOriginDiagnostics(result, config.apiBaseUrl),
    );
  for (const entry of openApiResults) {
    evidenceLedger.addProviderResult(entry.result);
    providerResults.push(entry);
  }

  return {
    config,
    extensions,
    acquisitions,
    crawl,
    documentationRootByPage,
    extractionCapturedAt,
    extractionInputs,
    extractionResults,
    manualContractResults,
    openApiResults,
    pluginSourceResults,
    providerResults,
    evidenceLedger,
    providerRegistry,
    pluginDiagnostics,
    fetchText,
  };
}
