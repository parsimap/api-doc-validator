import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import $RefParser, {
  JSONParserErrorGroup,
  ResolverError,
  type $Refs,
  type FileInfo,
} from '@apidevtools/json-schema-ref-parser';
import type { ExtractionDiagnostic } from '../evidence/model.js';
import type { OpenApiDocumentSet } from '../sources/contracts.js';
import { parseDocumentText } from './document.js';

export type ExternalReferenceMode = 'none' | 'same-location' | 'allow-list';

/** Bounds on which external `$ref` targets may be read while loading a specification. */
export interface ReferencePolicy {
  /**
   * `none` rejects every external reference; `same-location` (default) admits files under the root
   * document's directory and URLs under the root URL's directory on the same origin; `allow-list` also
   * admits the listed URL prefixes and absolute directories.
   */
  external: ExternalReferenceMode;
  allow: string[];
  maxDocuments: number;
  maxBytes: number;
  /** Maximum UTF-8 bytes accepted across the root document and all external documents. */
  maxTotalBytes: number;
}

export const DEFAULT_REFERENCE_POLICY: ReferencePolicy = {
  external: 'same-location',
  allow: [],
  maxDocuments: 500,
  maxBytes: 5_000_000,
  maxTotalBytes: 50_000_000,
};

export interface TextFetchResult {
  ok: boolean;
  status: number;
  finalUrl: string;
  text?: string;
  error?: string;
}

/** Returns why a location may not be fetched, or undefined when it may. */
export type FetchBoundary = (url: string) => string | undefined;

/** Fetches a document; `admit` is consulted for every redirect target before it is requested. */
export type TextFetcher = (
  url: string,
  maxBytes: number,
  admit?: FetchBoundary,
) => Promise<TextFetchResult>;

/**
 * True when `target` is the URL `prefix` or lies beneath it: same scheme and host, and a pathname
 * that matches on segment boundaries. Plain string prefixes are never trusted, because
 * `https://trusted.example` would otherwise admit `https://trusted.example.evil.test`.
 */
export function urlWithinPrefix(target: string, prefix: string): boolean {
  try {
    return isWithin(new URL(target), new URL(prefix));
  } catch {
    return false;
  }
}

/** A specification and the external documents it references, resolved by json-schema-ref-parser. */
export interface DocumentSet extends OpenApiDocumentSet {
  /** Absolute file path or http(s) URL of the root document. */
  rootLocation: string;
  refs: $Refs;
  /** Sanitized locators of every loaded document, root first. */
  documents: string[];
  /** Requested location → final location, for reference documents that were redirected. */
  servedFrom: ReadonlyMap<string, string>;
  diagnostics: ExtractionDiagnostic[];
}

/** Where a loaded reference document was actually served, which is what its relative URLs resolve against. */
export function servedLocation(
  set: OpenApiDocumentSet,
  location: string,
): string {
  return set.servedFrom.get(withoutHash(location)) ?? location;
}

function isUrl(location: string): boolean {
  return /^https?:\/\//i.test(location);
}

/** Comparable URL for policy checks; local paths become file URLs. */
function asUrl(location: string): URL {
  return isUrl(location) || location.startsWith('file:')
    ? new URL(location)
    : pathToFileURL(path.resolve(location));
}

function withoutHash(location: string): string {
  const index = location.indexOf('#');
  return index < 0 ? location : location.slice(0, index);
}

function isWithin(target: URL, prefix: URL): boolean {
  if (target.protocol !== prefix.protocol || target.host !== prefix.host)
    return false;
  const fold = (value: string) =>
    target.protocol === 'file:' ? value.toLowerCase() : value;
  const base = fold(
    prefix.pathname.endsWith('/') ? prefix.pathname : `${prefix.pathname}/`,
  );
  return (
    fold(target.pathname) === fold(prefix.pathname) ||
    fold(target.pathname).startsWith(base)
  );
}

function directoryOf(url: URL): URL {
  const directory = new URL(url.toString());
  directory.search = '';
  directory.hash = '';
  directory.pathname = directory.pathname.replace(/[^/]*$/, '');
  return directory;
}

function allowPrefix(entry: string): URL | undefined {
  if (isUrl(entry)) return new URL(entry);
  return path.isAbsolute(entry)
    ? pathToFileURL(entry.endsWith(path.sep) ? entry : `${entry}${path.sep}`)
    : undefined;
}

