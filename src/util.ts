import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { redactDeep, redactString } from './redact.js';
import type { JsonValue, OptionalJsonValue, OptionalScalar } from './types.js';

export function slugify(value: OptionalScalar): string {
  return (
    String(value ?? '')
      .normalize('NFKD')
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase()
      .slice(0, 100) || 'endpoint'
  );
}

export function unique<T>(values: T[]): T[] {
  return [
    ...new Set(values.filter((v) => v !== undefined && v !== null && v !== '')),
  ];
}

/** A copy without the properties whose value is `undefined`, typed as the input. */
export function definedOnly<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as T;
}

export function compactObject<T extends object>(obj: T): Partial<T> {
  return definedOnly(obj);
}

export function normalizeWhitespace(value: OptionalScalar): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function primitiveType(value: OptionalJsonValue): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (Number.isInteger(value)) return 'integer';
  if (typeof value === 'number') return 'number';
  return typeof value;
}

export function deepClone<T>(value: T): T {
  return value === undefined ? undefined : structuredClone(value);
}

export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

/** Every writer redacts; `secrets` is required so a call cannot skip known-secret redaction by omission. */
export async function writeJson<T>(
  file: string,
  value: T,
  secrets: string[],
): Promise<void> {
  await ensureDir(path.dirname(file));
  await fs.writeFile(
    file,
    JSON.stringify(redactDeep(value, secrets), null, 2) + '\n',
    'utf8',
  );
}

export async function writeCompactJson<T>(
  file: string,
  value: T,
  secrets: string[],
): Promise<void> {
  await ensureDir(path.dirname(file));
  await fs.writeFile(
    file,
    JSON.stringify(redactDeep(value, secrets)) + '\n',
    'utf8',
  );
}

export async function writeText<T>(
  file: string,
  value: T,
  secrets: string[],
): Promise<void> {
  await ensureDir(path.dirname(file));
  // Text files are validator-written reports; relative links to package artifacts keep resolving.
  await fs.writeFile(
    file,
    redactString(String(value), secrets, 'report'),
    'utf8',
  );
}

export async function readJson<T = unknown>(file: string): Promise<T> {
  return JSON.parse(await fs.readFile(file, 'utf8')) as T;
}

export function sha256<T>(value: T): string {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function safeJsonParse(
  text: string,
): { ok: true; value: JsonValue } | { ok: false; error: unknown } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, error };
  }
}

export function pathGet(
  root: OptionalJsonValue,
  dotPath: string,
): OptionalJsonValue {
  if (!dotPath) return root;
  const parts = dotPath
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);
  let current: OptionalJsonValue = root;
  for (const part of parts) {
    if (current == null || !(part in Object(current))) return undefined;
    current = (current as Record<string, OptionalJsonValue>)[part];
  }
  return current;
}

export function stableStringify<T>(value: T): string {
  const seen = new WeakSet();
  type Sortable = object | string | number | boolean | null;
  const sort = (v: Sortable): Sortable => {
    if (!v || typeof v !== 'object') return v;
    if (seen.has(v)) return '[Circular]';
    seen.add(v);
    if (Array.isArray(v)) return v.map((item: Sortable) => sort(item));
    const record = v as Record<string, Sortable>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((k: string) => [k, sort(record[k])]),
    );
  };
  return JSON.stringify(sort(value as Sortable));
}

export function isHttpSuccess(status: number): boolean {
  return status >= 200 && status < 400;
}

/** RFC 9110 safe methods. Everything else may change state, including methods the validator does not know. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE']);

export function isLikelyWriteMethod(method: string): boolean {
  return !SAFE_METHODS.has(String(method).toUpperCase());
}

export function withinRoot(url: string, root: string): boolean {
  const u = new URL(url);
  const r = new URL(root);
  return u.origin === r.origin && u.pathname.startsWith(r.pathname);
}

export function resolveMaybeUrl(value: string, base: string): string | null {
  try {
    return new URL(value, base).toString();
  } catch {
    return null;
  }
}

export function stripHash(url: string): string {
  const u = new URL(url);
  u.hash = '';
  return u.toString();
}

/** A filter pattern written as `/…/` is a case-insensitive regular expression; this returns its body. */
export function regexPatternBody(pattern: string): string | undefined {
  return pattern.startsWith('/') && pattern.endsWith('/') && pattern.length > 2
    ? pattern.slice(1, -1)
    : undefined;
}

export function matchesAny(value: string, patterns: string[] = []): boolean {
  return patterns.some((p) => {
    if (!p) return false;
    const body = regexPatternBody(p);
    if (body !== undefined) {
      // Configured patterns are rejected at load time when invalid; this fallback only covers unvalidated callers.
      try {
        return new RegExp(body, 'i').test(value);
      } catch {
        return value.includes(p);
      }
    }
    return value.includes(p);
  });
}

export type Clock = () => Date;

export function nowIso(clock: Clock = () => new Date()): string {
  return clock().toISOString();
}

export function escapeMarkdown(value: OptionalScalar): string {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ');
}

export function truncate(value: OptionalScalar, max = 500): string {
  const s = String(value ?? '');
  return s.length <= max
    ? s
    : s.slice(0, max) + `… (${s.length - max} more chars)`;
}
