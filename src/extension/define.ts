import { isSemanticVersion } from './version.js';
import {
  PLUGIN_CAPABILITIES,
  type AcceptanceClassifierDefinition,
  type AuthenticationProviderDefinition,
  type DocumentationAdapterDefinition,
  type EvidenceProviderDefinition,
  type ProbeProviderDefinition,
  type RequestBuilderDefinition,
  type ValidatorPlugin,
} from './model.js';

/** Thrown when an extension definition is structurally invalid; raised at definition or load time. */
export class ExtensionDefinitionError extends TypeError {
  constructor(
    readonly extension: string,
    readonly issues: string[],
  ) {
    super(
      `Invalid ${extension}:\n${issues.map((issue) => `- ${issue}`).join('\n')}`,
    );
    this.name = 'ExtensionDefinitionError';
  }
}

export const PLUGIN_NAME_PATTERN =
  /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
export const EXTENSION_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const SOURCE_KIND_PATTERN = /^[a-z0-9-]+\/[A-Za-z0-9._-]+$/;
const SECRET_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

type Definition = Record<string, unknown>;

function record(value: unknown, label: string): Definition {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ExtensionDefinitionError(label, ['definition must be an object']);
  return value as Definition;
}

function named(definition: Definition, issues: string[]): void {
  if (
    typeof definition.name !== 'string' ||
    !EXTENSION_NAME_PATTERN.test(definition.name)
  ) {
    issues.push(
      `name must be a lowercase identifier such as "acme-docs", received ${JSON.stringify(definition.name)}`,
    );
  }
  if (!isSemanticVersion(definition.version))
    issues.push(
      `version must be a semantic version such as "1.0.0", received ${JSON.stringify(definition.version)}`,
    );
}

function functions(
  definition: Definition,
  names: readonly string[],
  issues: string[],
): void {
  for (const name of names)
    if (typeof definition[name] !== 'function')
      issues.push(`${name} must be a function`);
}

function finish<T>(label: string, definition: Definition, issues: string[]): T {
  const name =
    typeof definition.name === 'string' ? ` "${definition.name}"` : '';
  if (issues.length)
    throw new ExtensionDefinitionError(`${label}${name}`, issues);
  return Object.freeze({ ...definition }) as T;
}

export function defineDocumentationAdapter(
  definition: DocumentationAdapterDefinition,
): DocumentationAdapterDefinition {
  const value = record(definition, 'documentation adapter');
  const issues: string[] = [];
  named(value, issues);
  functions(value, ['canHandle', 'extract'], issues);
  return finish('documentation adapter', value, issues);
}

export function defineEvidenceProvider(
  definition: EvidenceProviderDefinition,
): EvidenceProviderDefinition {
  const value = record(definition, 'evidence provider');
  const issues: string[] = [];
  named(value, issues);
  functions(value, ['canHandle', 'extract'], issues);
  const kinds = value.sourceKinds;
  if (
    value.requiresOperationTargets !== undefined &&
    value.requiresOperationTargets !== true
  )
    issues.push('requiresOperationTargets must be true when provided');
  if (!Array.isArray(kinds) || !kinds.length)
    issues.push(
      'sourceKinds must list at least one namespaced source kind such as "vendor/catalog"',
    );
  else
    for (const kind of kinds)
      if (typeof kind !== 'string' || !SOURCE_KIND_PATTERN.test(kind))
        issues.push(
          `source kind ${JSON.stringify(kind)} must look like "vendor/catalog"`,
        );
  return finish(
    'evidence provider',
    {
      ...value,
      sourceKinds: Array.isArray(kinds) ? Object.freeze([...kinds]) : kinds,
    },
    issues,
  );
}

export function defineRequestBuilder(
  definition: RequestBuilderDefinition,
): RequestBuilderDefinition {
  const value = record(definition, 'request builder');
  const issues: string[] = [];
  named(value, issues);
  functions(value, ['canBuild', 'build'], issues);
  return finish('request builder', value, issues);
}

