import type { ConfigurationIssue } from '../configuration/model.js';
import type {
  AcceptanceClassifierDefinition,
  AuthenticationProviderDefinition,
  DocumentationAdapterDefinition,
  EvidenceProviderDefinition,
  ProbeProviderDefinition,
  RequestBuilderDefinition,
} from '../extension/model.js';
import type { LoadedPlugin, PluginIdentity } from './load.js';

/** A plugin extension together with the plugin that contributed it. Built-ins are never registered. */
export interface Registered<T> {
  definition: T;
  plugin: PluginIdentity;
  /** Present on entries built from configuration; omitted by direct programmatic fixtures. */
  timeoutMs?: number;
}

export type ExtensionKind =
  | 'documentation-adapter'
  | 'evidence-provider'
  | 'request-builder'
  | 'authentication-provider'
  | 'acceptance-classifier'
  | 'probe-provider';

/** Built-in source kinds and the provider that claims each. */
export const BUILT_IN_SOURCE_KIND_PROVIDERS: Readonly<Record<string, string>> =
  {
    'documentation/html': 'html-documentation',
    'collection/postman': 'postman-collection',
    'manual/contract': 'manual-contract',
    'openapi/document': 'openapi-document',
  };

/** Built-in extension names per kind, reserved so plugins cannot shadow them. */
export const BUILT_IN_EXTENSION_NAMES: Readonly<
  Record<ExtensionKind, readonly string[]>
> = {
  'documentation-adapter': ['html-semantic'],
  'evidence-provider': Object.values(BUILT_IN_SOURCE_KIND_PROVIDERS),
  'request-builder': ['rest-default'],
  'authentication-provider': ['static', 'bearer', 'basic', 'api-key', 'cookie'],
  'acceptance-classifier': [
    'application-status',
    'http-status',
    'boolean-field',
  ],
  'probe-provider': [],
};

/**
 * The plugin-contributed extensions of one run, indexed by kind and name. Built-in implementations
 * stay where they are; this registry only reserves their names and carries plugin identity.
 */
export class ExtensionRegistry {
  constructor(
    readonly plugins: readonly LoadedPlugin[],
    readonly documentationAdapters: ReadonlyArray<
      Registered<DocumentationAdapterDefinition>
    >,
    readonly evidenceProviders: ReadonlyArray<
      Registered<EvidenceProviderDefinition>
    >,
    readonly requestBuilders: ReadonlyArray<
      Registered<RequestBuilderDefinition>
    >,
    readonly authenticationProviders: ReadonlyArray<
      Registered<AuthenticationProviderDefinition>
    >,
    readonly acceptanceClassifiers: ReadonlyArray<
      Registered<AcceptanceClassifierDefinition>
    >,
    readonly probeProviders: ReadonlyArray<Registered<ProbeProviderDefinition>>,
  ) {}

  /** Source kinds claimable by configuration, built-in and plugin-provided. */
  sourceKindProviders(): Record<string, string> {
    const kinds: Record<string, string> = { ...BUILT_IN_SOURCE_KIND_PROVIDERS };
    for (const { definition } of this.evidenceProviders)
      for (const kind of definition.sourceKinds) kinds[kind] = definition.name;
    return kinds;
  }

  documentationAdapterNames(): string[] {
    return [
      ...BUILT_IN_EXTENSION_NAMES['documentation-adapter'],
      ...this.documentationAdapters.map(({ definition }) => definition.name),
    ];
  }

  names(kind: ExtensionKind): string[] {
    const contributed = {
      'documentation-adapter': this.documentationAdapters,
      'evidence-provider': this.evidenceProviders,
      'request-builder': this.requestBuilders,
      'authentication-provider': this.authenticationProviders,
      'acceptance-classifier': this.acceptanceClassifiers,
      'probe-provider': this.probeProviders,
    }[kind] as ReadonlyArray<Registered<{ name: string }>>;
    return [
      ...BUILT_IN_EXTENSION_NAMES[kind],
      ...contributed.map(({ definition }) => definition.name),
    ];
  }

  /** Secret values granted to plugins, for redaction. */
  secretValues(): string[] {
    return this.plugins.flatMap((plugin) => plugin.secretValues);
  }

  /** The plugin that contributed a provider, by provider name. */
  providerPlugin(name: string): PluginIdentity | undefined {
    return this.evidenceProviders.find(
      ({ definition }) => definition.name === name,
    )?.plugin;
  }
}

export const EMPTY_EXTENSION_REGISTRY = new ExtensionRegistry(
  [],
  [],
  [],
  [],
  [],
  [],
  [],
);

function identity(plugin: LoadedPlugin): PluginIdentity {
  return {
    name: plugin.name,
    version: plugin.version,
    apiVersion: plugin.apiVersion,
  };
}

/** Indexes plugin contributions and reports name collisions and contested source kinds. */
export function createExtensionRegistry(plugins: readonly LoadedPlugin[]): {
  registry: ExtensionRegistry;
  issues: ConfigurationIssue[];
} {
  const issues: ConfigurationIssue[] = [];
  const collect = <T extends { name: string }>(
    kind: ExtensionKind,
    select: (plugin: LoadedPlugin) => readonly T[],
  ): Array<Registered<T>> => {
    const registered: Array<Registered<T>> = [];
    for (const plugin of plugins) {
      for (const definition of select(plugin)) {
        const owner = registered.find(
          (entry) => entry.definition.name === definition.name,
        )?.plugin.name;
        if (BUILT_IN_EXTENSION_NAMES[kind].includes(definition.name) || owner) {
          issues.push({
            path: `plugins.${plugin.configIndex}`,
            message: `Plugin "${plugin.name}" ${kind} "${definition.name}" collides with ${owner ? `plugin "${owner}"` : 'a built-in'} of the same name.`,
            suggestion:
              'Give plugin extensions distinct, plugin-specific names',
          });
          continue;
        }
        registered.push({
          definition,
          plugin: identity(plugin),
          timeoutMs: plugin.timeoutMs,
        });
      }
    }
    return registered;
  };
  const evidenceProviders = collect(
    'evidence-provider',
    (plugin) => plugin.contributions.evidenceProviders,
  );
  const claimed = new Map(Object.entries(BUILT_IN_SOURCE_KIND_PROVIDERS));
  for (const { definition, plugin } of evidenceProviders) {
    for (const kind of definition.sourceKinds) {
      const owner = claimed.get(kind);
      if (owner) {
        const index = plugins.find(
          (entry) => entry.name === plugin.name,
        )?.configIndex;
        issues.push({
          path: `plugins.${index}`,
          message: `Plugin "${plugin.name}" provider "${definition.name}" claims source kind "${kind}", which "${owner}" already provides.`,
          suggestion:
            'Use a vendor-specific source kind such as "acme/catalog"',
        });
      } else {
        claimed.set(kind, definition.name);
      }
    }
  }
  const registry = new ExtensionRegistry(
    plugins,
    collect(
      'documentation-adapter',
      (plugin) => plugin.contributions.documentationAdapters,
    ),
    evidenceProviders,
    collect(
      'request-builder',
      (plugin) => plugin.contributions.requestBuilders,
    ),
    collect(
      'authentication-provider',
      (plugin) => plugin.contributions.authenticationProviders,
    ),
    collect(
      'acceptance-classifier',
      (plugin) => plugin.contributions.acceptanceClassifiers,
    ),
    collect('probe-provider', (plugin) => plugin.contributions.probeProviders),
  );
  return { registry, issues };
}