/** Explains why a reference target may not be read, or returns undefined when the policy admits it. */
export function referenceDenial(
  target: string,
  rootLocation: string,
  policy: ReferencePolicy,
): string | undefined {
  if (policy.external === 'none')
    return 'external references are disabled (openapi.references.external is "none")';
  let targetUrl: URL;
  try {
    targetUrl = asUrl(target);
  } catch {
    return 'the target is not a valid location';
  }
  if (!['file:', 'http:', 'https:'].includes(targetUrl.protocol))
    return `unsupported reference scheme ${targetUrl.protocol}`;
  const rootUrl = asUrl(rootLocation);
  if (rootUrl.protocol !== 'file:' && targetUrl.protocol === 'file:')
    return 'a remote specification cannot reference local files';
  if (isWithin(targetUrl, directoryOf(rootUrl))) return undefined;
  if (
    policy.external === 'allow-list' &&
    policy.allow.some((entry) => {
      const prefix = allowPrefix(entry);
      return prefix ? isWithin(targetUrl, prefix) : false;
    })
  )
    return undefined;
  return policy.external === 'allow-list'
    ? 'the target is outside the specification directory and every openapi.references.allow prefix'
    : 'the target is outside the specification directory (set openapi.references.external to "allow-list" and list it in openapi.references.allow)';
}

/** Root-relative locator for provenance, so local absolute paths never reach artifacts. */
export function documentLocator(
  location: string,
  rootLocation: string,
  rootLocator: string,
): string {
  const target = withoutHash(location);
  const root = withoutHash(rootLocation);
  if (
    asUrl(target).toString().toLowerCase() ===
    asUrl(root).toString().toLowerCase()
  )
    return rootLocator;
  if (isUrl(target) || isUrl(root)) return target;
  const relative = path.relative(
    path.dirname(fileURLToPath(asUrl(root))),
    fileURLToPath(asUrl(target)),
  );
  return relative.split(path.sep).join('/');
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split(
    '\n',
  )[0];
}

/**
 * Resolves a specification's external references with json-schema-ref-parser. A guard resolver
 * applies the reference policy, document limit, and size bound before anything is read, and the
 * shared safe parser handles every document. Refusals and failures become diagnostics.
 */
