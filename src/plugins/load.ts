import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import type { ConfigurationIssue } from '../configuration/model.js';
import {
  ExtensionDefinitionError,
  defineAcceptanceClassifier,
  defineAuthenticationProvider,
  defineDocumentationAdapter,
  defineEvidenceProvider,
  definePlugin,
  defineProbeProvider,
  defineRequestBuilder,
} from '../extension/define.js';
import type {
  PluginCapability,
  PluginContributions,
  ValidatorPlugin,
} from '../extension/model.js';
import {
  EXTENSION_API_VERSION,
  checkApiCompatibility,
} from '../extension/version.js';
import type { JsonValue } from '../types.js';
import { fileStatus, fileStatusMessage } from '../file-status.js';

export const DEFAULT_PLUGIN_TIMEOUT_MS = 30_000;

/** One `plugins[]` configuration entry. Loading a plugin always requires one. */
export interface PluginConfig {
  /** Local path to an ES module whose default (or `plugin`) export is a plugin. */
  module: string;
  options?: Record<string, JsonValue>;
  /** Required when the plugin declares `requires.network`. */
  allowNetwork?: boolean;
  /** Values for the secret names the plugin declares; usually `${ENV_VAR}` references. */
  secrets?: Record<string, string>;
  /** Maximum time for each asynchronous extraction hook contributed by this plugin. */
  timeoutMs?: number;
}

export interface PluginIdentity {
  name: string;
  version: string;
  apiVersion: string;
}

export interface LoadedPlugin extends PluginIdentity {
  /** Module path as written in configuration. */
  module: string;
  /** Position of the plugin's entry in `plugins[]`, for configuration issue paths. */
  configIndex: number;
  provides: PluginCapability[];
  requires: { network: boolean; secrets: string[] };
  contributions: Required<PluginContributions>;
  /** Secret values granted to the plugin, kept only for redaction. */
  secretValues: string[];
  /** Maximum time for each asynchronous extraction hook. */
  timeoutMs: number;
}

const CONTRIBUTIONS: ReadonlyArray<{
  key: keyof PluginContributions;
  capability: PluginCapability;
  define: (definition: never) => unknown;
}> = [
  {
    key: 'documentationAdapters',
    capability: 'documentation-adapter',
    define: defineDocumentationAdapter,
  },
  {
    key: 'evidenceProviders',
    capability: 'evidence-provider',
    define: defineEvidenceProvider,
  },
  {
    key: 'requestBuilders',
    capability: 'request-builder',
    define: defineRequestBuilder,
  },
  {
    key: 'authenticationProviders',
    capability: 'authentication-provider',
    define: defineAuthenticationProvider,
  },
  {
    key: 'acceptanceClassifiers',
    capability: 'acceptance-classifier',
    define: defineAcceptanceClassifier,
  },
  {
    key: 'probeProviders',
    capability: 'probe-provider',
    define: defineProbeProvider,
  },
];

/**
 * Plugins are executable code with the validator's privileges, so only explicit local files are
 * loaded. URLs, `data:` modules, and package names are refused rather than resolved.
 */
export function pluginModuleIssue(specifier: string): string | undefined {
  if (/^[a-z][a-z0-9+.-]+:/i.test(specifier))
    return 'Plugins are loaded only from local files; URL and data: modules are never downloaded or executed';
  if (!path.isAbsolute(specifier) && !/^\.\.?[\\/]/.test(specifier)) {
    return 'Plugin modules must be a relative (./ or ../) or absolute file path; package names are not resolved implicitly';
  }
  return undefined;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) deepFreeze(entry);
    Object.freeze(value);
  }
  return value;
}

function schemaMessages(errors: ErrorObject[] | null | undefined): string {
  return (errors ?? [])
    .map(
      (error) =>
        `${error.instancePath || '/'} ${error.message ?? 'is invalid'}`,
    )
    .join('; ');
}

function failure(error: unknown): string {
  if (error instanceof ExtensionDefinitionError) return error.issues.join('; ');
  return error instanceof Error ? error.message : String(error);
}

async function importPlugin(file: string): Promise<unknown> {
  const module = (await import(pathToFileURL(file).href)) as {
    default?: unknown;
    plugin?: unknown;
  };
  return module.default ?? module.plugin;
}

function validateContributions(
  plugin: ValidatorPlugin,
  contributions: unknown,
  at: string,
  issues: ConfigurationIssue[],
): Required<PluginContributions> | undefined {
  if (
    !contributions ||
    typeof contributions !== 'object' ||
    Array.isArray(contributions)
  ) {
    issues.push({
      path: at,
      message: `Plugin "${plugin.name}" setup must return an object of contributions.`,
    });
    return undefined;
  }
  const record = contributions as Record<string, unknown>;
  const unknown = Object.keys(record).filter(
    (key) => !CONTRIBUTIONS.some((entry) => entry.key === key),
  );
  if (unknown.length)
    issues.push({
      path: at,
      message: `Plugin "${plugin.name}" returned unknown contribution fields: ${unknown.join(', ')}.`,
    });
  const output: Partial<Record<keyof PluginContributions, unknown[]>> = {};
  const before = issues.length;
  for (const { key, capability, define } of CONTRIBUTIONS) {
    const list = record[key];
    if (list !== undefined && !Array.isArray(list)) {
      issues.push({
        path: at,
        message: `Plugin "${plugin.name}" ${key} must be an array.`,
      });
      continue;
    }
    const definitions = (list ?? []) as unknown[];
    if (definitions.length && !plugin.provides.includes(capability)) {
      issues.push({
        path: at,
        message: `Plugin "${plugin.name}" contributes ${key} but does not declare the "${capability}" capability.`,
        suggestion: `Add "${capability}" to provides`,
      });
    }
    if (!definitions.length && plugin.provides.includes(capability)) {
      issues.push({
        path: at,
        message: `Plugin "${plugin.name}" declares the "${capability}" capability but contributes no ${key}.`,
      });
    }
    output[key] = definitions.flatMap((definition) => {
      try {
        return [define(definition as never)];
      } catch (error) {
        issues.push({
          path: at,
          message: `Plugin "${plugin.name}" contributes an invalid ${capability}: ${failure(error)}`,
        });
        return [];
      }
    });
  }
  return issues.length === before
    ? (output as Required<PluginContributions>)
    : undefined;
}

