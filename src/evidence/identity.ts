import { createHash } from 'node:crypto';
import type { JsonValue } from '../types.js';

function canonicalize(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(',')}}`;
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function stableId(prefix: string, value: JsonValue): string {
  return `${prefix}:${sha256(canonicalize(value)).slice(0, 24)}`;
}

export function operationId(method: string, path: string): string {
  return `operation:${method.trim().toLowerCase()}:${path.trim()}`;
}
