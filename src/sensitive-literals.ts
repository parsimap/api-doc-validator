import type { EvidenceItem } from './evidence/model.js';
import type { RedactionConfig, RedactionPolicy } from './redact.js';
import {
  isCredentialPlaceholder,
  SCHEMA_VALUE_KEY,
  SENSITIVE_KEY,
  sensitiveContentKey,
  subjectName,
} from './sensitive-names.js';

/** String and number leaves of a value. Booleans and null carry no credential. */
function addLiterals(value: unknown, add: (literal: string) => void): void {
  if (typeof value === 'number') add(String(value));
  else if (typeof value === 'string') {
    if (value && !isCredentialPlaceholder(value)) add(value);
  } else if (value && typeof value === 'object')
    for (const child of Object.values(value)) addLiterals(child, add);
}

/** Literals a JSON Schema gives for its own value and for the values nested in it. */
function addSchemaLiterals(schema: unknown, add: (literal: string) => void) {
  if (!schema || typeof schema !== 'object') return;
  for (const [key, child] of Object.entries(schema))
    if (SCHEMA_VALUE_KEY.test(key)) addLiterals(child, add);
    else addSchemaLiterals(child, add);
}

/** Literals stored under a sensitive key at any depth, in captured JSON or in a JSON Schema. */
function addNamedLiterals(
  value: unknown,
  sensitive: (key: string, parentKey: string) => boolean,
  add: (literal: string) => void,
  parentKey = '',
): void {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (Array.isArray(value) || !sensitive(key, parentKey))
      addNamedLiterals(
        child,
        sensitive,
        add,
        Array.isArray(value) ? parentKey : key,
      );
    else if (parentKey === 'properties' && child && typeof child === 'object')
      addSchemaLiterals(child, add);
    else addLiterals(child, add);
  }
}

/**
 * Registers the documented literals of `redaction.sensitiveNames` as known secrets, before output
 * splits values from their names in claims, probe descriptions, and reports.
 */
export function collectSensitiveLiterals(
  evidence: readonly EvidenceItem[],
  config: Pick<RedactionConfig, 'runtimeSecrets' | 'redaction'>,
): void {
  const names = new Set(
    config.redaction?.sensitiveNames?.map((name) => name.toLowerCase()),
  );
  if (!names.size) return;
  const secrets = (config.runtimeSecrets ??= new Set());
  const add = (literal: string) => secrets.add(literal);
  for (const { subject, value } of evidence) {
    if (names.has(subjectName(subject).toLowerCase())) {
      if (SCHEMA_VALUE_KEY.test(subject.property)) addLiterals(value, add);
      else if (subject.property === 'schema') addSchemaLiterals(value, add);
    }
    addNamedLiterals(value, (key) => names.has(key.toLowerCase()), add);
  }
}

/**
 * The run's policy extended with the values a response stores under sensitive names. Text derived from
 * the response, such as a verdict's reason, no longer carries the name that marks the value.
 */
export function responseRedactionPolicy(
  policy: Exclude<RedactionPolicy, string[]>,
  json: unknown,
): RedactionPolicy {
  const literals = new Set<string>();
  addNamedLiterals(
    json,
    (key, parentKey) =>
      SENSITIVE_KEY.test(key) ||
      sensitiveContentKey(key, parentKey) ||
      policy.sensitiveNames.has(key.toLowerCase()),
    (literal) => literals.add(literal),
  );
  return literals.size
    ? { ...policy, secrets: [...policy.secrets, ...literals] }
    : policy;
}
