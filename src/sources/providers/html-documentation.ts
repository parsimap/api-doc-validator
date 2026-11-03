import type { ExtractionResult } from '../../evidence/model.js';
import type { DocumentationAdapter, EvidenceProvider } from '../contracts.js';
import { DeterministicHandlerRegistry } from '../registry.js';
import {
  PluginExtensionError,
  type PluginDiagnostics,
} from '../../extension/diagnostics.js';

export function createHtmlDocumentationProvider(
  adapters: DeterministicHandlerRegistry<
    NonNullable<Parameters<DocumentationAdapter['canHandle']>[0]>,
    DocumentationAdapter
  >,
  pluginDiagnostics?: PluginDiagnostics,
): EvidenceProvider {
  return {
    name: 'html-documentation',
    version: '1.0.0',
    canHandle(input) {
      if (!input.documentationPage) return false;
      return input.kind === 'documentation/html'
        ? {
            score: 1,
            reason: 'input is explicitly identified as HTML documentation',
          }
        : { score: 0.5, reason: 'input includes a documentation page' };
    },
    async extract(input, context): Promise<ExtractionResult> {
      if (!input.documentationPage)
        throw new Error(
          'HTML documentation provider requires a documentation page',
        );
      const adapterContext = {
        capturedAt: context.capturedAt,
        provider: { name: this.name, version: this.version },
        htmlSettings: input.htmlSettings,
        configuredSource: input.configuredSource,
        ...(input.apiBaseUrl ? { apiBaseUrl: input.apiBaseUrl } : {}),
      };
      const failed = new Set<string>();
      const recovered: ExtractionResult['diagnostics'] = [];
      // A failing plugin adapter is recorded and skipped; selection then continues with the
      // remaining adapters, so built-in extraction still covers the page.
      while (true) {
        const selection = adapters.select(
          input.documentationPage,
          input.selectedAdapter,
          'documentation adapter',
          failed,
        );
        if (!selection.handler) throw new Error(selection.diagnostic.message);
        try {
          const result = await selection.handler.extract(
            input.documentationPage,
            adapterContext,
          );
          return {
            ...result,
            diagnostics: [
              ...recovered,
              selection.diagnostic,
              ...result.diagnostics,
            ],
          };
        } catch (error) {
          if (!(error instanceof PluginExtensionError)) throw error;
          failed.add(selection.handler.name);
          const diagnostic = pluginDiagnostics?.record(
            error,
            'Fell back to the next compatible documentation adapter for this page.',
            {
              configuredSourceId: input.configuredSource?.id,
              locator: input.documentationPage.url,
            },
          );
          recovered.push({
            code: 'PLUGIN_ADAPTER_FAILED',
            severity: 'warning',
            message: error.message,
            suggestion:
              'The page was extracted by the next compatible adapter; fix or remove the plugin adapter.',
            details: {
              plugin: error.diagnostic.plugin.name,
              adapter: selection.handler.name,
              code: diagnostic?.code ?? error.diagnostic.code,
            },
          });
        }
      }
    },
  };
}
