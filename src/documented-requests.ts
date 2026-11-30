import { canonicalOperationPath } from './evidence/identity.js';
import type { DocumentationContract, Endpoint, RequestInput } from './types.js';

/** A code block an extractor recorded in `contract.source.codeBlocks`. */
export interface RecordedCodeBlock {
  index?: number;
  heading?: string;
  text?: string;
  requestCandidate?: boolean;
  /** Request commands in a multi-request block that could not be parsed while others were. */
  unparsedRequestCommands?: number[];
  /** Request commands that run only after an earlier command fails, such as after `||`. */
  conditionalRequestCommands?: number[];
}

type ContractEvidenceView = Pick<
  DocumentationContract,
  'endpoint' | 'sampleRequests' | 'sampleResponses' | 'source'
>;

function normalizedPath(rawUrlOrPath: string): string {
  let path: string;
  try {
    path = new URL(rawUrlOrPath, 'http://relative.invalid').pathname;
  } catch {
    path = rawUrlOrPath.split('?')[0].split('#')[0];
  }
  try {
    path = decodeURIComponent(path);
  } catch {
    /* keep the encoded path */
  }
  path = canonicalOperationPath(path.replace(/\/{2,}/g, '/'));
  if (!path.startsWith('/')) path = `/${path}`;
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

function templateSegment(segment: string): boolean {
  return /^\{[A-Za-z_][A-Za-z0-9_.-]*\}$/.test(segment);
}

function segmentsMatch(left: string[], right: string[]): boolean {
  return (
    left.length === right.length &&
    left.every(
      (segment, index) =>
        segment === right[index] ||
        templateSegment(segment) ||
        templateSegment(right[index]),
    )
  );
}

function absoluteUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

function pathSegments(value: string): string[] {
  return normalizedPath(value).split('/').filter(Boolean);
}

function matchesKnownServerBase(
  requestUrl: string,
  endpointPath: string,
  servers: readonly string[],
  requireSameOrigin: boolean,
): boolean {
  const request = absoluteUrl(requestUrl);
  if (!request) return false;
  const requestSegments = pathSegments(requestUrl);
  const endpointSegments = pathSegments(endpointPath);
  return servers.some((serverValue) => {
    const server = absoluteUrl(serverValue);
    if (!server || (requireSameOrigin && server.origin !== request.origin))
      return false;
    const baseSegments = pathSegments(server.pathname);
    if (
      baseSegments.some(templateSegment) ||
      requestSegments.length !== baseSegments.length + endpointSegments.length
    )
      return false;
    return (
      baseSegments.every(
        (segment, index) => requestSegments[index] === segment,
      ) &&
      segmentsMatch(
        requestSegments.slice(baseSegments.length),
        endpointSegments,
      )
    );
  });
}

/**
 * The operation path a parsed request example names when it was excluded from the selected operation:
 * the selected path when only the method differs; otherwise the request path below a known server base
 * (same origin for documented servers, any origin for the configured API base URL); otherwise its whole
 * path. A concrete path is returned as written, never turned into a template.
 */
export function requestOperationPath(
  request: RequestInput,
  endpoint: Endpoint,
  servers: readonly string[] = [],
  apiBaseUrl?: string | null,
): string {
  const requestUrl = request.url ?? '';
  if (
    requestMatchesEndpoint(
      { ...request, method: endpoint.method },
      endpoint,
      servers,
      apiBaseUrl,
    )
  )
    return endpoint.path;
  const url = absoluteUrl(requestUrl);
  const bases: Array<[string, boolean]> = [
    ...servers.map((server): [string, boolean] => [server, true]),
    ...(apiBaseUrl ? [[apiBaseUrl, false] as [string, boolean]] : []),
  ];
  const segments = pathSegments(requestUrl);
  for (const [serverValue, requireSameOrigin] of url ? bases : []) {
    const server = absoluteUrl(serverValue);
    if (!server || (requireSameOrigin && server.origin !== url?.origin))
      continue;
    const base = pathSegments(server.pathname);
    if (
      base.length &&
      !base.some(templateSegment) &&
      segments.length > base.length &&
      base.every((segment, index) => segments[index] === segment)
    )
      return `/${segments.slice(base.length).join('/')}`;
  }
  return normalizedPath(requestUrl);
}

/** Matches concrete documented examples to route templates without conflating unrelated paths. */
export function operationPathsMatch(left: string, right: string): boolean {
  return segmentsMatch(pathSegments(left), pathSegments(right));
}

/** Whether a parsed request example belongs to the selected operation. */
export function requestMatchesEndpoint(
  request: RequestInput,
  endpoint: Endpoint,
  servers: readonly string[] = [],
  apiBaseUrl?: string | null,
): boolean {
  if (
    String(request.method ?? 'GET').toUpperCase() !==
    endpoint.method.toUpperCase()
  )
    return false;
  const requestUrl = request.url ?? '';
  return (
    operationPathsMatch(requestUrl, endpoint.path) ||
    matchesKnownServerBase(requestUrl, endpoint.path, servers, true) ||
    (apiBaseUrl
      ? matchesKnownServerBase(requestUrl, endpoint.path, [apiBaseUrl], false)
      : false)
  );
}

function codeReferences(items: readonly object[] | undefined): Set<string> {
  return new Set(
    (items ?? [])
      .map((item) =>
        String(
          (item as { evidence?: { source?: unknown } }).evidence?.source ?? '',
        ),
      )
      .filter((reference) => reference.startsWith('code:')),
  );
}

/**
 * Request-like code blocks that did not become executable requests, in whole or in part. Blocks a
 * request selector excludes and blocks already parsed as response examples are not request examples.
 */
export function unparsedRequestCodeBlocks(
  contract: ContractEvidenceView,
): RecordedCodeBlock[] {
  const blocks =
    ((contract.source ?? {}) as { codeBlocks?: RecordedCodeBlock[] })
      .codeBlocks ?? [];
  const parsedRequestBlocks = codeReferences(contract.sampleRequests);
  const parsedResponseBlocks = codeReferences(contract.sampleResponses);
  return blocks.filter((block) => {
    const reference = `code:${block.index}`;
    if (block.requestCandidate === false || parsedResponseBlocks.has(reference))
      return false;
    const looksLikeRequest =
      /request|example/i.test(block.heading ?? '') ||
      /\bcurl\b|\b(?:GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/i.test(
        block.text ?? '',
      ) ||
      /^\s*https?\s+/i.test(block.text ?? '') ||
      /^\s*https?:\/\//i.test(block.text ?? '');
    if (block.unparsedRequestCommands?.length) return true;
    // A block whose only requests are conditional fallbacks was read; it is reported as conditional.
    if (block.conditionalRequestCommands?.length) return false;
    return looksLikeRequest && !parsedRequestBlocks.has(reference);
  });
}

/** Distinct `METHOD path` identities the page offered for its operation, including the parsed requests. */
export function endpointIdentityCandidates(
  contract: ContractEvidenceView,
): Set<string> {
  const alternatives =
    (
      contract.endpoint as
        { alternatives?: Array<{ method?: string; raw?: string }> } | undefined
    )?.alternatives ?? [];
  const requestIdentities = (contract.sampleRequests ?? []).map(
    (request) =>
      `${String(request.method ?? 'GET').toUpperCase()} ${normalizedPath(request.url ?? '')}`,
  );
  return new Set([
    ...alternatives.map(
      (candidate) =>
        `${String(candidate.method ?? '?').toUpperCase()} ${normalizedPath(candidate.raw ?? '?')}`,
    ),
    ...requestIdentities,
  ]);
}

/**
 * Why a request synthesized from the documented path cannot stand in for the published example, or
 * null when it can. Without a parsed example, synthesis is safe only when the page offered no request
 * the extractor failed to read and named one operation: otherwise the guess may be a different
 * request, or a different operation, than the one documented.
 */
export function synthesizedBaselineBlocker(
  contract: ContractEvidenceView,
): string | null {
  if (contract.sampleRequests?.length) return null;
  const unparsed = unparsedRequestCodeBlocks(contract).length;
  if (unparsed) {
    return `The page shows ${unparsed} request example(s) that could not be parsed, so no request was synthesized in their place. Add a manual contract with requestExamples, or an adapter for this request format.`;
  }
  const candidates = endpointIdentityCandidates(contract).size;
  if (candidates > 1) {
    return `The page names ${candidates} candidate operations and no request example was parsed, so no request was synthesized. Split the page with html.endpointSelector, or add a manual contract.`;
  }
  return null;
}