export async function loadDocumentSet(
  rootLocation: string,
  rootLocator: string,
  rootValue: unknown,
  policy: ReferencePolicy,
  fetcher: TextFetcher,
  sourceId?: string,
  rootBytes = Buffer.byteLength(JSON.stringify(rootValue)),
): Promise<DocumentSet> {
  const diagnostics: ExtractionDiagnostic[] = [];
  const failed = new Set<string>();
  /** Requested location → final location, for reference documents that were redirected. */
  const servedFrom = new Map<string, string>();
  let loaded = 1;
  let totalBytes = rootBytes;
  const skippedByLimit: Array<{
    reference: string;
    limit: 'maxDocuments' | 'maxTotalBytes';
    bytes?: number;
  }> = [];
  const diagnostic = (
    code: string,
    message: string,
    reference: string,
    suggestion?: string,
  ): void => {
    diagnostics.push({
      code,
      severity: 'warning',
      message,
      sourceId,
      suggestion,
      details: { reference },
    });
  };
  const locator = (location: string) =>
    documentLocator(location, rootLocation, rootLocator);

  const guard = {
    order: 1,
    canRead: true,
    async read(file: FileInfo): Promise<string> {
      const target = withoutHash(file.url);
      const denial = referenceDenial(target, rootLocation, policy);
      const fail = (
        code: string,
        message: string,
        suggestion?: string,
      ): never => {
        failed.add(target);
        diagnostic(code, message, locator(target), suggestion);
        throw new Error(message);
      };
      const limit = (
        name: 'maxDocuments' | 'maxTotalBytes',
        message: string,
        bytes?: number,
      ): never => {
        failed.add(target);
        const reference = locator(target);
        if (
          !skippedByLimit.some(
            (entry) => entry.reference === reference && entry.limit === name,
          )
        )
          skippedByLimit.push({
            reference,
            limit: name,
            ...(bytes === undefined ? {} : { bytes }),
          });
        throw new Error(message);
      };
      const consume = (text: string): string => {
        const bytes = Buffer.byteLength(text);
        if (totalBytes + bytes > policy.maxTotalBytes)
          limit(
            'maxTotalBytes',
            `External reference ${locator(target)} was not loaded: accepting its ${bytes} bytes would exceed the ${policy.maxTotalBytes}-byte total document budget.`,
            bytes,
          );
        totalBytes += bytes;
        return text;
      };
      if (denial)
        fail(
          'OPENAPI_EXTERNAL_REFERENCE_BLOCKED',
          `External reference ${locator(target)} was not loaded: ${denial}.`,
          'Inline the referenced definitions or allow the location in openapi.references.',
        );
      if (loaded >= policy.maxDocuments)
        limit(
          'maxDocuments',
          `External reference ${locator(target)} was not loaded: the specification already uses ${policy.maxDocuments} documents.`,
        );
      loaded += 1;
      if (!isUrl(target)) {
        try {
          const stat = await fs.stat(target);
          if (stat.size > policy.maxBytes)
            fail(
              'OPENAPI_EXTERNAL_REFERENCE_UNAVAILABLE',
              `External reference ${locator(target)} exceeds ${policy.maxBytes} bytes.`,
            );
          return consume(await fs.readFile(target, 'utf8'));
        } catch (error) {
          if (failed.has(target)) throw error;
          return fail(
            'OPENAPI_EXTERNAL_REFERENCE_UNAVAILABLE',
            `External reference ${locator(target)} could not be read: ${errorMessage(error)}.`,
          );
        }
      }
      const result = await fetcher(target, policy.maxBytes, (next) =>
        referenceDenial(withoutHash(next), rootLocation, policy),
      );
      // A redirect must not escape the policy that admitted the original location.
      if (!result.ok || result.text === undefined)
        fail(
          'OPENAPI_EXTERNAL_REFERENCE_UNAVAILABLE',
          `External reference ${target} could not be loaded: ${result.error ?? `HTTP ${result.status}`}.`,
        );
      // The fetcher refuses disallowed redirect hops itself; this also covers fetchers that follow redirects on their own.
      const escaped =
        withoutHash(result.finalUrl) !== target
          ? referenceDenial(withoutHash(result.finalUrl), rootLocation, policy)
          : undefined;
      if (escaped)
        fail(
          'OPENAPI_EXTERNAL_REFERENCE_UNAVAILABLE',
          `External reference ${target} redirected outside the allowed locations (${escaped}).`,
        );
      if (withoutHash(result.finalUrl) !== target)
        servedFrom.set(target, withoutHash(result.finalUrl));
      return consume(result.text);
    },
  };
  const parser = {
    order: 1,
    canParse: true,
    parse(file: FileInfo): unknown {
      const text =
        typeof file.data === 'string'
          ? file.data
          : Buffer.from(file.data as Uint8Array).toString('utf8');
      try {
        const value = parseDocumentText(text, locator(file.url)).value;
        // The parser keys each document by the requested URL. A redirected document's relative
        // references must still resolve against where it was served, so they are made absolute here;
        // the guard then checks each rebased target like any other reference.
        const served = servedFrom.get(withoutHash(file.url));
        if (!served) return value;
        diagnostics.push({
          code: 'OPENAPI_EXTERNAL_REFERENCE_REDIRECTED',
          severity: 'info',
          message: `External reference ${locator(file.url)} was served from ${served}; its relative references resolve against that location.`,
          sourceId,
          details: { reference: locator(file.url), served },
        });
        return rebaseReferences(value, served);
      } catch (error) {
        failed.add(withoutHash(file.url));
        diagnostic(
          'OPENAPI_EXTERNAL_REFERENCE_UNAVAILABLE',
          errorMessage(error),
          locator(file.url),
        );
        throw error;
      }
    },
  };

  const refParser = new $RefParser();
  await refParser
    .resolve(
      rootLocation,
      structuredClone(rootValue) as object,
      {
        continueOnError: true,
        resolve: {
          file: false,
          http: false,
          external: policy.external !== 'none',
          guard,
        },
        parse: {
          json: false,
          yaml: false,
          text: false,
          binary: false,
          specification: parser,
        },
      } as never,
    )
    .catch((error: unknown) => {
      if (!(error instanceof JSONParserErrorGroup)) throw error;
      // The parser rejects these references before the guard resolver receives them.
      for (const failure of error.errors) {
        if (
          !(failure instanceof ResolverError) ||
          !isUrl(failure.source) ||
          !failure.message.startsWith('Cannot resolve local file "')
        )
          continue;
        const reference = locator(failure.source);
        diagnostic(
          'OPENAPI_EXTERNAL_REFERENCE_BLOCKED',
          `External reference in ${reference} was not loaded: a remote specification cannot reference local files.`,
          reference,
          'Inline the referenced definitions or use a permitted remote location.',
        );
      }
    });

  if (policy.external === 'none') {
    for (const reference of collectExternalReferences(rootValue)) {
      diagnostic(
        'OPENAPI_EXTERNAL_REFERENCE_BLOCKED',
        `External reference ${reference} was not loaded: external references are disabled (openapi.references.external is "none").`,
        reference,
        'Inline the referenced definitions or allow the location in openapi.references.',
      );
    }
  }
  if (skippedByLimit.length) {
    const counts = Object.fromEntries(
      ['maxDocuments', 'maxTotalBytes'].map((limit) => [
        limit,
        skippedByLimit.filter((entry) => entry.limit === limit).length,
      ]),
    );
    const active = Object.entries(counts)
      .filter(([, count]) => count > 0)
      .map(([limit, count]) => `${limit}: ${count}`)
      .join(', ');
    const examples = skippedByLimit
      .slice(0, 3)
      .map((entry) => entry.reference)
      .join(', ');
    diagnostics.push({
      code: 'OPENAPI_REFERENCE_LIMIT_REACHED',
      severity: 'warning',
      message: `Reference limits skipped ${skippedByLimit.length} document(s) (${active}); first: ${examples}. The import is partial and operations behind skipped path items may be missing.`,
      sourceId,
      suggestion:
        'Raise the applicable openapi.references limit only after reviewing the specification size and trust boundary.',
      details: {
        partial: true,
        limits: counts,
        skipped: skippedByLimit,
      },
    });
  }
  const documents = refParser.$refs
    .paths()
    .filter((location) => !failed.has(withoutHash(location)))
    .map(locator);
  return {
    rootLocation,
    refs: refParser.$refs,
    documents: [
      rootLocator,
      ...documents.filter((entry) => entry !== rootLocator),
    ],
    servedFrom,
    diagnostics,
  };
}

