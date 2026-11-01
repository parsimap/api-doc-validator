import { canonicalOperationPath } from './evidence/identity.js';
import type { DocumentationContract, Endpoint, RequestInput } from './types.js';

/** A code block an extractor recorded in `contract.source.codeBlocks`. */
export interface RecordedCodeBlock {
  index?: number;
  heading?: string;
  text?: string;
  requestCandidate?: boolean;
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

function absoluteUrl(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

/** Matches concrete documented examples to route templates without conflating unrelated paths. */
export function operationPathsMatch(left: string, right: string): boolean {
  const a = normalizedPath(left).split('/').filter(Boolean);
  const b = normalizedPath(right).split('/').filter(Boolean);
  if (segmentsMatch(a, b)) return true;
  if (absoluteUrl(left) && a.length > b.length)
    return segmentsMatch(a.slice(-b.length), b);
  if (absoluteUrl(right) && b.length > a.length)
    return segmentsMatch(a, b.slice(-a.length));
  return false;
}

/** Whether a parsed request example belongs to the selected operation. */
export function requestMatchesEndpoint(
  request: RequestInput,
  endpoint: Endpoint,
): boolean {
  return (
    String(request.method ?? 'GET').toUpperCase() ===
      endpoint.method.toUpperCase() &&
    operationPathsMatch(request.url ?? '', endpoint.path)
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
 * Request-like code blocks that did not become executable requests. Blocks a request selector
 * excludes and blocks already parsed as response examples are not request examples.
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
      );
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
