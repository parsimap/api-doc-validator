import type { ExtractionResult } from '../evidence/model.js';
import { formatIssues, validateProviderResult } from '../extension/validate.js';
import {
  MEMBER_OF_RELATION,
  type ConfiguredSourceReference,
} from './configured.js';
import type {
  Confidence,
  DocumentationAdapter,
  EvidenceProvider,
} from './contracts.js';
import type {
  DocumentationAdapterDefinition,
  EvidenceProviderDefinition,
} from '../extension/model.js';
import {
  PluginExtensionError,
  invalidOutput,
  invokePlugin,
  invokePluginAsync,
  type PluginDiagnostics,
} from '../extension/diagnostics.js';
import { DEFAULT_PLUGIN_TIMEOUT_MS } from '../extension/diagnostics.js';
import type { PluginIdentity } from '../plugins/load.js';
import type { ExtensionKind, Registered } from '../plugins/registry.js';

function frozenCopy<T>(value: T): T {
  const copy = structuredClone(value);
  const freeze = (entry: unknown): void => {
    if (entry && typeof entry === 'object') {
      for (const child of Object.values(entry)) freeze(child);
      Object.freeze(entry);
    }
  };
  freeze(copy);
  return copy;
}

async function withTimeout<T>(
  timeoutMs: number,
  operation: () => T | Promise<T>,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const pending = Promise.resolve().then(operation);
  // The timed-out hook keeps running in-process. Handle a later rejection after the race has settled.
  void pending.catch((): void => {});
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`extract timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([pending, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function confidenceIssue(value: unknown): string | undefined {
  if (typeof value === 'boolean') return undefined;
  const confidence = value as Confidence;
  if (
    !confidence ||
    typeof confidence !== 'object' ||
    typeof confidence.score !== 'number' ||
    !(confidence.score >= 0 && confidence.score <= 1) ||
    typeof confidence.reason !== 'string'
  ) {
    return 'canHandle must return a boolean or { score: 0..1, reason }';
  }
  return undefined;
}

/**
 * A plugin's compatibility check runs with failure isolation: a throwing or malformed check counts
 * as "cannot handle" and is recorded, so one plugin never stops handler selection.
 */
function guardedCanHandle(
  plugin: PluginIdentity,
  extension: { kind: ExtensionKind; name: string },
  diagnostics: PluginDiagnostics | undefined,
  check: () => boolean | Confidence,
  context: { configuredSourceId?: string; locator?: string },
): boolean | Confidence {
  try {
    const value = invokePlugin(plugin, extension, 'canHandle', check);
    const issue = confidenceIssue(value);
    if (issue) throw invalidOutput(plugin, extension, 'canHandle', issue);
    return value;
  } catch (error) {
    if (!(error instanceof PluginExtensionError)) throw error;
    diagnostics?.record(
      error,
      'The extension was skipped for this input.',
      context,
    );
    return false;
  }
}

function requireConfiguredLineage(
  result: ExtractionResult,
  configuredSource: ConfiguredSourceReference | undefined,
): string | undefined {
  if (!configuredSource) return undefined;
  const member = result.source.lineage?.some(
    (entry) =>
      entry.relation === MEMBER_OF_RELATION &&
      entry.sourceId === configuredSource.id,
  );
  return member
    ? undefined
    : `source.lineage: must include member-of "${configuredSource.id}"; build the source with createSourceDescriptor({ configuredSource })`;
}

function stamp<T extends ExtractionResult>(
  result: T,
  plugin: PluginIdentity,
): T {
  return {
    ...result,
    source: {
      ...result.source,
      plugin: {
        name: plugin.name,
        version: plugin.version,
        apiVersion: plugin.apiVersion,
      },
    },
  };
}

/** Wraps a plugin documentation adapter so its input is read-only and its output is validated and attributed. */
export function guardedDocumentationAdapter(
  entry: Registered<DocumentationAdapterDefinition>,
  diagnostics?: PluginDiagnostics,
): DocumentationAdapter {
  const { definition, plugin } = entry;
  const timeoutMs = entry.timeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS;
  const extension = {
    kind: 'documentation-adapter' as const,
    name: definition.name,
  };
  return {
    name: definition.name,
    version: definition.version,
    canHandle(page) {
      return guardedCanHandle(
        plugin,
        extension,
        diagnostics,
        () => definition.canHandle(frozenCopy(page)),
        { locator: page.url },
      );
    },
    async extract(page, context) {
      const result = await invokePluginAsync(plugin, extension, 'extract', () =>
        withTimeout(timeoutMs, () =>
          definition.extract(frozenCopy(page), frozenCopy(context)),
        ),
      );
      const issues = validateProviderResult(result, {
        provider: context.provider,
        adapter: definition.name,
        kind: 'documentation/html',
      });
      const invalid = issues.length
        ? formatIssues(issues)
        : requireConfiguredLineage(result, context.configuredSource);
      if (invalid) throw invalidOutput(plugin, extension, 'extract', invalid);
      return stamp(structuredClone(result), plugin);
    },
  };
}

/**
 * Wraps a plugin evidence provider. It only ever sees inputs of the source kinds it declared, so a
 * plugin cannot claim built-in inputs by outranking built-in providers.
 */
export function guardedEvidenceProvider(
  entry: Registered<EvidenceProviderDefinition>,
  diagnostics?: PluginDiagnostics,
): EvidenceProvider {
  const { definition, plugin } = entry;
  const timeoutMs = entry.timeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS;
  const extension = {
    kind: 'evidence-provider' as const,
    name: definition.name,
  };
  return {
    name: definition.name,
    version: definition.version,
    requiresOperationTargets: definition.requiresOperationTargets,
    canHandle(input) {
      if (
        !definition.sourceKinds.includes(input.kind) ||
        !input.document ||
        (definition.requiresOperationTargets && !input.operationTargets)
      )
        return false;
      return guardedCanHandle(
        plugin,
        extension,
        diagnostics,
        () => definition.canHandle(frozenCopy(input)),
        {
          configuredSourceId: input.configuredSource?.id,
          locator: input.document.locator,
        },
      );
    },
    async extract(input, context) {
      const result = await invokePluginAsync(plugin, extension, 'extract', () =>
        withTimeout(timeoutMs, () =>
          definition.extract(frozenCopy(input), frozenCopy(context)),
        ),
      );
      const issues = validateProviderResult(result, {
        provider: { name: definition.name, version: definition.version },
        kind: input.kind,
      });
      const invalid = issues.length
        ? formatIssues(issues)
        : requireConfiguredLineage(result, input.configuredSource);
      if (invalid) throw invalidOutput(plugin, extension, 'extract', invalid);
      if (
        definition.requiresOperationTargets &&
        result.operationCandidates.length
      )
        throw invalidOutput(
          plugin,
          extension,
          'extract',
          'operation-target providers must contribute evidence without operation candidates',
        );
      if (
        result.runtimeSecrets !== undefined &&
        (!definition.requiresOperationTargets ||
          !Array.isArray(result.runtimeSecrets) ||
          result.runtimeSecrets.some(
            (value) => typeof value !== 'string' || value.length === 0,
          ))
      )
        throw invalidOutput(
          plugin,
          extension,
          'extract',
          'runtimeSecrets must contain non-empty strings and requires requiresOperationTargets',
        );
      return stamp(structuredClone(result), plugin);
    },
  };
}