/**
 * Loads configured plugins and checks compatibility, options, network and secret grants, and
 * contributions. Every problem is a configuration issue, reported before any acquisition.
 */
export async function loadPlugins(
  entries: readonly PluginConfig[] = [],
): Promise<{ plugins: LoadedPlugin[]; issues: ConfigurationIssue[] }> {
  const issues: ConfigurationIssue[] = [];
  const plugins: LoadedPlugin[] = [];
  const names = new Set<string>();
  const ajv = new Ajv2020({
    allErrors: true,
    strict: false,
    allowUnionTypes: true,
  });
  for (const [index, entry] of entries.entries()) {
    const at = `plugins.${index}`;
    const moduleIssue = pluginModuleIssue(entry.module);
    if (moduleIssue) {
      issues.push({
        path: `${at}.module`,
        message: moduleIssue,
        suggestion:
          'Reference the plugin entry file, for example "./plugins/acme/index.js"',
      });
      continue;
    }
    const file = path.resolve(entry.module);
    const status = await fileStatus(file);
    if (status.kind !== 'file') {
      issues.push({
        path: `${at}.module`,
        message: `Plugin module ${fileStatusMessage(status)}: ${entry.module}`,
      });
      continue;
    }

    let plugin: ValidatorPlugin;
    try {
      plugin = definePlugin((await importPlugin(file)) as ValidatorPlugin);
    } catch (error) {
      issues.push({
        path: `${at}.module`,
        message:
          error instanceof ExtensionDefinitionError
            ? `Module ${entry.module} does not export a valid plugin: ${failure(error)}`
            : `Plugin module ${entry.module} could not be loaded: ${failure(error)}`,
        suggestion:
          error instanceof ExtensionDefinitionError
            ? 'Export the result of definePlugin() as the default export'
            : undefined,
      });
      continue;
    }
    const label = `Plugin "${plugin.name}"`;
    const compatibility = checkApiCompatibility(plugin.apiVersion);
    if (compatibility.compatible === false) {
      issues.push({
        path: `${at}.module`,
        message: `${label} ${plugin.version} is incompatible: ${compatibility.reason}.`,
        suggestion: compatibility.suggestion,
      });
      continue;
    }
    if (names.has(plugin.name)) {
      issues.push({
        path: `${at}.module`,
        message: `${label} is configured more than once.`,
      });
      continue;
    }
    names.add(plugin.name);

    const before = issues.length;
    const options = structuredClone(entry.options ?? {});
    if (plugin.configSchema) {
      try {
        const validate = ajv.compile(plugin.configSchema);
        if (!validate(options))
          issues.push({
            path: `${at}.options`,
            message: `${label} options are invalid: ${schemaMessages(validate.errors)}`,
          });
      } catch (error) {
        issues.push({
          path: `${at}.module`,
          message: `${label} declares an invalid configSchema: ${failure(error)}`,
        });
      }
    } else if (Object.keys(options).length) {
      issues.push({
        path: `${at}.options`,
        message: `${label} does not accept options.`,
      });
    }

    const requires = {
      network: plugin.requires?.network === true,
      secrets: [...(plugin.requires?.secrets ?? [])],
    };
    if (requires.network && entry.allowNetwork !== true) {
      issues.push({
        path: `${at}.allowNetwork`,
        message: `${label} performs its own network requests and must be allowed explicitly.`,
        suggestion:
          'Set "allowNetwork": true on this plugin entry after reviewing the plugin',
      });
    }
    const granted = entry.secrets ?? {};
    for (const name of requires.secrets) {
      if (!granted[name]?.trim())
        issues.push({
          path: `${at}.secrets.${name}`,
          message: `${label} requires secret "${name}", which is not set.`,
          suggestion: `Set "secrets": { "${name}": "\${${name}}" } and provide the environment variable`,
        });
    }
    for (const name of Object.keys(granted)) {
      if (!requires.secrets.includes(name))
        issues.push({
          path: `${at}.secrets.${name}`,
          message: `${label} does not declare secret "${name}"; undeclared secrets are never passed to plugins.`,
        });
    }
    if (issues.length > before) continue;

    const secrets = Object.fromEntries(
      requires.secrets.map((name) => [name, granted[name]]),
    );
    let contributions: unknown;
    try {
      contributions = await plugin.setup({
        apiVersion: EXTENSION_API_VERSION,
        options: deepFreeze(options),
        secrets: Object.freeze(secrets),
      });
    } catch (error) {
      issues.push({
        path: at,
        message: `${label} setup failed: ${failure(error)}`,
      });
      continue;
    }
    const validated = validateContributions(plugin, contributions, at, issues);
    if (!validated) continue;
    plugins.push({
      name: plugin.name,
      version: plugin.version,
      apiVersion: plugin.apiVersion,
      module: entry.module,
      configIndex: index,
      provides: [...plugin.provides],
      requires,
      contributions: validated,
      secretValues: Object.values(secrets),
      timeoutMs: entry.timeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS,
    });
  }
  return { plugins, issues };
}
