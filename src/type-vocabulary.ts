import { normalizeWhitespace } from './util.js';
import type { OptionalScalar } from './types.js';

/**
 * One vocabulary of documented type labels, shared by parameter tables, response tables and
 * semantic sections. Labels are matched as whole tokens, never by substring, so `Point`,
 * `interval` and `paint` are not integers and `jsonpath` is not an object.
 */

// A Map, so names such as `constructor` or `__proto__` never reach Object.prototype.
const JSON_TYPE_BY_NAME: ReadonlyMap<string, string> = new Map(
  Object.entries({
    string: [
      'string',
      'str',
      'text',
      'char',
      'character',
      'varchar',
      'uuid',
      'guid',
      'date',
      'date-time',
      'datetime',
      'time',
      'email',
      'uri',
      'url',
      'byte',
      'binary',
      'base64',
      'password',
      'hostname',
      'ipv4',
      'ipv6',
    ],
    integer: [
      'integer',
      'int',
      'int8',
      'int16',
      'int32',
      'int64',
      'uint',
      'uint8',
      'uint16',
      'uint32',
      'uint64',
      'long',
      'short',
      'bigint',
    ],
    number: ['number', 'float', 'double', 'decimal', 'numeric', 'real'],
    boolean: ['boolean', 'bool'],
    object: ['object', 'json', 'map', 'dict', 'dictionary', 'hash', 'record'],
    array: ['array', 'list'],
  }).flatMap(([type, names]) =>
    names.map((name): [string, string] => [name, type]),
  ),
);

const ARRAY_GENERICS = new Set([
  'array',
  'list',
  'set',
  'collection',
  'iterable',
  'sequence',
  'vec',
  'ienumerable',
]);
const OBJECT_GENERICS = new Set(['map', 'record', 'dict', 'dictionary']);

/** The text between a generic's outer brackets, when they close at the end of `raw`. */
function bracketed(raw: string, start: number): string | undefined {
  const open = raw[start];
  const close = open === '<' ? '>' : ']';
  let depth = 0;
  for (let i = start; i < raw.length; i++) {
    if (raw[i] === open) depth += 1;
    else if (raw[i] === close) depth -= 1;
    if (depth === 0) {
      if (i !== raw.length - 1) return undefined;
      return normalizeWhitespace(raw.slice(start + 1, i)) || undefined;
    }
  }
  return undefined;
}

/** `objects` → `object`, when the singular is a known type name. */
function singular(name: string): string {
  const lower = name.toLowerCase();
  return lower.endsWith('s') && JSON_TYPE_BY_NAME.has(lower.slice(0, -1))
    ? name.slice(0, -1)
    : name;
}

/**
 * The item type of an array label: `array<T>`, `array[T]`, `List<T>` (and other array
 * generics), `T[]`, `[T]` and `Array of T`.
 */
export function arrayInnerType(rawType: OptionalScalar): string | undefined {
  const raw = normalizeWhitespace(rawType);
  const generic = raw.match(/^([A-Za-z]+)\s*([<[])/);
  if (generic && ARRAY_GENERICS.has(generic[1].toLowerCase()))
    return bracketed(raw, generic[0].length - 1);
  if (raw.startsWith('[')) return bracketed(raw, 0);
  const suffix = raw.match(/^(.+?)\s*\[\]$/);
  if (suffix) return normalizeWhitespace(suffix[1]) || undefined;
  const of = raw.match(/^(?:array|list)\s+of\s+(.+)$/i);
  return of ? singular(normalizeWhitespace(of[1])) : undefined;
}

function isObjectGeneric(raw: string): boolean {
  const generic = raw.match(/^([A-Za-z]+)\s*</);
  return Boolean(
    generic &&
    OBJECT_GENERICS.has(generic[1].toLowerCase()) &&
    raw.endsWith('>'),
  );
}

/** `number | null`, `string?` and `nullable string` describe the type without `null`. */
function withoutNull(raw: string): string {
  const parts = raw.split('|').map(normalizeWhitespace).filter(Boolean);
  const nonNull = parts.filter((part) => part.toLowerCase() !== 'null');
  const base =
    parts.length > 1 && nonNull.length === 1
      ? nonNull[0]
      : normalizeWhitespace(raw);
  return base
    .replace(/^nullable\s+/i, '')
    .replace(/\s*\((?:nullable|optional)\)$/i, '')
    .replace(/(?<=\w)\?$/, '');
}

/**
 * The JSON type a label names, or undefined when the vocabulary does not cover it. A scalar may
 * carry a format, as in `string(uuid)`, `string <date-time>` or `integer (int64)`.
 */
export function vocabularyType(rawType: OptionalScalar): string | undefined {
  const raw = withoutNull(normalizeWhitespace(rawType));
  if (!raw) return undefined;
  if (arrayInnerType(raw) !== undefined) return 'array';
  if (isObjectGeneric(raw)) return 'object';
  const lower = raw.toLowerCase();
  const direct = JSON_TYPE_BY_NAME.get(lower);
  if (direct) return direct;
  const formatted = lower.match(/^([a-z][\w-]*)\s*[(<]\s*([\w-]+)\s*[)>]$/);
  if (formatted && JSON_TYPE_BY_NAME.has(formatted[2]))
    return JSON_TYPE_BY_NAME.get(formatted[1]);
  return undefined;
}