export function defineAuthenticationProvider(
  definition: AuthenticationProviderDefinition,
): AuthenticationProviderDefinition {
  const value = record(definition, 'authentication provider');
  const issues: string[] = [];
  named(value, issues);
  functions(value, ['authenticate'], issues);
  const names = value.credentialNames as Definition | undefined;
  if (names !== undefined) {
    for (const key of ['headers', 'query']) {
      const list = record(names, 'authentication provider credentialNames')[
        key
      ];
      if (
        list !== undefined &&
        (!Array.isArray(list) ||
          list.some((entry) => typeof entry !== 'string' || !entry))
      )
        issues.push(`credentialNames.${key} must be a list of names`);
    }
  }
  if (value.perRequest !== undefined && typeof value.perRequest !== 'boolean')
    issues.push('perRequest must be a boolean');
  return finish('authentication provider', value, issues);
}

export function defineAcceptanceClassifier(
  definition: AcceptanceClassifierDefinition,
): AcceptanceClassifierDefinition {
  const value = record(definition, 'acceptance classifier');
  const issues: string[] = [];
  named(value, issues);
  functions(value, ['classify'], issues);
  return finish('acceptance classifier', value, issues);
}

export function defineProbeProvider(
  definition: ProbeProviderDefinition,
): ProbeProviderDefinition {
  const value = record(definition, 'probe provider');
  const issues: string[] = [];
  named(value, issues);
  functions(value, ['generate'], issues);
  if (
    value.maxProbes !== undefined &&
    (!Number.isInteger(value.maxProbes) || Number(value.maxProbes) < 1)
  )
    issues.push('maxProbes must be a positive integer');
  return finish('probe provider', value, issues);
}

export function definePlugin(definition: ValidatorPlugin): ValidatorPlugin {
  const value = record(definition, 'plugin');
  const issues: string[] = [];
  if (typeof value.name !== 'string' || !PLUGIN_NAME_PATTERN.test(value.name)) {
    issues.push(
      `name must be a lowercase package-style name such as "acme-validator-plugin", received ${JSON.stringify(value.name)}`,
    );
  }
  if (!isSemanticVersion(value.version))
    issues.push(
      `version must be a semantic version such as "1.0.0", received ${JSON.stringify(value.version)}`,
    );
  if (typeof value.apiVersion !== 'string' || !value.apiVersion)
    issues.push(
      'apiVersion must name the extension API version the plugin was built against, such as "1.0"',
    );
  const provides = value.provides;
  if (!Array.isArray(provides) || !provides.length)
    issues.push(
      `provides must list at least one capability: ${PLUGIN_CAPABILITIES.join(', ')}`,
    );
  else {
    for (const capability of provides) {
      if (!PLUGIN_CAPABILITIES.includes(capability))
        issues.push(
          `unknown capability ${JSON.stringify(capability)}; supported: ${PLUGIN_CAPABILITIES.join(', ')}`,
        );
    }
    if (new Set(provides).size !== provides.length)
      issues.push('provides must not repeat a capability');
  }
  if (value.requires !== undefined) {
    const requires = value.requires as Definition;
    if (!requires || typeof requires !== 'object' || Array.isArray(requires))
      issues.push('requires must be an object');
    else {
      if (
        requires.network !== undefined &&
        typeof requires.network !== 'boolean'
      )
        issues.push('requires.network must be a boolean');
      const secrets = requires.secrets;
      if (
        secrets !== undefined &&
        (!Array.isArray(secrets) ||
          secrets.some(
            (name) =>
              typeof name !== 'string' || !SECRET_NAME_PATTERN.test(name),
          ))
      ) {
        issues.push(
          'requires.secrets must list secret names such as "ACME_TOKEN"',
        );
      }
      const unknown = Object.keys(requires).filter(
        (key) => !['network', 'secrets'].includes(key),
      );
      if (unknown.length)
        issues.push(`requires has unknown fields: ${unknown.join(', ')}`);
    }
  }
  if (
    value.configSchema !== undefined &&
    (!value.configSchema ||
      typeof value.configSchema !== 'object' ||
      Array.isArray(value.configSchema))
  ) {
    issues.push('configSchema must be a JSON Schema object');
  }
  functions(value, ['setup'], issues);
  const name = typeof value.name === 'string' ? ` "${value.name}"` : '';
  if (issues.length)
    throw new ExtensionDefinitionError(`plugin${name}`, issues);
  return Object.freeze({
    ...value,
    provides: Object.freeze([...(provides as string[])]),
  }) as unknown as ValidatorPlugin;
}
