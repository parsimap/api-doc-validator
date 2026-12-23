import type { JsonValue } from '../types.js';
import { isCredentialPlaceholder } from '../sensitive-names.js';

/**
 * The one evidence value every source records for a credential parameter's example. It is an
 * unresolved placeholder, so a request built from it is blocked until a credential is configured.
 */
export const CREDENTIAL_EXAMPLE = '{{credential}}';

const SENSITIVE_NAME =
  /(?:^|[-_])(?:api[-_]?key|key|authorization|token|secret|password|credential)(?:$|[-_])/i;

export function isCredentialParameterName(name: string): boolean {
  return SENSITIVE_NAME.test(name);
}

/** Names of the request locations that carry a credential, compared case-insensitively. */
export interface CredentialLocations {
  query: string[];
  headers: string[];
}

/**
 * The query parameters and headers the run's authentication writes. A value found at one of these
 * locations in any source is a credential, whatever the parameter is called.
 */
export function configuredCredentialLocations(
  auth:
    | {
        headers?: Record<string, string>;
        query?: Record<string, string>;
        type?: string;
        in?: string;
        name?: string;
      }
    | undefined,
  pluginNames: { headers?: readonly string[]; query?: readonly string[] } = {},
): CredentialLocations {
  const query = [
    ...Object.keys(auth?.query ?? {}),
    ...(pluginNames.query ?? []),
  ];
  const headers = [
    ...Object.keys(auth?.headers ?? {}),
    ...(pluginNames.headers ?? []),
  ];
  // An api-key whose value is still empty is not resolved into auth.query/headers, but its location is known.
  if (auth?.type === 'api-key' && auth.name)
    (auth.in === 'query' ? query : headers).push(auth.name);
  if (auth?.type === 'bearer' || auth?.type === 'basic')
    headers.push('authorization');
  if (auth?.type === 'cookie') headers.push('cookie');
  return {
    query: [...new Set(query.map((name) => name.toLowerCase()))],
    headers: [...new Set(headers.map((name) => name.toLowerCase()))],
  };
}

export function isCredentialLocation(
  locations: CredentialLocations | undefined,
  location: 'query' | 'header',
  name: string,
): boolean {
  const names = location === 'query' ? locations?.query : locations?.headers;
  return (
    isCredentialParameterName(name) ||
    Boolean(names?.includes(name.toLowerCase()))
  );
}

/**
 * Sources describe credentials differently (`YOUR_API_KEY`, `{{apiKey}}`, a real key). None of
 * these is a contract fact, so they share one representation before reconciliation: placeholders
 * no longer conflict with each other, and no secret value is recorded as evidence.
 */
export function credentialSafeExample(
  name: string,
  value: JsonValue | undefined,
): JsonValue | undefined {
  if (value === undefined) return value;
  if (
    isCredentialParameterName(name) ||
    (typeof value === 'string' && isCredentialPlaceholder(value))
  )
    return CREDENTIAL_EXAMPLE;
  return value;
}
