import { readJson, normalizeWhitespace, unique } from './util.js';
import { canonicalJson, sha256 } from './evidence/identity.js';
import {
  CREDENTIAL_EXAMPLE,
  isCredentialLocation,
  type CredentialLocations,
} from './evidence/credentials.js';
import { isCredentialPlaceholder } from './sensitive-names.js';
import type {
  Endpoint,
  JsonValue,
  ParameterContract,
  PostmanCollectionEvidence,
  PostmanRequestEvidence,
} from './types.js';

interface PostmanDescription {
  content?: string;
}
interface PostmanVariable {
  key: string;
  value?: string;
}
interface PostmanQuery {
  key: string;
  value?: string;
  disabled?: boolean;
  description?: string | PostmanDescription;
}
interface PostmanHeader {
  key: string;
  value?: string;
  disabled?: boolean;
  description?: string | PostmanDescription;
}
interface PostmanUrl {
  raw?: string;
  protocol?: string;
  host?: string | string[];
  path?: string[];
  query?: PostmanQuery[];
}
interface PostmanRequest {
  description?: string | PostmanDescription;
  method?: string;
  url?: string | PostmanUrl;
  header?: PostmanHeader[];
  body?: JsonValue;
}
interface PostmanItem {
  name?: string;
  request?: PostmanRequest;
  item?: PostmanItem[];
}
interface FlatPostmanItem {
  item: PostmanItem & { request: PostmanRequest };
  folderPath: string[];
}
interface PostmanCollection {
  item?: PostmanItem[];
  info?: { name?: string };
  variable?: PostmanVariable[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function itemIssues(items: unknown, at: string): string[] {
  if (items === undefined) return [];
  if (!Array.isArray(items)) return [`${at} must be an array`];
  return items.flatMap((item, index) => {
    const here = `${at}[${index}]`;
    if (!isRecord(item)) return [`${here} must be an object`];
    const issues = itemIssues(item.item, `${here}.item`);
    const request = item.request;
    if (request === undefined) return issues;
    if (!isRecord(request))
      return [...issues, `${here}.request must be an object`];
    const url = request.url;
    if (url !== undefined && typeof url !== 'string' && !isRecord(url))
      issues.push(`${here}.request.url must be a string or an object`);
    if (request.header !== undefined && !Array.isArray(request.header))
      issues.push(`${here}.request.header must be an array`);
    if (isRecord(url) && url.query !== undefined && !Array.isArray(url.query))
      issues.push(`${here}.request.url.query must be an array`);
    return issues;
  });
}

/** Checks the collection fields this parser reads, so a malformed export fails with configuration instead of crashing the run. */
export function postmanCollectionIssues(collection: unknown): string[] {
  if (!isRecord(collection)) return ['the collection must be a JSON object'];
  const issues =
    collection.variable !== undefined && !Array.isArray(collection.variable)
      ? ['variable must be an array']
      : [];
  return [...issues, ...itemIssues(collection.item, 'item')];
}

function flattenItems(
  items: PostmanItem[] = [],
  parents: string[] = [],
  out: FlatPostmanItem[] = [],
): FlatPostmanItem[] {
  for (const item of items) {
    const nextParents = [...parents, item.name].filter(Boolean);
    if (item.request)
      out.push({
        item: item as PostmanItem & { request: PostmanRequest },
        folderPath: nextParents.slice(0, -1),
      });
    if (item.item) flattenItems(item.item, nextParents, out);
  }
  return out;
}

function variableMap(collection: PostmanCollection): Record<string, string> {
  return Object.fromEntries(
    (collection.variable ?? []).map((v) => [v.key, v.value]),
  );
}

function replaceVariables(value: string, vars: Record<string, string>): string {
  return String(value ?? '').replace(
    /{{\s*([^}]+)\s*}}/g,
    (_, key) => vars[key.trim()] ?? `{{${key.trim()}}}`,
  );
}

function requestUrl(
  request: PostmanRequest,
  vars: Record<string, string>,
): string {
  const u = request.url;
  if (typeof u === 'string') return replaceVariables(u, vars);
  if (u?.raw) return replaceVariables(u.raw, vars);
  if (Array.isArray(u?.path)) {
    const protocol = replaceVariables(u.protocol ?? 'https', vars);
    const rawHost = Array.isArray(u.host)
      ? u.host.join('.')
      : (u.host ?? 'example.invalid');
    const host = replaceVariables(rawHost, vars);
    const p = u.path.map((part) => replaceVariables(part, vars)).join('/');
    const query = (u.query ?? [])
      .filter((q) => !q.disabled)
      .map(
        (q) =>
          `${encodeURIComponent(q.key)}=${encodeURIComponent(replaceVariables(q.value ?? '', vars))}`,
      )
      .join('&');
    return `${protocol}://${host}/${p}${query ? `?${query}` : ''}`;
  }
  return '';
}

export function normalizeOperationPath(rawUrlOrPath: string): string {
  let raw = String(rawUrlOrPath ?? '').trim();

  // Strip host portions before replacing unresolved Postman variables. This also
  // handles forms such as https://{{baseUrl}}/x and {{baseUrl}}/x that are not
  // valid WHATWG URLs until runtime variables are substituted.
  raw = raw.replace(/^https?:\/\/[^/]+/i, '');
  raw = raw.replace(/^\/\/[^/]+/, '');
  raw = raw.replace(/^(?:{{\s*[^}]+\s*}})+/, '');
  // An unresolved variable inside the path becomes a named template segment, so
  // a listed identity reads `/{direction}/eta` rather than `/{}/eta`. Matching is
  // unchanged: `pathComparable` treats every template segment as a wildcard.
  raw = raw.replace(
    /{{\s*([^}]+?)\s*}}/g,
    (_match, name: string) => `{${name}}`,
  );

  let pathname = raw.split('?')[0].split('#')[0];
  const firstSlash = pathname.indexOf('/');
  if (firstSlash > 0) pathname = pathname.slice(firstSlash);
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    /* keep raw */
  }
  pathname = pathname.replace(/\/{2,}/g, '/');
  if (!pathname.startsWith('/')) pathname = `/${pathname}`;
  if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '');
  return pathname || '/';
}

