import { EXTENSION_API_VERSION } from '../extension/version.js';
import type { PluginDiagnostic } from '../plugins/diagnostics.js';
import type { ExtensionKind, ExtensionRegistry } from '../plugins/registry.js';
import { slugify } from '../util.js';
import type { Decision } from '../types.js';
import { PLUGINS_SCHEMA_VERSION } from './artifact-schemas.js';

export interface PluginsArtifact {
  schemaVersion: typeof PLUGINS_SCHEMA_VERSION;
  extensionApiVersion: string;
  plugins: Array<{
    name: string;
    version: string;
    apiVersion: string;
    module: string;
    provides: string[];
    /** `credentials` lists secret names the plugin was granted; values are never recorded. */
    requires: { network: boolean; credentials: string[] };
    extensions: Array<{
      kind: ExtensionKind;
      name: string;
      version: string;
      sourceKinds?: string[];
    }>;
  }>;
  diagnostics: Array<PluginDiagnostic & { endpointReport?: string }>;
}

/**
 * The run's plugin registry: which plugins were loaded, what each contributed, which secrets they
 * were granted by name (never by value), and every recoverable plugin failure.
 */
export function buildPluginsArtifact(
  extensions: ExtensionRegistry,
  diagnostics: readonly PluginDiagnostic[],
  endpointReports: ReadonlyMap<string, string> = new Map(),
): PluginsArtifact {
  return {
    schemaVersion: PLUGINS_SCHEMA_VERSION,
    extensionApiVersion: EXTENSION_API_VERSION,
    plugins: extensions.plugins.map((plugin) => {
      const owned = <
        T extends {
          definition: { name: string; version: string };
          plugin?: { name: string };
        },
      >(
        kind: ExtensionKind,
        entries: readonly T[],
      ) =>
        entries
          .filter((entry) => entry.plugin?.name === plugin.name)
          .map((entry) => ({
            kind,
            name: entry.definition.name,
            version: entry.definition.version,
          }));
      return {
        name: plugin.name,
        version: plugin.version,
        apiVersion: plugin.apiVersion,
        module: plugin.module,
        provides: [...plugin.provides],
        requires: {
          network: plugin.requires.network,
          credentials: [...plugin.requires.secrets],
        },
        extensions: [
          ...owned('documentation-adapter', extensions.documentationAdapters),
          ...extensions.evidenceProviders
            .filter((entry) => entry.plugin?.name === plugin.name)
            .map((entry) => ({
              kind: 'evidence-provider' as const,
              name: entry.definition.name,
              version: entry.definition.version,
              sourceKinds: [...entry.definition.sourceKinds],
            })),
          ...owned('request-builder', extensions.requestBuilders),
          ...owned(
            'authentication-provider',
            extensions.authenticationProviders,
          ),
          ...owned('acceptance-classifier', extensions.acceptanceClassifiers),
          ...owned('probe-provider', extensions.probeProviders),
        ],
      };
    }),
    diagnostics: diagnostics.map((diagnostic) => {
      const endpointReport = diagnostic.operationId
        ? endpointReports.get(diagnostic.operationId)
        : undefined;
      return endpointReport
        ? { ...diagnostic, endpointReport }
        : { ...diagnostic };
    }),
  };
}

/**
 * The pending decision a plugin failure adds to an affected endpoint report. One decision per
 * extension and operation keeps its ID stable across runs.
 */
export function pluginFailureDecision(
  operationId: string,
  diagnostics: readonly PluginDiagnostic[],
): Decision {
  const [first] = diagnostics;
  return {
    id: `plugin-failure-${slugify(first.plugin.name)}-${first.extension.kind}-${slugify(first.extension.name)}`,
    kind: 'plugin-failure',
    operationId,
    plugin: { ...first.plugin },
    extension: { ...first.extension },
    codes: [...new Set(diagnostics.map((diagnostic) => diagnostic.code))],
    question: `Plugin ${first.plugin.name} ${first.extension.kind} ${first.extension.name} failed for this operation (${first.operation}): ${first.message} ${first.recovery} Review the plugin before relying on this endpoint's results.`,
  };
}

/** Plugin failures that affect one operation: recorded for it, or for the documentation page it came from. */
export function pluginFailureDecisions(
  operationId: string,
  documentationUrl: string | undefined,
  diagnostics: readonly PluginDiagnostic[],
): Decision[] {
  const affecting = diagnostics.filter(
    (diagnostic) =>
      diagnostic.operationId === operationId ||
      (!diagnostic.operationId &&
        documentationUrl &&
        diagnostic.locator === documentationUrl),
  );
  const byExtension = new Map<string, PluginDiagnostic[]>();
  for (const diagnostic of affecting) {
    const key = `${diagnostic.plugin.name}\n${diagnostic.extension.kind}\n${diagnostic.extension.name}`;
    byExtension.set(key, [...(byExtension.get(key) ?? []), diagnostic]);
  }
  return [...byExtension.values()].map((group) =>
    pluginFailureDecision(operationId, group),
  );
}
