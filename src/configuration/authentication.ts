import type { ConfigurationIssue } from './model.js';

export const AUTHENTICATION_TYPES = [
  'static',
  'bearer',
  'basic',
  'api-key',
  'cookie',
  'plugin',
] as const;
export type AuthenticationType = (typeof AUTHENTICATION_TYPES)[number];
export type BuiltInAuthenticationType = Exclude<AuthenticationType, 'plugin'>;

export interface BuiltInAuthenticationConfig {
  type: BuiltInAuthenticationType;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  token?: string;
  username?: string;
  password?: string;
  in?: 'header' | 'query';
  name?: string;
  value?: string;
}

export type SecuritySchemeCredentialSource =
  'configured' | BuiltInAuthenticationConfig | { plugin: string };

/**
 * Authentication configuration. Built-in schemes resolve to static headers or query parameters;
 * \`plugin\` names an authentication provider contributed by a configured plugin.
 */
export interface AuthenticationConfig {
  type?: AuthenticationType;
  headers: Record<string, string>;
  query: Record<string, string>;
  token?: string;
  username?: string;
  password?: string;
  in?: 'header' | 'query';
  name?: string;
  value?: string;
  provider?: string;
  /** Associates OpenAPI security-scheme names with credentials used only for matching operations. */
  securitySchemes?: Record<string, SecuritySchemeCredentialSource>;
}

const FIELDS: Record<
  AuthenticationType,
  {
    required: Array<keyof AuthenticationConfig>;
    optional: Array<keyof AuthenticationConfig>;
  }
> = {
  static: { required: [], optional: [] },
  bearer: { required: ['token'], optional: [] },
  basic: { required: ['username', 'password'], optional: [] },
  'api-key': { required: ['in', 'name', 'value'], optional: [] },
  cookie: { required: ['name', 'value'], optional: [] },
  plugin: { required: ['provider'], optional: [] },
};
const SCHEME_FIELDS: Array<keyof AuthenticationConfig> = [
  'token',
  'username',
  'password',
  'in',
  'name',
  'value',
  'provider',
];
function blank(value: string | undefined): boolean {
  return value === undefined || !String(value).trim();
}

function validateSecuritySchemeMappings(
  mappings: Record<string, SecuritySchemeCredentialSource> | undefined,
  providers: readonly string[],
): ConfigurationIssue[] {
  const issues: ConfigurationIssue[] = [];
  for (const [scheme, source] of Object.entries(mappings ?? {})) {
    const at = `auth.securitySchemes.${scheme}`;
    if (source === 'configured') continue;
    if ('plugin' in source) {
      if (!providers.includes(source.plugin))
        issues.push({
          path: `${at}.plugin`,
          message: `Unknown authentication provider "${source.plugin}".`,
          suggestion: providers.length
            ? `Plugin authentication providers: ${providers.join(', ')}`
            : 'Configure the plugin that contributes this provider in "plugins"',
        });
      continue;
    }
    issues.push(
      ...validateAuthenticationConfiguration(source, providers).map(
        (issue) => ({
          ...issue,
          path: issue.path.replace(/^auth/, at),
        }),
      ),
    );
  }
  return issues;
}

/** Checks that the fields present belong to the selected scheme. Values may be empty until interpolation. */
export function validateAuthenticationConfiguration(
  auth: Partial<AuthenticationConfig> | undefined,
  providers: readonly string[],
): ConfigurationIssue[] {
  if (!auth) return [];
  const type = auth.type ?? 'static';
  const fields = FIELDS[type];
  const issues: ConfigurationIssue[] = [];
  for (const field of SCHEME_FIELDS) {
    if (
      auth[field] !== undefined &&
      !fields.required.includes(field) &&
      !fields.optional.includes(field)
    ) {
      issues.push({
        path: `auth.${field}`,
        message: `"${field}" does not apply to authentication type "${type}".`,
      });
    }
  }
  for (const field of fields.required) {
    if (auth[field] === undefined)
      issues.push({
        path: `auth.${field}`,
        message: `Authentication type "${type}" requires "${field}".`,
      });
  }
  if (
    type === 'plugin' &&
    auth.provider !== undefined &&
    !providers.includes(auth.provider)
  ) {
    issues.push({
      path: 'auth.provider',
      message: `Unknown authentication provider "${auth.provider}".`,
      suggestion: providers.length
        ? `Plugin authentication providers: ${providers.join(', ')}`
        : 'Configure the plugin that contributes this provider in "plugins"',
    });
  }
  issues.push(
    ...validateSecuritySchemeMappings(auth.securitySchemes, providers),
  );
  return issues;
}

function setHeader(
  headers: Record<string, string>,
  name: string,
  value: string,
): void {
  for (const key of Object.keys(headers))
    if (key.toLowerCase() === name.toLowerCase()) delete headers[key];
  headers[name] = value;
}

/**
 * Resolves a built-in scheme into the static headers and query parameters every request carries.
 * A scheme whose credential is empty after interpolation is left unset, like an empty static header.
 */
export function resolveAuthentication(
  auth: AuthenticationConfig,
): AuthenticationConfig {
  const headers = { ...(auth.headers ?? {}) };
  const query = { ...(auth.query ?? {}) };
  switch (auth.type) {
    case 'bearer':
      if (!blank(auth.token))
        setHeader(headers, 'authorization', `Bearer ${auth.token}`);
      break;
    case 'basic':
      if (!blank(auth.username) && !blank(auth.password))
        setHeader(
          headers,
          'authorization',
          `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`,
        );
      break;
    case 'api-key':
      if (!blank(auth.value) && auth.name) {
        if (auth.in === 'query') query[auth.name] = auth.value;
        else setHeader(headers, auth.name, auth.value);
      }
      break;
    case 'cookie':
      if (!blank(auth.value) && auth.name)
        setHeader(headers, 'cookie', `${auth.name}=${auth.value}`);
      break;
    default:
      break;
  }
  const securitySchemes:
    Record<string, SecuritySchemeCredentialSource> | undefined =
    auth.securitySchemes
      ? Object.fromEntries(
          Object.entries(auth.securitySchemes).map(([scheme, source]) => [
            scheme,
            source === 'configured' || 'plugin' in source
              ? source
              : (() => {
                  const resolved = resolveAuthentication({
                    ...source,
                    headers: source.headers ?? {},
                    query: source.query ?? {},
                  });
                  return {
                    ...source,
                    headers: resolved.headers,
                    query: resolved.query,
                  };
                })(),
          ]),
        )
      : undefined;
  return { ...auth, headers, query, securitySchemes };
}