/** Rewrites relative non-fragment `$ref` values to absolute URLs against `base`; fragments stay document-local. */
export function rebaseReferences(value: unknown, base: string): unknown {
  if (Array.isArray(value))
    return value.map((item) => rebaseReferences(item, base));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (key === '$ref' && typeof item === 'string' && !item.startsWith('#')) {
        try {
          return [key, new URL(item, base).toString()];
        } catch {
          return [key, item];
        }
      }
      return [key, rebaseReferences(item, base)];
    }),
  );
}

/** External `$ref` strings in a document, in document order. */
function collectExternalReferences(
  value: unknown,
  found: string[] = [],
): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectExternalReferences(item, found);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === '$ref' && typeof item === 'string' && !item.startsWith('#'))
        found.push(item);
      else collectExternalReferences(item, found);
    }
  }
  return [...new Set(found)];
}

export function encodePointer(
  segments: ReadonlyArray<string | number>,
): string {
  return segments
    .map(
      (segment) =>
        `/${String(segment).replaceAll('~', '~0').replaceAll('/', '~1')}`,
    )
    .join('');
}

export interface ResolvedReference {
  value: unknown;
  /** Document location that holds the target, for resolving references nested inside it. */
  location: string;
  /** Canonical target identity, `<locator>#<pointer>`, used for provenance and cycle detection. */
  target: string;
}

export interface ReferenceResult {
  resolved?: ResolvedReference;
  code?: string;
  message?: string;
}

/** Looks up `$ref` values in a resolved document set without any I/O. */
export class ReferenceResolver {
  constructor(
    private readonly set: OpenApiDocumentSet,
    private readonly rootLocator = set.documents[0],
  ) {}

  get rootLocation(): string {
    return this.set.rootLocation;
  }

  resolve(reference: string, base: string): ReferenceResult {
    const hashIndex = reference.indexOf('#');
    const filePart = hashIndex < 0 ? reference : reference.slice(0, hashIndex);
    const pointer = hashIndex < 0 ? '' : reference.slice(hashIndex + 1);
    if (pointer && !pointer.startsWith('/'))
      return {
        code: 'OPENAPI_UNSUPPORTED_REFERENCE',
        message: `Reference ${reference} uses a fragment that is not a JSON pointer.`,
      };
    let location: string;
    try {
      location = !filePart
        ? withoutHash(base)
        : isUrl(filePart) || isUrl(base)
          ? new URL(filePart, base).toString()
          : path.resolve(path.dirname(withoutHash(base)), filePart);
    } catch {
      return {
        code: 'OPENAPI_INVALID_REFERENCE',
        message: `Reference ${reference} is not a valid URI reference.`,
      };
    }
    let value: unknown;
    try {
      value = this.set.refs.get(`${location}#${pointer}`);
    } catch (error) {
      const missingDocument = !this.set.refs.exists(`${location}#`);
      return missingDocument
        ? {
            code: 'OPENAPI_UNRESOLVED_REFERENCE',
            message: `Reference ${reference} points to a document that was not loaded.`,
          }
        : {
            code: 'OPENAPI_MISSING_REFERENCE',
            message: `Reference ${reference} does not resolve to a value (${errorMessage(error)}).`,
          };
    }
    const documentLabel = filePart
      ? documentLocator(location, this.set.rootLocation, this.rootLocator)
      : base === this.set.rootLocation
        ? this.rootLocator
        : documentLocator(base, this.set.rootLocation, this.rootLocator);
    const label = documentLabel === this.rootLocator ? '' : documentLabel;
    return { resolved: { value, location, target: `${label}#${pointer}` } };
  }
}
