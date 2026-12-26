import type { DocumentationPage } from '../types.js';
import type { ExtractionResult } from '../evidence/model.js';
import type {
  ConfiguredOperationProvider,
  DocumentationAdapter,
  EvidenceProvider,
  EvidenceProviderResult,
  SourceInput,
} from './contracts.js';
import { semanticHtmlAdapter } from './documentation-adapters/semantic-html.js';
import { createHtmlDocumentationProvider } from './providers/html-documentation.js';
import { postmanCollectionProvider } from './providers/postman-collection.js';
import { manualContractProvider } from './providers/manual-contract.js';
import { openApiDocumentProvider } from './providers/openapi-document.js';
import { DeterministicHandlerRegistry } from './registry.js';
import type { Endpoint, PostmanCollectionEvidence } from '../types.js';
import type {
  DocumentationAdapterDefinition,
  EvidenceProviderDefinition,
} from '../extension/model.js';
import type { Registered } from '../plugins/registry.js';
import {
  guardedDocumentationAdapter,
  guardedEvidenceProvider,
} from './extension-guard.js';
import type { PluginDiagnostics } from '../plugins/diagnostics.js';
import type { PluginIdentity } from '../plugins/load.js';
import { nowIso, type Clock } from '../util.js';

export interface SourceExtensionRegistry {
  documentationAdapters: ReadonlyArray<
    Registered<DocumentationAdapterDefinition>
  >;
  evidenceProviders: ReadonlyArray<Registered<EvidenceProviderDefinition>>;
  providerPlugin(name: string): PluginIdentity | undefined;
}

const EMPTY_SOURCE_EXTENSIONS: SourceExtensionRegistry = {
  documentationAdapters: [],
  evidenceProviders: [],
  providerPlugin: () => undefined,
};

type RegisteredProvider = EvidenceProvider &
  Partial<Pick<ConfiguredOperationProvider, 'prepareOperationSource'>>;

/** No registered provider could take the input; carries the selection diagnostic. */
export class ProviderSelectionError extends Error {
  constructor(readonly diagnostic: ExtractionResult['diagnostics'][number]) {
    super(diagnostic.message);
    this.name = 'ProviderSelectionError';
  }
}

export class EvidenceProviderRegistry {
  constructor(
    private readonly providers: DeterministicHandlerRegistry<
      SourceInput,
      RegisteredProvider
    >,
    private readonly extensions: SourceExtensionRegistry = EMPTY_SOURCE_EXTENSIONS,
    private readonly clock: Clock = () => new Date(),
  ) {}

  async extract(
    input: SourceInput,
    capturedAt = nowIso(this.clock),
  ): Promise<EvidenceProviderResult> {
    const selection = this.providers.select(
      input,
      input.selectedProvider,
      'evidence provider',
    );
    if (!selection.handler)
      throw new ProviderSelectionError(selection.diagnostic);
    const result = await selection.handler.extract(input, { capturedAt });
    return {
      ...result,
      diagnostics: [selection.diagnostic, ...result.diagnostics],
    };
  }

  provider(name: string): { name: string; version: string } | undefined {
    const provider = this.providers.find(name);
    return provider
      ? { name: provider.name, version: provider.version }
      : undefined;
  }

  requiresOperationTargets(name: string): boolean {
    return this.providers.find(name)?.requiresOperationTargets === true;
  }

  operationSourceLoader(
    name: string,
  ): ConfiguredOperationProvider['prepareOperationSource'] | undefined {
    return this.providers.find(name)?.prepareOperationSource;
  }

  /** The plugin that contributed a provider; undefined for built-in providers. */
  providerPlugin(name: string): PluginIdentity | undefined {
    return this.extensions.providerPlugin(name);
  }
}

/**
 * Built-in providers plus plugin contributions. Plugin adapters and providers register at the
 * `registered` tier behind guards that validate their output and record their failures.
 */
export function createDefaultProviderRegistry(
  extensions: SourceExtensionRegistry = EMPTY_SOURCE_EXTENSIONS,
  pluginDiagnostics?: PluginDiagnostics,
  clock: Clock = () => new Date(),
): EvidenceProviderRegistry {
  const adapters = new DeterministicHandlerRegistry<
    DocumentationPage,
    DocumentationAdapter
  >();
  for (const entry of extensions.documentationAdapters)
    adapters.register(
      guardedDocumentationAdapter(entry, pluginDiagnostics),
      'registered',
    );
  adapters.register(semanticHtmlAdapter, 'fallback');
  const providers = new DeterministicHandlerRegistry<
    SourceInput,
    RegisteredProvider
  >()
    .register(
      createHtmlDocumentationProvider(adapters, pluginDiagnostics),
      'built-in-format',
    )
    .register(postmanCollectionProvider, 'built-in-format')
    .register(manualContractProvider, 'built-in-format')
    .register(openApiDocumentProvider, 'built-in-format');
  for (const entry of extensions.evidenceProviders)
    providers.register(
      guardedEvidenceProvider(entry, pluginDiagnostics),
      'registered',
    );
  return new EvidenceProviderRegistry(providers, extensions, clock);
}

export function htmlDocumentationSource(page: DocumentationPage): SourceInput {
  return { kind: 'documentation/html', documentationPage: page };
}

export function postmanCollectionSource(
  collection: PostmanCollectionEvidence,
  operationTargets: Endpoint[] = [],
): SourceInput {
  return {
    kind: 'collection/postman',
    postmanCollection: collection,
    operationTargets,
  };
}
