import { loadDocumentation } from './crawl.js';
import { isHtmlSource } from './configuration/sources.js';
import type { ResolvedSourceConfig } from './configuration/model.js';
import type { EvidenceLedger } from './evidence/ledger.js';
import {
  configuredSourceDescriptor,
  configuredSourceReference,
  MEMBER_OF_RELATION,
} from './sources/configured.js';
import type { SourceInput } from './sources/contracts.js';
import {
  htmlDocumentationSource,
  type EvidenceProviderRegistry,
} from './sources/default-registry.js';
import type {
  CrawlProgress,
  CrawlResult,
  DocumentationPage,
  ResolvedValidatorConfig,
} from './types.js';

export interface DocumentationAcquisition {
  source: ResolvedSourceConfig;
  crawl: CrawlResult;
}

/** Narrows run configuration to one documentation source's acquisition settings. */
export function acquisitionConfig(
  config: ResolvedValidatorConfig,
  source: ResolvedSourceConfig,
): ResolvedValidatorConfig {
  return {
    ...config,
    docsRoot: source.location,
    pages: source.pages ?? [],
    maxPages: source.maxPages ?? config.maxPages,
    allow: source.allow ?? [],
    deny: source.deny ?? [],
  };
}

export async function acquireDocumentation(
  config: ResolvedValidatorConfig,
  onProgress: (
    source: ResolvedSourceConfig,
    progress: CrawlProgress,
  ) => void = () => {},
): Promise<DocumentationAcquisition[]> {
  const acquisitions: DocumentationAcquisition[] = [];
  // Sources are fetched one at a time so per-host pacing and page limits stay predictable.
  for (const source of config.sources.filter(isHtmlSource)) {
    const crawl = await loadDocumentation(
      acquisitionConfig(config, source),
      (progress) => onProgress(source, progress),
    );
    acquisitions.push({ source, crawl });
  }
  return acquisitions;
}

/** Aggregates per-source acquisition into the run-level crawl record used by compatibility outputs. */
export function combineCrawls(
  acquisitions: readonly DocumentationAcquisition[],
): CrawlResult {
  if (acquisitions.length === 1) return acquisitions[0].crawl;
  const sum = (key: keyof CrawlResult['stats']) =>
    acquisitions.reduce(
      (total, { crawl }) => total + (crawl.stats[key] ?? 0),
      0,
    );
  return {
    pages: acquisitions.flatMap(({ crawl }) => crawl.pages),
    failures: acquisitions.flatMap(({ source, crawl }) =>
      crawl.failures.map((failure) => ({ ...failure, sourceId: source.id })),
    ),
    truncated: acquisitions.some(({ crawl }) => crawl.truncated),
    mode: acquisitions.length ? 'multi-source' : 'none',
    stats: {
      visited: sum('visited'),
      fetched: sum('fetched'),
      failed: sum('failed'),
      remaining: sum('remaining'),
    },
  };
}

export function documentationSourceInput(
  source: ResolvedSourceConfig,
  page: DocumentationPage,
  apiBaseUrl?: string | null,
): SourceInput {
  return {
    ...htmlDocumentationSource(page),
    selectedAdapter: source.adapter,
    htmlSettings: source.htmlSettings,
    configuredSource: configuredSourceReference(source),
    ...(apiBaseUrl ? { apiBaseUrl } : {}),
  };
}

/**
 * Registers one stable descriptor per configured source after its member snapshots are known.
 * Member snapshots point at it through `member-of` lineage.
 */
export function registerConfiguredSources(
  ledger: EvidenceLedger,
  sources: readonly ResolvedSourceConfig[],
  registry: EvidenceProviderRegistry,
  capturedAt: string,
): void {
  const registered = ledger.snapshot().sources;
  for (const source of sources) {
    const memberRevisions = registered
      .filter((descriptor) =>
        descriptor.lineage?.some(
          (entry) =>
            entry.relation === MEMBER_OF_RELATION &&
            entry.sourceId === source.id,
        ),
      )
      .map((descriptor) => descriptor.revision.value);
    const provider = registry.provider(source.provider) ?? {
      name: source.provider,
      version: 'unknown',
    };
    ledger.addSource(
      configuredSourceDescriptor(
        source,
        provider,
        capturedAt,
        memberRevisions,
        registry.providerPlugin(source.provider),
      ),
    );
  }
}