function pathComparable(path: string): string {
  return normalizeOperationPath(path)
    .replace(/\{[^}]+\}/g, '{}')
    .replace(/:[A-Za-z0-9_]+/g, '{}');
}

export function operationIdentity(method: string, pathOrUrl: string): string {
  return `${String(method ?? 'GET').toUpperCase()} ${pathComparable(pathOrUrl)}`;
}

function parseRawQuery(
  rawUrl: string,
): Array<{ name: string; example: string }> {
  const qIndex = String(rawUrl).indexOf('?');
  if (qIndex < 0) return [];
  const query = String(rawUrl)
    .slice(qIndex + 1)
    .split('#')[0];
  return query
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const idx = pair.indexOf('=');
      const key = idx >= 0 ? pair.slice(0, idx) : pair;
      const value = idx >= 0 ? pair.slice(idx + 1) : '';
      try {
        return {
          name: decodeURIComponent(key),
          example: decodeURIComponent(value),
        };
      } catch {
        return { name: key, example: value };
      }
    });
}

function parameterEvidence(
  request: PostmanRequest,
  vars: Record<string, string>,
  rawUrl: string,
): ParameterContract[] {
  const query =
    typeof request.url === 'object' ? (request.url.query ?? []) : [];
  const structured = query
    .filter((q) => !q.disabled)
    .map((q) => ({
      name: q.key,
      location: 'query',
      example: replaceVariables(q.value ?? '', vars),
      description: postmanDescriptionText(q.description),
      allowedValues: extractPostmanAllowedValues(q.description),
      evidence: { class: 'postman' },
    }));

  const raw: ParameterContract[] = parseRawQuery(rawUrl).map((q) => ({
    ...q,
    location: 'query',
    evidence: { class: 'postman' },
  }));
  const byName = new Map<string, ParameterContract>();
  for (const parameter of [...structured, ...raw]) {
    if (!parameter.name) continue;
    if (!byName.has(parameter.name)) byName.set(parameter.name, parameter);
    else {
      const existing = byName.get(parameter.name);
      byName.set(parameter.name, {
        ...existing,
        ...(!existing.example && parameter.example
          ? { example: parameter.example }
          : {}),
        allowedValues: unique([
          ...(existing.allowedValues ?? []),
          ...(parameter.allowedValues ?? []),
        ]),
      });
    }
  }
  return [...byName.values()];
}

