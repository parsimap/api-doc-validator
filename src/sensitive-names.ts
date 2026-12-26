import type { EvidenceSubject } from './evidence/model.js';
import type { OptionalScalar } from './types.js';

export const SENSITIVE_KEY =
  /(authorization|api[-_]?key|token|secret|password|cookie|session|referer)/i;
/**
 * Whole names (query parameters, headers, named parameter records) that carry credential material
 * but are too short or too common to match as substrings of every key: signed-URL signatures and
 * credentials (`sig`, `X-Amz-Signature`, `X-Goog-Credential`), vendor auth headers (`X-Auth-Key`),
 * and private keys. A whole-name match cannot hit validator metadata keys such as `credentialLocations`.
 */
// Stryker disable next-line Regex: separator variants of api-key and access-token are also matched by SENSITIVE_KEY, which sensitiveName always checks first.
export const SENSITIVE_PARAMETER_NAME =
  /^(?:key|api[-_]?key|access[-_]?token|token|authorization|auth|sig|signature|credentials?|private[-_]?key|passwd|pwd|x-auth(?:-[\w-]+)?|[\w-]+[-_](?:signature|credential))$/i;
export const CREDENTIAL_PLACEHOLDER =
  /^(?:YOUR[_ -]?(?:API[_ -]?)?(?:KEY|TOKEN)|{{[^}]+}}|\$\{[^}]+}|<[^>]*(?:token|key|credential)[^>]*>)$/i;
export const REDACTED = '[REDACTED]';
export const SCHEMA_VALUE_KEY = /^(?:example|examples|default|const|enum)$/;

/** Whether a value is a documented stand-in for a credential, such as `YOUR_API_KEY` or `{{apiKey}}`. */
export function isCredentialPlaceholder(value: string): boolean {
  return CREDENTIAL_PLACEHOLDER.test(value.trim());
}

/**
 * Whether an object key names a credential inside captured content. `key` alone is a common name for
 * ordinary response data, such as an issue or map key, so it counts only among request parameters.
 */
export function sensitiveContentKey(key: string, parentKey: string): boolean {
  return key.toLowerCase() === 'key'
    ? /^(?:query|headers|responseHeaders)$/.test(parentKey)
    : SENSITIVE_PARAMETER_NAME.test(key);
}

export function sensitiveName(
  value: OptionalScalar,
  names?: ReadonlySet<string>,
): boolean {
  // Stryker disable next-line StringLiteral,Regex: a plus or a space never forms a sensitive name on its own, so form-decoding changes no outcome.
  let name = String(value ?? '').replace(/\+/g, ' ');
  try {
    name = decodeURIComponent(name);
  } catch {
    /* keep raw */
  }
  return (
    SENSITIVE_KEY.test(name) ||
    SENSITIVE_PARAMETER_NAME.test(name) ||
    Boolean(names?.has(name.toLowerCase()))
  );
}

/** The parameter or response-field name an evidence subject describes. */
export function subjectName(
  subject: Pick<EvidenceSubject, 'kind' | 'path'>,
): string {
  const last = String(subject.path?.at(-1) ?? '');
  return subject.kind === 'operation-response-field'
    ? last.replace(/(?:\[\])+$/, '').replace(/^.*\./, '')
    : last;
}

/** Masks strings and numbers and keeps structure, so a response keeps its shape without its values. */
export function maskLeaves(value: unknown): unknown {
  if (value == null || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map(maskLeaves);
  if (typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, maskLeaves(child)]),
    );
  return isCredentialPlaceholder(String(value)) ? value : REDACTED;
}

/** Masks the example values of a schema whose property or parameter name is sensitive. */
export function maskSchemaValues(
  schema: unknown,
  includeEnum: boolean,
): unknown {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema))
    return schema.map((item) => maskSchemaValues(item, includeEnum));
  return Object.fromEntries(
    Object.entries(schema).map(([key, child]) => [
      key,
      SCHEMA_VALUE_KEY.test(key) && (includeEnum || key !== 'enum')
        ? maskLeaves(child)
        : maskSchemaValues(child, includeEnum),
    ]),
  );
}

/**
 * Masks the example or default an evidence item, claim group, or resolution records for a sensitive
 * name. The name is in its subject, not beside the value. An `enum` is masked only for a configured
 * name: the allowed values of a parameter such as `auth` are usually public vocabulary.
 */
export function maskSubjectValues<T extends object>(
  record: T,
  names?: ReadonlySet<string>,
): T {
  const { subject } = record as { subject?: EvidenceSubject };
  if (!subject || typeof subject !== 'object' || !Array.isArray(subject.path))
    return record;
  const name = subjectName(subject);
  const configured = Boolean(names?.has(name.toLowerCase()));
  const sensitive =
    configured ||
    (subject.kind === 'operation-response-field'
      ? sensitiveContentKey(name, '')
      : subject.kind === 'operation-parameter' && sensitiveName(name));
  if (
    !sensitive ||
    !SCHEMA_VALUE_KEY.test(subject.property) ||
    (subject.property === 'enum' && !configured)
  )
    return record;
  const masked = { ...record } as Record<string, unknown>;
  for (const key of ['value', 'selectedValue'])
    if (key in masked) masked[key] = maskLeaves(masked[key]);
  if (Array.isArray(masked.values))
    masked.values = masked.values.map((entry) =>
      entry && typeof entry === 'object' && 'value' in entry
        ? { ...entry, value: maskLeaves(entry.value) }
        : entry,
    );
  return masked as T;
}
