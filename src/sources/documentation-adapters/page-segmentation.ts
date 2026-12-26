import * as cheerio from '#cheerio';
import type { AnyNode } from 'domhandler';
import {
  extractPreparedDocumentationPage,
  REQUEST_EXAMPLE_PARAMETER_NOTE,
  type ExtractionHints,
} from '../../extract.js';
import type { HtmlExtractionSettings } from '../../configuration/model.js';
import { isSettledLocation } from '../../contracts/parameter-locations.js';
import { operationId } from '../../evidence/identity.js';
import {
  requestMatchesEndpoint,
  requestOperationPath,
} from '../../documented-requests.js';
import type { DocumentationPage, Endpoint, RequestInput } from '../../types.js';

/**
 * How a documentation page divides into operations. A layout-specific segmenter finds the parts;
 * {@link assembleOperationContracts} extracts and combines them the same way for every layout.
 */
export interface PageSegmentation {
  operations: SegmentedOperation[];
  /** Sections no single operation owns. Each operation with an identity reads them as shared evidence. */
  shared?: DocumentationPage;
  /**
   * Every operation reads the whole page, so page-level diagnostics are reported once for the page
   * rather than once per operation.
   */
  sharedPage: boolean;
}

export type EndpointHint = NonNullable<ExtractionHints['endpoint']>;

/** One operation on a segmented page: its own section, its identity, or both. */
export type SegmentedOperation =
  | {
      /** The operation's own section, with any identity its markup declares. */
      owned: { page: DocumentationPage; hints: ExtractionHints };
      endpoint?: undefined;
      ownsRequest?: undefined;
    }
  | {
      owned?: undefined;
      /** The identity the segmenter found without extracting an owned section. */
      endpoint: EndpointHint;
      /** Which request examples in the shared sections document this operation. */
      ownsRequest: (request: RequestInput) => boolean;
    };

export type PageContract = ReturnType<typeof extractPreparedDocumentationPage>;

export const HTTP_METHODS = new Set([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
  'HEAD',
]);

export function endpointHint(
  endpoint: Endpoint,
  fallbackSource: string,
): EndpointHint {
  return {
    method: endpoint.method,
    path: endpoint.path,
    source: String(endpoint.evidence?.source ?? fallbackSource),
  };
}

/**
 * The precedence between an operation's own section and the shared sections it reads:
 *
 * - parameters: an owned parameter wins over a shared one with the same identity, except that a
 *   parameter the owned section shows only in its request example takes the shared section's
 *   documented parameter, with the example's location and value filled in, as a table parameter on
 *   a single page absorbs its request example;
 * - response fields: an owned field wins over a shared one with the same path (or name);
 * - request examples: owned examples first, then the shared examples attributed to the operation;
 * - response examples: owned examples if there are any, otherwise the shared ones.
 *
 * The operation keeps its owned identity, and counts as an endpoint page once it has any evidence.
 */
