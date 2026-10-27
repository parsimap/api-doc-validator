import type { OptionalScalar, ValidatorConfig } from './types.js';
import { CREDENTIAL_FIELDS } from './configuration/authentication.js';

const SENSITIVE_KEY = /(authorization|api[-_]?key|token|secret|password|cookie|session|referer)/i;
const SENSITIVE_PARAMETER_NAME = /^(?:key|api[-_]?key|access[-_]?token|token|authorization)$/i;
const NON_CREDENTIAL_HEADER = /^(?:accept|content-type|content-length|user-agent)$/i;
const JWTISH = /\beyJ[a-zA-Z0-9_-]{5,}\.[a-zA-Z0-9_-]{5,}\.[a-zA-Z0-9_-]{5,}\b/g;
const BEARER = /\bBearer\s+[^\s,;]+/gi;
const CREDENTIAL_PLACEHOLDER = /^(?:YOUR[_ -]?(?:API[_ -]?)?(?:KEY|TOKEN)|{{[^}]+}}|\$\{[^}]+}|<[^>]*(?:token|key|credential)[^>]*>)$/i;

/** Whether a value is a documented stand-in for a credential, such as `YOUR_API_KEY` or `{{apiKey}}`. */
export function isCredentialPlaceholder(value: string): boolean {
  return CREDENTIAL_PLACEHOLDER.test(value.trim());
}

function sensitiveName(value: OptionalScalar): boolean {
  let name = String(value ?? '').replace(/\+/g, ' ');
  try { name = decodeURIComponent(name); } catch { /* keep raw */ }
  return SENSITIVE_KEY.test(name) || SENSITIVE_PARAMETER_NAME.test(name);
}

function redactCredentialAssignments(value: string): string {
  return String(value).replace(/(^|[?&;])([^=?&;#\s]+)=([^&#;\s]*)/gm, (match, prefix, name) =>
    sensitiveName(name) ? `${prefix}${name}=%5BREDACTED%5D` : match);
}

/** Secrets known for the run: configured credentials, plugin secrets, and credentials acquired at runtime. */
export function collectSecrets(config: Pick<ValidatorConfig, 'auth'> & Partial<Pick<ValidatorConfig, 'plugins' | 'runtimeSecrets'>>): string[] {
  const secrets = new Set<string>();
  const addKnown = (value: unknown, includeShort = false): void => {
    if (typeof value === 'string' && value && !value.includes('${') && (includeShort || value.length >= 6)) secrets.add(value);
  };
  for (const [name, value] of Object.entries(config.auth?.headers ?? {})) {
    const sensitive = sensitiveName(name);
    if (!NON_CREDENTIAL_HEADER.test(name)) addKnown(value, sensitive);
    if (sensitive && typeof value === 'string') addKnown(value.match(/^\S+\s+(.+)$/)?.[1], true);
  }
  for (const [name, value] of Object.entries(config.auth?.query ?? {})) addKnown(value, sensitiveName(name));
  for (const field of CREDENTIAL_FIELDS) addKnown(config.auth?.[field], true);
  // Declared plugin secrets and acquired credentials are also known credentials.
  const known = [...(config.plugins ?? []).flatMap((plugin) => Object.values(plugin.secrets ?? {})), ...(config.runtimeSecrets ?? [])];
  for (const value of known) addKnown(value, true);
  return [...secrets].sort((a, b) => b.length - a.length);
}

export function redactString(value: OptionalScalar, secrets: string[] = []): string {
  let s = String(value ?? '');
  s = s.replace(BEARER, 'Bearer [REDACTED]').replace(JWTISH, '[REDACTED_JWT]');
  for (const secret of secrets) {
    if (!secret) continue;
    s = s.split(secret).join('[REDACTED]');
  }
  return redactCredentialAssignments(s);
}

export function redactHeaders(headers: Record<string, string> = {}, secrets: string[] = []): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [
    k,
    SENSITIVE_KEY.test(k) ? '[REDACTED]' : redactString(v, secrets),
  ]));
}

export function redactUrl(url: string, secrets: string[] = []): string {
  try {
    const u = new URL(url);
    for (const key of u.searchParams.keys()) {
      if (SENSITIVE_KEY.test(key) || SENSITIVE_PARAMETER_NAME.test(key)) u.searchParams.set(key, '[REDACTED]');
    }
    return redactString(u.toString(), secrets);
  } catch {
    return redactString(url, secrets);
  }
}

export function redactDeep<T>(value: T, secrets: string[] = [], parentKey = ''): T {
  if (value == null) return value;
  if (typeof value === 'string') {
    if (SENSITIVE_KEY.test(parentKey)) return '[REDACTED]' as T;
    const redacted = redactString(value, secrets);
    const trimmed = redacted.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') return JSON.stringify(redactDeep(parsed, secrets)) as T;
      } catch { /* preserve non-JSON text */ }
    }
    return redacted as T;
  }
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, secrets, parentKey)) as T;
  if (typeof value === 'object') {
    const record = value as { name?: OptionalScalar; key?: OptionalScalar };
    const sensitiveNamedParameter = sensitiveName(record.name ?? record.key);
    return Object.fromEntries(Object.entries(value).map(([k, v]) => {
      const parameterValueField = sensitiveNamedParameter
        && /^(?:value|example|default|currentValue)$/i.test(k)
        && v != null
        && !CREDENTIAL_PLACEHOLDER.test(String(v));
      return [
        k,
        (SENSITIVE_KEY.test(k) || parameterValueField) ? '[REDACTED]' : redactDeep(v, secrets, k),
      ];
    })) as T;
  }
  return value;
}

