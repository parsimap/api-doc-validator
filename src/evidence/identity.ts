import { createHash } from 'node:crypto';
import type { JsonValue } from '../types.js';

function canonicalJsonValue(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${value.map(canonicalJsonValue).join(',')}]`;
  const record = value as Record<string, JsonValue>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJsonValue(record[key])}`)
    .join(',')}}`;
}

/**
 * Key-sorted JSON after `JSON.stringify` normalization. A root with no JSON
 * representation (such as `undefined`) yields the sentinel `undefined`, so
 * callers comparing optional values can still tell a missing value from `null`.
 */
export function canonicalJson(value: unknown): string {
  const normalized = JSON.stringify(value);
  if (normalized === undefined) return 'undefined';
  return canonicalJsonValue(JSON.parse(normalized) as JsonValue);
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function stableId(prefix: string, value: JsonValue): string {
  return `${prefix}:${sha256(canonicalJson(value)).slice(0, 24)}`;
}

/**
 * Canonicalizes route-template syntax to `{name}`: a whole path segment written `:name` (Express),
 * `<name>` (Flask and prose), or `[name]` (file-system routers). Literal colons, angle brackets, and
 * brackets inside a segment, such as `/v1/items:batchGet`, are unchanged.
 */
export function canonicalOperationPath(path: string): string {
  return path
    .trim()
    .replace(
      /(^|\/)(?::([A-Za-z_][A-Za-z0-9_]*)|<([A-Za-z_][A-Za-z0-9_-]*)>|\[([A-Za-z_][A-Za-z0-9_-]*)\])(?=\/|$)/g,
      (
        _match,
        prefix: string,
        colon?: string,
        angle?: string,
        bracket?: string,
      ) => `${prefix}{${colon ?? angle ?? bracket}}`,
    );
}

/** Canonicalizes an operation ID or subject reference while preserving its subject suffix. */
export function canonicalOperationReference(reference: string): string {
  const trimmed = reference.trim();
  const subjectAt = trimmed.indexOf('#');
  const operation = subjectAt === -1 ? trimmed : trimmed.slice(0, subjectAt);
  const subject = subjectAt === -1 ? '' : trimmed.slice(subjectAt);
  const match = operation.match(/^(operation:[^:]+:)(\/.*)$/);
  return match
    ? `${match[1]}${canonicalOperationPath(match[2])}${subject}`
    : trimmed;
}

export function operationId(method: string, path: string): string {
  return `operation:${method.trim().toLowerCase()}:${canonicalOperationPath(path)}`;
}