function postmanDescriptionText(
  description?: string | PostmanDescription,
): string {
  return typeof description === 'string'
    ? normalizeWhitespace(description)
    : normalizeWhitespace(description?.content);
}

function extractPostmanAllowedValues(
  description?: string | PostmanDescription,
): string[] {
  const text = postmanDescriptionText(description);
  const match = text.match(
    /(?:allowed\s+values?|values?|enum)\s*:\s*([^.;\n]+)/i,
  );
  if (!match) return [];
  const values: string[] = [];
  for (const raw of match[1].split(/[,|]/)) {
    const cleaned = normalizeWhitespace(raw)
      .replace(/\([^)]*default[^)]*\)/gi, '')
      .replace(/^["'`]|["'`]$/g, '')
      .trim();
    if (!cleaned) continue;
    // Keep literal-looking values only; phrases such as "any positive integer"
    // are constraints, not enum members.
    if (
      /^-?\d+(?:\.\d+)?$/.test(cleaned) ||
      /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(cleaned) ||
      /^(?:true|false)$/i.test(cleaned)
    ) {
      values.push(cleaned);
    }
  }
  return unique(values);
}

function headersEvidence(
  request: PostmanRequest,
  vars: Record<string, string>,
): Array<{ name: string; value: string; description: string }> {
  return (request.header ?? [])
    .filter((h) => !h.disabled)
    .map((h) => ({
      name: h.key,
      value: replaceVariables(h.value ?? '', vars),
      description:
        typeof h.description === 'string'
          ? normalizeWhitespace(h.description)
          : normalizeWhitespace(h.description?.content),
    }));
}

function literalCredential(value: unknown): string | undefined {
  return typeof value === 'string' &&
    value &&
    value !== CREDENTIAL_EXAMPLE &&
    !isCredentialPlaceholder(value)
    ? value
    : undefined;
}