export function mergeSharedSections(
  owned: PageContract,
  shared: PageContract,
): PageContract {
  const sharedParameters = shared.parameters ?? [];
  const matchedShared = new Set<(typeof sharedParameters)[number]>();
  const ownedParameters = (owned.parameters ?? []).map((parameter) => {
    const sameName = sharedParameters.filter(
      (candidate) =>
        candidate.name === parameter.name && !matchedShared.has(candidate),
    );
    const exact = sameName.find(
      (candidate) => candidate.location === parameter.location,
    );
    const compatible = sameName.filter(
      (candidate) =>
        !isSettledLocation(candidate.location) ||
        !isSettledLocation(parameter.location),
    );
    const documented =
      exact ?? (compatible.length === 1 ? compatible[0] : undefined);
    if (!documented) return parameter;
    matchedShared.add(documented);
    if (parameter.evidence?.note !== REQUEST_EXAMPLE_PARAMETER_NOTE)
      return parameter;
    return {
      ...documented,
      location: isSettledLocation(documented.location)
        ? documented.location
        : parameter.location,
      example: documented.example ?? parameter.example,
    };
  });
  const fieldPaths = new Set(
    (owned.documentedResponseFields ?? []).map(
      (field) => field.path ?? field.name,
    ),
  );
  const parameters = [
    ...ownedParameters,
    ...sharedParameters.filter((parameter) => !matchedShared.has(parameter)),
  ];
  const documentedResponseFields = [
    ...(owned.documentedResponseFields ?? []),
    ...(shared.documentedResponseFields ?? []).filter(
      (field) => !fieldPaths.has(field.path ?? field.name),
    ),
  ];
  const sampleRequests = [
    ...(owned.sampleRequests ?? []),
    ...(shared.sampleRequests ?? []),
  ];
  const sampleResponses = owned.sampleResponses?.length
    ? owned.sampleResponses
    : (shared.sampleResponses ?? []);
  return {
    ...owned,
    parameters,
    documentedResponseFields,
    sampleRequests,
    sampleResponses,
    isEndpointPage:
      owned.isEndpointPage ||
      Boolean(
        owned.endpoint &&
        (parameters.length ||
          documentedResponseFields.length ||
          sampleRequests.length ||
          sampleResponses.length),
      ),
  };
}

/**
 * Extracts each operation of a segmented page. An owned section is extracted on its own. When the
 * page has shared sections, each operation with an identity also reads them, with shared facts
 * marked as such, and the two are combined by {@link mergeSharedSections}. An operation without an
 * owned section is the shared reading alone.
 */
export function assembleOperationContracts(
  segmentation: PageSegmentation,
  settings: HtmlExtractionSettings,
  apiBaseUrl: string | null | undefined,
): PageContract[] {
  const owned = segmentation.operations.map((operation) =>
    operation.owned
      ? extractPreparedDocumentationPage(operation.owned.page, settings, {
          ...operation.owned.hints,
          apiBaseUrl,
        })
      : undefined,
  );
  // How each operation with an identity reads the shared sections.
  const readers = segmentation.operations.map((operation, index) => {
    if (operation.endpoint) return operation;
    const contract = owned[index];
    const endpoint = contract?.endpoint;
    if (!endpoint) return undefined;
    return {
      endpoint: endpointHint(endpoint, 'endpoint'),
      ownsRequest: (request: RequestInput) =>
        requestMatchesEndpoint(request, endpoint, contract.servers, apiBaseUrl),
    };
  });
  const operationCount = readers.filter(Boolean).length;
  return segmentation.operations.flatMap((_operation, index) => {
    const contract = owned[index];
    const reader = readers[index];
    if (!segmentation.shared || !reader) return contract ? [contract] : [];
    const shared = extractPreparedDocumentationPage(
      segmentation.shared,
      settings,
      {
        endpoint: reader.endpoint,
        apiBaseUrl,
        sharedSections: { operationCount, ownsRequest: reader.ownsRequest },
      },
    );
    return [contract ? mergeSharedSections(contract, shared) : shared];
  });
}

/**
 * Segments a page without endpoint blocks by the operations its parsed request examples document,
 * the selected operation first. An example for the selected operation's path with another method
 * documents that method on this page, as when a page shows GET and POST forms of one endpoint. An
 * example for another path may only refer to an operation documented elsewhere, so it stays with the
 * selected operation, which excludes it and lists its identity without a contract. A page that
 * documents a single operation is not segmented.
 *
 * When each operation's request examples sit in a container of their own, such as one tab per
 * method, that container is the operation's owned section, so the response examples inside it stay
 * with that operation; the rest of the page is shared. Otherwise every operation reads the whole
 * page.
 */
