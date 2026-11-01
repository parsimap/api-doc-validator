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

export function operationId(method: string, path: string): string {
  return `operation:${method.trim().toLowerCase()}:${path.trim()}`;
}