function withoutQueryCredentials(
  rawUrl: string,
  credentials: CredentialLocations | undefined,
  literals: Set<string>,
): string {
  return rawUrl.replace(
    /([?&])([^=&#]+)=([^&#]*)/g,
    (match, prefix: string, key: string, value: string) => {
      let name = key;
      let decoded = value;
      try {
        name = decodeURIComponent(key);
        decoded = decodeURIComponent(value);
      } catch {
        /* keep raw */
      }
      if (!isCredentialLocation(credentials, 'query', name)) return match;
      const literal = literalCredential(decoded);
      if (literal) literals.add(literal);
      return `${prefix}${key}=${CREDENTIAL_EXAMPLE}`;
    },
  );
}

/**
 * A collection may save a real credential where the run authenticates. That value is never contract
 * evidence: it is replaced by the shared credential placeholder before anything reads the request, and
 * returned so the run can redact any other copy of it.
 */
function withoutCredentials(
  request: PostmanRequestEvidence,
  credentials: CredentialLocations | undefined,
  literals: Set<string>,
): PostmanRequestEvidence {
  const parameters = (request.parameters ?? []).map((parameter) => {
    if (!isCredentialLocation(credentials, 'query', parameter.name))
      return parameter;
    for (const value of [
      parameter.example,
      ...(parameter.allowedValues ?? []),
    ]) {
      const literal = literalCredential(value);
      if (literal) literals.add(literal);
    }
    const { allowedValues: _allowedValues, example, ...rest } = parameter;
    return {
      ...rest,
      ...(example !== undefined && example !== ''
        ? { example: CREDENTIAL_EXAMPLE }
        : {}),
    };
  });
  const headers = (request.headers ?? []).map((header) => {
    if (!isCredentialLocation(credentials, 'header', String(header.name ?? '')))
      return header;
    const literal = literalCredential(header.value);
    if (literal) {
      literals.add(literal);
      // `Bearer <token>` also leaks the token on its own.
      const token = literal.match(/^\S+\s+(.+)$/)?.[1];
      if (token) literals.add(token);
    }
    return { ...header, value: CREDENTIAL_EXAMPLE };
  });
  return {
    ...request,
    rawUrl: withoutQueryCredentials(
      request.rawUrl ?? '',
      credentials,
      literals,
    ),
    parameters,
    headers,
  };
}

/**
 * Loads a collection. Values at credential locations (credential-like names, plus `credentials` from
 * the run's authentication) are replaced by the credential placeholder and listed in `credentialLiterals`.
 */
export async function loadPostmanCollection(
  file: string,
  credentials?: CredentialLocations,
): Promise<PostmanCollectionEvidence>;
export async function loadPostmanCollection(
  file?: string | null,
  credentials?: CredentialLocations,
): Promise<PostmanCollectionEvidence | null>;
export async function loadPostmanCollection(
  file?: string | null,
  credentials?: CredentialLocations,
): Promise<PostmanCollectionEvidence | null> {
  if (!file) return null;
  const collection = await readJson<PostmanCollection>(file);
  const vars = variableMap(collection);
  const literals = new Set<string>();
  const requests = flattenItems(collection.item ?? [])
    .map(({ item, folderPath }) => {
      const rawUrl = requestUrl(item.request, vars);
      const method = String(item.request.method ?? 'GET').toUpperCase();
      const path = normalizeOperationPath(rawUrl);
      return {
        name: item.name,
        folderPath,
        description: postmanDescriptionText(item.request.description),
        method,
        rawUrl,
        path,
        operationIdentity: operationIdentity(method, path),
        parameters: parameterEvidence(item.request, vars, rawUrl),
        headers: headersEvidence(item.request, vars),
        body: item.request.body ?? null,
        evidence: { class: 'postman', source: item.name },
      };
    })
    .map((request) => withoutCredentials(request, credentials, literals));
  return {
    name: collection.info?.name ?? 'Postman collection',
    requests,
    credentialLiterals: [...literals],
    source: {
      locator: file,
      revision: { kind: 'sha256', value: sha256(canonicalJson(collection)) },
    },
  };
}

function comparableSegments(path: string): string[] {
  return pathComparable(path).split('/').filter(Boolean);
}

export function operationPathsMatch(a: string, b: string): boolean {
  const left = comparableSegments(a);
  const right = comparableSegments(b);
  if (left.length !== right.length) return false;
  return left.every(
    (segment, index) =>
      segment === right[index] || segment === '{}' || right[index] === '{}',
  );
}

export function matchPostman(
  endpoint: Endpoint,
  postman: PostmanCollectionEvidence | null,
): PostmanRequestEvidence[] {
  if (!endpoint || !postman) return [];
  const wantedMethod = String(endpoint.method ?? 'GET').toUpperCase();
  return postman.requests.filter(
    (request) =>
      String(request.method ?? 'GET').toUpperCase() === wantedMethod &&
      operationPathsMatch(request.path, endpoint.path),
  );
}

export function summarizePostmanParameterValues(
  matches: PostmanRequestEvidence[] = [],
): Record<string, string[]> {
  const values = new Map<string, Set<string>>();
  for (const match of matches) {
    for (const parameter of match.parameters ?? []) {
      if (!values.has(parameter.name)) values.set(parameter.name, new Set());
      // A credential is never an enum member, so its placeholder takes no part in value comparison.
      if (
        parameter.example !== undefined &&
        parameter.example !== '' &&
        parameter.example !== CREDENTIAL_EXAMPLE
      )
        values.get(parameter.name).add(String(parameter.example));
      for (const value of parameter.allowedValues ?? [])
        values.get(parameter.name).add(String(value));
    }
  }
  return Object.fromEntries(
    [...values.entries()].map(([name, set]) => [name, unique([...set])]),
  );
}
