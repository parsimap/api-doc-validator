import type { DocumentationPage } from '../types.js';
import type { ExtractionResult } from '../evidence/model.js';
import type { DocumentationAdapter, EvidenceProvider, SourceInput } from './contracts.js';
import { semanticHtmlAdapter } from './documentation-adapters/semantic-html.js';
import { createHtmlDocumentationProvider } from './providers/html-documentation.js';
import { postmanCollectionProvider } from './providers/postman-collection.js';
import { manualContractProvider } from './providers/manual-contract.js';
import { openApiDocumentProvider } from './providers/openapi-document.js';
import { DeterministicHandlerRegistry } from './registry.js';
import type { Endpoint, PostmanCollectionEvidence } from '../types.js';

export class EvidenceProviderRegistry {
  constructor(private readonly providers: DeterministicHandlerRegistry<SourceInput, EvidenceProvider>) {}

  async extract(input: SourceInput, capturedAt = new Date().toISOString()): Promise<ExtractionResult> {
    const selection = this.providers.select(input, input.selectedProvider, 'evidence provider');
    if (!selection.handler) throw new Error(selection.diagnostic.message);
    const result = await selection.handler.extract(input, { capturedAt });
    return { ...result, diagnostics: [selection.diagnostic, ...result.diagnostics] };
  }

  provider(name: string): { name: string; version: string } | undefined {
    const provider = this.providers.find(name);
    return provider ? { name: provider.name, version: provider.version } : undefined;
  }
}

export function createDefaultProviderRegistry(): EvidenceProviderRegistry {
  const adapters = new DeterministicHandlerRegistry<DocumentationPage, DocumentationAdapter>()
    .register(semanticHtmlAdapter, 'fallback');
  const providers = new DeterministicHandlerRegistry<SourceInput, EvidenceProvider>()
    .register(createHtmlDocumentationProvider(adapters), 'built-in-format')
    .register(postmanCollectionProvider, 'built-in-format')
    .register(manualContractProvider, 'built-in-format')
    .register(openApiDocumentProvider, 'built-in-format');
  return new EvidenceProviderRegistry(providers);
}

export function htmlDocumentationSource(page: DocumentationPage): SourceInput {
  return { kind: 'documentation/html', documentationPage: page };
}

export function postmanCollectionSource(collection: PostmanCollectionEvidence, operationTargets: Endpoint[] = []): SourceInput {
  return { kind: 'collection/postman', postmanCollection: collection, operationTargets };
}
