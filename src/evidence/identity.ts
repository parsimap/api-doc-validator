import { createHash } from 'node:crypto';
import type { JsonValue } from '../types.js';

export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',')}}`;
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function stableId(prefix: string, value: JsonValue): string {
  return `${prefix}:${sha256(canonicalJson(value)).slice(0, 24)}`;
}

/** Canonicalizes route-template syntax without changing literal colons inside a path segment. */
export function canonicalOperationPath(path: string): string {
  return path
    .trim()
    .replace(
      /(^|\/):([A-Za-z_][A-Za-z0-9_]*)(?=\/|$)/g,
      (_match, prefix: string, name: string) => `${prefix}{${name}}`,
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