export function requestExampleSegmentation(
  page: DocumentationPage,
  contract: PageContract,
  apiBaseUrl: string | null | undefined,
  settings: HtmlExtractionSettings = {},
): PageSegmentation | undefined {
  const endpoint = contract.endpoint;
  if (!endpoint) return undefined;
  const servers = contract.servers;
  const selected = operationId(endpoint.method, endpoint.path);
  const hints = new Map([[selected, endpointHint(endpoint, 'endpoint')]]);
  const sameEndpointMethod = (request: RequestInput): string | undefined => {
    if (requestMatchesEndpoint(request, endpoint, servers, apiBaseUrl))
      return undefined;
    const method = String(request.method ?? 'GET').toUpperCase();
    if (!HTTP_METHODS.has(method) || !request.url) return undefined;
    const path = requestOperationPath(request, endpoint, servers, apiBaseUrl);
    return path === endpoint.path ? method : undefined;
  };
  for (const request of contract.sampleRequests ?? []) {
    const method = sameEndpointMethod(request);
    if (!method) continue;
    const id = operationId(method, endpoint.path);
    if (!hints.has(id))
      hints.set(id, {
        method,
        path: endpoint.path,
        source: String(request.evidence?.source ?? 'request'),
      });
  }
  if (hints.size < 2) return undefined;
  const owner = (request: RequestInput): string => {
    const method = sameEndpointMethod(request);
    return method ? operationId(method, endpoint.path) : selected;
  };
  const containers = requestContainers(
    page,
    contract.sampleRequests ?? [],
    owner,
    settings,
  );
  if (containers && [...hints.keys()].every((id) => containers.owned.has(id)))
    return {
      sharedPage: true,
      shared: containers.shared,
      operations: [...hints].map(([id, hint]) => ({
        owned: {
          page: containers.owned.get(id) as DocumentationPage,
          hints: { endpoint: hint },
        },
      })),
    };
  return {
    sharedPage: true,
    shared: page,
    operations: [...hints].map(([id, hint]) => ({
      endpoint: hint,
      ownsRequest: (request: RequestInput) => owner(request) === id,
    })),
  };
}

/**
 * For each operation, the outermost element around its request examples that holds no other
 * operation's request example, and the page without those elements. Undefined when an example
 * cannot be located, when an operation's examples have no such wrapper of their own (the example
 * blocks are plain siblings), or when configured example selectors change how code blocks are
 * numbered.
 */
function requestContainers(
  page: DocumentationPage,
  requests: readonly RequestInput[],
  owner: (request: RequestInput) => string,
  settings: HtmlExtractionSettings,
):
  | { owned: Map<string, DocumentationPage>; shared: DocumentationPage }
  | undefined {
  if (settings.requestExampleSelector || settings.responseExampleSelector)
    return undefined;
  const $ = cheerio.load(page.html);
  const blocks = $('pre').toArray();
  const byOperation = new Map<string, AnyNode[]>();
  for (const request of requests) {
    const index = /^code:(\d+)$/.exec(String(request.evidence?.source ?? ''));
    const block = index ? blocks[Number(index[1])] : undefined;
    if (!block) return undefined;
    const id = owner(request);
    byOperation.set(id, [...(byOperation.get(id) ?? []), block]);
  }
  const others = (id: string) =>
    [...byOperation].flatMap(([other, list]) => (other === id ? [] : list));
  const owned = new Map<string, AnyNode>();
  for (const [id, list] of byOperation) {
    const foreign = others(id);
    let container: AnyNode | undefined;
    for (let node = list[0].parent; node && node.type === 'tag';) {
      const element = node;
      const holdsForeign = foreign.some((block) => $.contains(element, block));
      if (holdsForeign || ['body', 'html', 'main'].includes(element.name))
        break;
      container = element;
      node = element.parent;
    }
    if (!container || !list.every((block) => $.contains(container, block)))
      return undefined;
    owned.set(id, container);
  }
  const pages = new Map(
    [...owned].map(([id, element]) => [
      id,
      { ...page, html: `<main>${$(element).html() ?? ''}</main>` },
    ]),
  );
  $([...owned.values()]).remove();
  return { owned: pages, shared: { ...page, html: $.html() } };
}
