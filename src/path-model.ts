import { normalizeWhitespace } from './util.js';
import type { OptionalScalar, PathSegment } from './types.js';

export function canonicalPath(raw: OptionalScalar): string {
  let value = normalizeWhitespace(raw ?? '')
    .replace(/^\$\.?/, '')
    .replace(/\s*:\s*[A-Za-z_][\w<>\[\].| -]*\s*$/, '')
    .replace(/\s+/g, '');
  value = value.replace(/^\.+|\.+$/g, '').replace(/\.{2,}/g, '.');
  return value || '$';
}

export function parentPath(path: string): string {
  const p = canonicalPath(path);
  if (p === '$' || !p.includes('.')) return '$';
  return p.slice(0, p.lastIndexOf('.'));
}

export function fieldNameFromPath(path: string): string {
  const p = canonicalPath(path);
  if (p === '$') return '$';
  return p
    .split('.')
    .at(-1)
    .replace(/(?:\[\])+$/, '');
}

export function joinPath(parent: string, name: string): string {
  const p = canonicalPath(parent);
  const n = normalizeWhitespace(name).replace(/^\.+|\.+$/g, '');
  if (!n) return p;
  return p === '$' ? n : `${p}.${n}`;
}

export function arrayItemPath(path: string): string {
  const p = canonicalPath(path);
  return p === '$' ? '[]' : `${p}[]`;
}

export function arrayContainerPath(path: string): string {
  const p = canonicalPath(path);
  return p.endsWith('[]') ? canonicalPath(p.slice(0, -2)) : p;
}

export function pathSegments(path: string): PathSegment[] {
  const p = canonicalPath(path);
  if (p === '$') return [];
  const out: PathSegment[] = [];
  for (const component of p.split('.')) {
    const match = component.match(/^([^\[]*)((?:\[\])*)$/);
    const name = match?.[1] ?? component;
    const arrayDepth = (match?.[2].match(/\[\]/g) ?? []).length;
    if (name) out.push({ kind: 'field', name });
    for (let i = 0; i < arrayDepth; i++) out.push({ kind: 'arrayItem' });
  }
  return out;
}

export function serializePathSegments(segments: PathSegment[] = []): string {
  let out = '';
  for (const segment of segments) {
    if (segment.kind === 'field') out += `${out ? '.' : ''}${segment.name}`;
    else if (segment.kind === 'arrayItem') out += '[]';
  }
  return out || '$';
}

export function isNumericLiteral(value: OptionalScalar): boolean {
  return /^-?\d+(?:\.\d+)?$/.test(String(value ?? '').trim());
}

export function looksLikeCanonicalFieldPath(
  value: OptionalScalar,
  fieldName: string,
): boolean {
  const raw = normalizeWhitespace(value).replace(/\s*:\s*.+$/, '');
  if (!raw || isNumericLiteral(raw)) return false;
  if (/^(?:true|false|null)$/i.test(raw)) return false;
  if (/^["'`].*["'`]$/.test(raw)) return false;
  const canonical = canonicalPath(raw);
  if (canonical === '$') return false;
  const terminal = fieldNameFromPath(canonical);
  return (
    terminal === fieldName &&
    (canonical === fieldName ||
      canonical.includes('.') ||
      canonical.includes('[]'))
  );
}

/**
 * The container type that documented descendant paths imply for `path` (`$` is the response root):
 * `object` when every descendant names a property, `array` when every one addresses items. Undefined
 * when nothing is documented beneath the path or the descendants disagree.
 */
export function impliedContainerType(
  path: string,
  documentedPaths: Iterable<string>,
): 'object' | 'array' | undefined {
  const rests: string[] = [];
  for (const documented of documentedPaths) {
    if (path === '$') {
      if (documented && documented !== '$')
        rests.push(documented.startsWith('[]') ? documented : `.${documented}`);
    } else if (
      documented.startsWith(`${path}.`) ||
      documented.startsWith(`${path}[]`)
    ) {
      rests.push(documented.slice(path.length));
    }
  }
  if (!rests.length) return undefined;
  if (rests.every((rest) => rest.startsWith('[]'))) return 'array';
  if (rests.every((rest) => rest.startsWith('.'))) return 'object';
  return undefined;
}
