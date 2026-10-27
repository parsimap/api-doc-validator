import type { JsonValue } from '../types.js';

/**
 * The one evidence value every source records for a credential parameter's example. It is an
 * unresolved placeholder, so a request built from it is blocked until a credential is configured.
 */
export const CREDENTIAL_EXAMPLE = '{{credential}}';

const SENSITIVE_NAME = /(?:^|[-_])(?:api[-_]?key|key|authorization|token|secret|password|credential)(?:$|[-_])/i;
const CREDENTIAL_PLACEHOLDER = /^(?:YOUR[_ -]?(?:API[_ -]?)?(?:KEY|TOKEN)|{{[^}]+}}|\$\{[^}]+}|<[^>]*(?:token|key|credential)[^>]*>)$/i;

export function isCredentialParameterName(name: string): boolean {
  return SENSITIVE_NAME.test(name);
}

/**
 * Sources describe credentials differently (`YOUR_API_KEY`, `{{apiKey}}`, a real key). None of
 * these is a contract fact, so they share one representation before reconciliation: placeholders
 * no longer conflict with each other, and no secret value is recorded as evidence.
 */
export function credentialSafeExample(name: string, value: JsonValue | undefined): JsonValue | undefined {
  if (value === undefined) return value;
  if (isCredentialParameterName(name) || (typeof value === 'string' && CREDENTIAL_PLACEHOLDER.test(value.trim()))) return CREDENTIAL_EXAMPLE;
  return value;
}
