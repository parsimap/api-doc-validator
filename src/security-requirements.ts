import type {
  AuthenticationConfig,
  BuiltInAuthenticationConfig,
  SecuritySchemeCredentialSource,
} from './configuration/authentication.js';
import { configuredCredentialLocations } from './evidence/credentials.js';
import type { CredentialNames } from './plugins/requests.js';
import type { DocumentationContract, SecurityRequirement } from './types.js';

export interface SecurityMappingResolution {
  scheme: string;
  source: 'explicit' | 'inferred';
  credentialSource: string;
}

export interface OperationSecurityResolution {
  status: 'not-required' | 'satisfied' | 'unsatisfied' | 'negative-probe';
  schemes: string[];
  mappings: SecurityMappingResolution[];
  /** Resolved static credentials to materialize for this operation. Never serialized. */
  authentication: AuthenticationConfig;
  /** Plugin providers to apply in order after materialization. Never serialized. */
  pluginProviders: string[];
}

export interface SecurityProviderInventory {
  names: ReadonlySet<string>;
  credentialNames: ReadonlyMap<string, CredentialNames>;
}

interface RequirementResolution {
  mapping: SecurityMappingResolution;
  authentication?: BuiltInAuthenticationConfig;
  pluginProvider?: string;
}

type SecurityConfig = { auth: AuthenticationConfig };

const EMPTY_AUTH: AuthenticationConfig = { headers: {}, query: {} };

function hasCredential(auth: {
  headers?: Record<string, string>;
  query?: Record<string, string>;
  type?: string;
  provider?: string;
}): boolean {
  return (
    Object.keys(auth.headers ?? {}).length > 0 ||
    Object.keys(auth.query ?? {}).length > 0 ||
    (auth.type === 'plugin' && Boolean(auth.provider))
  );
}

function matchesInferredLocation(
  requirement: SecurityRequirement,
  auth: AuthenticationConfig,
  pluginNames: CredentialNames,
): boolean {
  const locations = configuredCredentialLocations(auth, pluginNames);
  if (
    requirement.type === 'apiKey' &&
    requirement.name &&
    (requirement.in === 'header' || requirement.in === 'query')
  ) {
    const names =
      requirement.in === 'query' ? locations.query : locations.headers;
    return names.includes(requirement.name.toLowerCase());
  }
  if (
    requirement.type === 'http' &&
    (requirement.httpScheme === 'bearer' || requirement.httpScheme === 'basic')
  )
    return locations.headers.includes('authorization');
  return false;
}

function configuredResolution(
  requirement: SecurityRequirement,
  auth: AuthenticationConfig,
  providers: SecurityProviderInventory,
  source: 'explicit' | 'inferred',
): RequirementResolution | undefined {
  if (!hasCredential(auth)) return undefined;
  const pluginProvider =
    auth.type === 'plugin' &&
    auth.provider &&
    providers.names.has(auth.provider)
      ? auth.provider
      : undefined;
  if (auth.type === 'plugin' && !pluginProvider) return undefined;
  return {
    mapping: {
      scheme: requirement.scheme,
      source,
      credentialSource: 'configured',
    },
    pluginProvider,
  };
}

function explicitResolution(
  requirement: SecurityRequirement,
  source: SecuritySchemeCredentialSource,
  config: SecurityConfig,
  providers: SecurityProviderInventory,
): RequirementResolution | undefined {
  if (source === 'configured')
    return configuredResolution(
      requirement,
      config.auth,
      providers,
      'explicit',
    );
  if ('plugin' in source) {
    if (!providers.names.has(source.plugin)) return undefined;
    return {
      mapping: {
        scheme: requirement.scheme,
        source: 'explicit',
        credentialSource: `plugin:${source.plugin}`,
      },
      pluginProvider: source.plugin,
    };
  }
  if (!hasCredential(source)) return undefined;
  return {
    mapping: {
      scheme: requirement.scheme,
      source: 'explicit',
      credentialSource: `built-in:${source.type}`,
    },
    authentication: source,
  };
}

function requirementResolution(
  requirement: SecurityRequirement,
  contract: DocumentationContract,
  config: SecurityConfig,
  providers: SecurityProviderInventory,
): RequirementResolution | undefined {
  const explicit = config.auth.securitySchemes?.[requirement.scheme];
  if (explicit)
    return explicitResolution(requirement, explicit, config, providers);
  if (contract.source?.securitySchemeCount !== 1) return undefined;
  const pluginNames =
    config.auth.type === 'plugin' && config.auth.provider
      ? (providers.credentialNames.get(config.auth.provider) ?? {
          headers: [],
          query: [],
        })
      : { headers: [], query: [] };
  if (!matchesInferredLocation(requirement, config.auth, pluginNames))
    return undefined;
  return configuredResolution(requirement, config.auth, providers, 'inferred');
}

function combineAuthentication(
  configured: AuthenticationConfig,
  additions: readonly BuiltInAuthenticationConfig[],
): AuthenticationConfig {
  const headers = { ...configured.headers };
  const query = { ...configured.query };
  for (const addition of additions) {
    Object.assign(headers, addition.headers);
    Object.assign(query, addition.query);
  }
  return { ...configured, headers, query };
}

/** Resolves OpenAPI OR alternatives and AND requirements into operation-specific credentials. */
export function resolveOperationSecurity(
  contract: DocumentationContract,
  config: SecurityConfig,
  providers: SecurityProviderInventory = {
    names: new Set(),
    credentialNames: new Map(),
  },
): OperationSecurityResolution {
  const requirements = contract.security;
  const basePlugins =
    config.auth.type === 'plugin' &&
    config.auth.provider &&
    providers.names.has(config.auth.provider)
      ? [config.auth.provider]
      : [];
  if (
    !requirements?.length ||
    requirements.some((alternative) => !alternative.length)
  )
    return {
      status: 'not-required',
      schemes: [],
      mappings: [],
      authentication: config.auth,
      pluginProviders: basePlugins,
    };

  const schemes = [
    ...new Set(requirements.flat().map((requirement) => requirement.scheme)),
  ].sort();
  for (const alternative of requirements) {
    const resolved = alternative.map((requirement) =>
      requirementResolution(requirement, contract, config, providers),
    );
    if (resolved.some((item) => !item)) continue;
    const selected = resolved as RequirementResolution[];
    const usesConfigured = selected.some(
      (item) => item.mapping.credentialSource === 'configured',
    );
    return {
      status: 'satisfied',
      schemes,
      mappings: selected.map((item) => item.mapping),
      authentication: combineAuthentication(
        usesConfigured ? config.auth : EMPTY_AUTH,
        selected.flatMap((item) =>
          item.authentication ? [item.authentication] : [],
        ),
      ),
      pluginProviders: [
        ...new Set([
          ...(usesConfigured ? basePlugins : []),
          ...selected.flatMap((item) =>
            item.pluginProvider ? [item.pluginProvider] : [],
          ),
        ]),
      ],
    };
  }
  return {
    status: 'unsatisfied',
    schemes,
    mappings: [],
    authentication: EMPTY_AUTH,
    pluginProviders: [],
  };
}

export function negativeSecurityProbe(
  resolution: OperationSecurityResolution,
): OperationSecurityResolution {
  return {
    ...resolution,
    status: 'negative-probe',
    authentication: EMPTY_AUTH,
    pluginProviders: [],
  };
}
