import { ExtensionDefinitionError } from './define.js';
import type { PluginIdentity } from '../plugins/load.js';
import type { ExtensionKind } from '../plugins/registry.js';

export const DEFAULT_PLUGIN_TIMEOUT_MS = 30_000;

export type PluginDiagnosticCode =
  | 'PLUGIN_EXTENSION_FAILED'
  | 'PLUGIN_OUTPUT_INVALID'
  | 'PLUGIN_EXTENSION_AMBIGUOUS';

/** A recoverable plugin failure: what failed, what it affected, and how the run recovered. */
export interface PluginDiagnostic {
  code: PluginDiagnosticCode;
  severity: 'warning';
  plugin: { name: string; version: string };
  extension: { kind: ExtensionKind; name: string };
  /** The plugin operation that failed, such as `extract` or `classify`. */
  operation: string;
  message: string;
  /** What the core did instead. */
  recovery: string;
  operationId?: string;
  configuredSourceId?: string;
  locator?: string;
}

/** Raised by guarded extensions; carries the diagnostic so callers can recover and record it. */
export class PluginExtensionError extends Error {
  constructor(readonly diagnostic: Omit<PluginDiagnostic, 'recovery'>) {
    super(
      `Plugin "${diagnostic.plugin.name}" ${diagnostic.extension.kind} "${diagnostic.extension.name}" ${diagnostic.operation} failed: ${diagnostic.message}`,
    );
    this.name = 'PluginExtensionError';
  }
}

export function failureMessage(error: unknown): string {
  if (error instanceof ExtensionDefinitionError) return error.issues.join('; ');
  return error instanceof Error ? error.message : String(error);
}

/** Collects plugin diagnostics for one run, in the order they occurred. */
export class PluginDiagnostics {
  private readonly entries: PluginDiagnostic[] = [];

  record(
    error: PluginExtensionError,
    recovery: string,
    context: Pick<
      PluginDiagnostic,
      'operationId' | 'configuredSourceId' | 'locator'
    > = {},
  ): PluginDiagnostic {
    const diagnostic: PluginDiagnostic = {
      ...error.diagnostic,
      ...Object.fromEntries(
        Object.entries(context).filter(([, value]) => value !== undefined),
      ),
      recovery,
    };
    this.entries.push(diagnostic);
    return diagnostic;
  }

  list(): PluginDiagnostic[] {
    return this.entries.map((entry) => structuredClone(entry));
  }

  forOperation(operationId: string): PluginDiagnostic[] {
    return this.list().filter((entry) => entry.operationId === operationId);
  }
}

/** Runs one plugin call and converts exceptions into a `PluginExtensionError`. */
export function invokePlugin<T>(
  plugin: PluginIdentity,
  extension: { kind: ExtensionKind; name: string },
  operation: string,
  call: () => T,
): T {
  try {
    return call();
  } catch (error) {
    if (error instanceof PluginExtensionError) throw error;
    throw new PluginExtensionError({
      code: 'PLUGIN_EXTENSION_FAILED',
      severity: 'warning',
      plugin: { name: plugin.name, version: plugin.version },
      extension,
      operation,
      message: failureMessage(error),
    });
  }
}

export async function invokePluginAsync<T>(
  plugin: PluginIdentity,
  extension: { kind: ExtensionKind; name: string },
  operation: string,
  call: () => T | Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof PluginExtensionError) throw error;
    throw new PluginExtensionError({
      code: 'PLUGIN_EXTENSION_FAILED',
      severity: 'warning',
      plugin: { name: plugin.name, version: plugin.version },
      extension,
      operation,
      message: failureMessage(error),
    });
  }
}

export function invalidOutput(
  plugin: PluginIdentity,
  extension: { kind: ExtensionKind; name: string },
  operation: string,
  message: string,
): PluginExtensionError {
  return new PluginExtensionError({
    code: 'PLUGIN_OUTPUT_INVALID',
    severity: 'warning',
    plugin: { name: plugin.name, version: plugin.version },
    extension,
    operation,
    message,
  });
}
