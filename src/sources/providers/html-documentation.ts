import type { ExtractionResult } from '../../evidence/model.js';
import type { DocumentationAdapter, EvidenceProvider } from '../contracts.js';
import { DeterministicHandlerRegistry } from '../registry.js';

export function createHtmlDocumentationProvider(adapters: DeterministicHandlerRegistry<NonNullable<Parameters<DocumentationAdapter['canHandle']>[0]>, DocumentationAdapter>): EvidenceProvider {
  return {
    name: 'html-documentation',
    version: '1.0.0',
    canHandle(input) {
      if (!input.documentationPage) return false;
      return input.kind === 'documentation/html'
        ? { score: 1, reason: 'input is explicitly identified as HTML documentation' }
        : { score: 0.5, reason: 'input includes a documentation page' };
    },
    async extract(input, context): Promise<ExtractionResult> {
      if (!input.documentationPage) throw new Error('HTML documentation provider requires a documentation page');
      const selection = adapters.select(input.documentationPage, input.selectedAdapter, 'documentation adapter');
      if (!selection.handler) throw new Error(selection.diagnostic.message);
      const result = await selection.handler.extract(input.documentationPage, {
        capturedAt: context.capturedAt,
        provider: { name: this.name, version: this.version },
        htmlSettings: input.htmlSettings,
        configuredSource: input.configuredSource,
      });
      return { ...result, diagnostics: [selection.diagnostic, ...result.diagnostics] };
    },
  };
}
