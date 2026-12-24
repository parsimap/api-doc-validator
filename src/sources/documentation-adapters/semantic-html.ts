import * as cheerio from '#cheerio';
import type { AnyNode } from 'domhandler';
import {
  extractPreparedDocumentationPage,
  prepareDocumentationPage,
  type ExtractionHints,
} from '../../extract.js';
import type { HtmlExtractionSettings } from '../../configuration/model.js';
import {
  structuredFieldReaders,
  type StructuredFieldReader,
} from '../../structured-fields.js';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  type EvidenceItem,
  type EvidenceSubject,
  type ExtractionDiagnostic,
  type ExtractionResult,
  type SourceDescriptor,
} from '../../evidence/model.js';
import { operationId, stableId } from '../../evidence/identity.js';
import { assertValidExtractionBoundary } from '../../evidence/validate.js';
import { credentialSafeExample } from '../../evidence/credentials.js';
import {
  endpointIdentityCandidates,
  requestMatchesEndpoint,
  requestOperationPath,
  unparsedRequestCodeBlocks,
} from '../../documented-requests.js';
import type {
  DocumentationPage,
  Endpoint,
  JsonValue,
  ParameterContract,
  RequestInput,
  ResponseField,
} from '../../types.js';
import type { DocumentationAdapter } from '../contracts.js';
import { htmlPageSourceDescriptor } from '../../evidence/page-source.js';
import {
  assembleOperationContracts,
  HTTP_METHODS,
  requestExampleSegmentation,
  type PageContract,
  type PageSegmentation,
} from './page-segmentation.js';
export { htmlPageSourceDescriptor } from '../../evidence/page-source.js';

function partitionRequests(
  requests: RequestInput[],
  endpoint: Endpoint,
  servers: readonly string[] | undefined,
  apiBaseUrl?: string | null,
): { matching: RequestInput[]; mismatched: RequestInput[] } {
  const matching: RequestInput[] = [];
  const mismatched: RequestInput[] = [];
  for (const request of requests)
    (requestMatchesEndpoint(request, endpoint, servers, apiBaseUrl)
      ? matching
      : mismatched
    ).push(request);
  return { matching, mismatched };
}

/** Marks evidence from a page section that no single documented operation owns. */
const SHARED_SECTION_METADATA = { 'html:section-scope': 'shared' } as const;

interface EvidenceOptions {
  /** `unresolved`: the page names the subject but does not settle its value. */
  state?: 'unresolved';
  metadata?: Record<string, JsonValue>;
}

function evidenceItem(
  source: SourceDescriptor,
  adapter: DocumentationAdapter,
  subject: EvidenceSubject,
  value: JsonValue | undefined,
  pointer?: string,
  options: EvidenceOptions = {},
): EvidenceItem {
  const id = stableId('evidence', {
    sourceId: source.id,
    subjectId: subject.id,
    modality: 'declared',
    ...(value === undefined ? {} : { value }),
    ...(options.state ? { state: options.state } : {}),
  });
  return {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id,
    subject,
    modality: 'declared',
    state: options.state ?? 'supports',
    ...(value === undefined ? {} : { value }),
    source: { sourceId: source.id, locator: source.locator, pointer },
    provenance: {
      provider: source.provider.name,
      adapter: adapter.name,
      capturedAt: source.capturedAt,
    },
    ...(options.metadata ? { metadata: { ...options.metadata } } : {}),
  };
}

function subject(
  id: string,
  kind: string,
  operation: string,
  property: string,
  path?: Array<string | number>,
): EvidenceSubject {
  return {
    id: `${operation}#${id}`,
    kind,
    operationId: operation,
    property,
    path,
  };
}

function parameterEvidence(
  source: SourceDescriptor,
  adapter: DocumentationAdapter,
  operation: string,
  parameter: ParameterContract,
  index: number,
): EvidenceItem[] {
  const location = parameter.location ?? 'unknown';
  const base = `parameter:${location}:${parameter.name}`;
  const pointer = parameter.evidence?.source
    ? String(parameter.evidence.source)
    : `parameters/${index}`;
  const shared = parameter.evidence?.scope === 'shared';
  const metadata = shared ? SHARED_SECTION_METADATA : undefined;
  // A shared section that does not state a location leaves it open for this operation.
  const locationUnresolved = shared && parameter.location === undefined;
  const values: Array<[string, JsonValue | undefined]> = [
    ['name', parameter.name],
    ['location', locationUnresolved ? undefined : location],
    ['type', parameter.type],
    ['required', parameter.required],
    ['example', credentialSafeExample(parameter.name, parameter.example)],
    ['default', parameter.default],
    ['minimum', parameter.min],
    ['maximum', parameter.max],
    ['enum', parameter.allowedValues],
  ];
  const item = (property: string, value: JsonValue | undefined) =>
    evidenceItem(
      source,
      adapter,
      subject(
        `${base}:${property}`,
        'operation-parameter',
        operation,
        property,
        [location, parameter.name],
      ),
      value,
      pointer,
      {
        metadata,
        ...(value === undefined ? { state: 'unresolved' as const } : {}),
      },
    );
  return values.flatMap(([property, value]) =>
    value !== undefined
      ? [item(property, value)]
      : property === 'location' && locationUnresolved
        ? [item(property, undefined)]
        : [],
  );
}

function responseFieldEvidence(
  source: SourceDescriptor,
  adapter: DocumentationAdapter,
  operation: string,
  field: ResponseField,
  index: number,
): EvidenceItem[] {
  const fieldPath = field.path ?? field.name;
  const base = `response-field:${fieldPath}`;
  const pointer = field.evidence?.source
    ? String(field.evidence.source)
    : `documentedResponseFields/${index}`;
  const values: Array<[string, JsonValue | undefined]> = [
    ['path', field.path ?? undefined],
    ['pathConfidence', field.pathConfidence],
    ['type', field.type],
    ['required', field.required],
  ];
  return values.flatMap(([property, value]) =>
    value === undefined
      ? []
      : [
          evidenceItem(
            source,
            adapter,
            subject(
              `${base}:${property}`,
              'operation-response-field',
              operation,
              property,
              [fieldPath],
            ),
            value,
            pointer,
            {
              metadata:
                field.evidence?.scope === 'shared'
                  ? SHARED_SECTION_METADATA
                  : undefined,
            },
          ),
        ],
  );
}

function completeness(
  contract: ReturnType<typeof extractPreparedDocumentationPage>,
): ExtractionResult['completeness'] {
  if (!contract.isEndpointPage) return 'unavailable';
  const states = Object.values(contract.sourceCompleteness ?? {}).flatMap(
    (entry) =>
      entry && typeof entry === 'object' && 'status' in entry
        ? [String(entry.status)]
        : [],
  );
  return states.length > 0 && states.every((state) => state === 'complete')
    ? 'complete'
    : 'partial';
}

interface ExtractionSourceSummary {
  formatEvidence?: { responseStructureSection?: boolean };
  tables?: Array<{
    heading?: string;
    role?: string;
    normalizedHeaders?: string[];
  }>;
  codeBlocks?: Array<{
    index?: number;
    heading?: string;
    text?: string;
    requestCandidate?: boolean;
    conditionalRequestCommands?: number[];
  }>;
  staticContentLikelyIncomplete?: boolean;
  configuredStructure?: {
    roleSelectors?: {
      unmatched?: Array<{
        kind?: 'section' | 'table' | 'column';
        role?: string;
        selector?: string;
      }>;
      overlaps?: Array<{
        kind?: 'section' | 'table' | 'column';
        roles?: string[];
      }>;
    };
  };
}

interface EndpointBlocks {
  /** Each block as an operation, with the page outside the blocks as shared sections; absent without blocks. */
  segmentation?: PageSegmentation;
  configured: boolean;
  matched: number;
}

type EndpointBlockReader = NonNullable<StructuredFieldReader['endpointBlocks']>;

/**
 * An endpoint block's declared method and path: its attributes, else the identity markup of the
 * first structured-field reader that finds one. Any block, including one an endpoint selector
 * matched, may carry such markup.
 */
function blockIdentity(
  $: cheerio.CheerioAPI,
  element: AnyNode,
  attributes: { method: string; path: string },
  readers: readonly EndpointBlockReader[],
): { method: string; endpointPath: string; source: string } {
  const methodValue = $(element).attr(attributes.method);
  const pathValue = $(element).attr(attributes.path);
  const read =
    methodValue !== undefined && pathValue !== undefined
      ? undefined
      : readers
          .map((blocks) => ({ blocks, found: blocks.identity($, element) }))
          .find(({ found }) => found.method.trim() || found.path.trim());
  return {
    method: String(methodValue ?? read?.found.method ?? '').toUpperCase(),
    endpointPath: String(pathValue ?? read?.found.path ?? '').trim(),
    source:
      methodValue && pathValue
        ? `attribute:${attributes.method}+${attributes.path}`
        : (read?.blocks.source ?? 'structured-fields'),
  };
}

/** Segments a page by its explicit endpoint blocks: DOM containers that each document one operation. */
function endpointBlockSegmentation(
  input: DocumentationPage,
  settings: HtmlExtractionSettings,
): EndpointBlocks {
  const $ = cheerio.load(input.html);
  const methodAttribute = settings.attributes?.method ?? 'data-method';
  const pathAttribute = settings.attributes?.path ?? 'data-path';
  const endpointSelector =
    settings.endpointSelector ??
    settings.structuredFieldSelectors?.endpoint?.container;
  const configured = Boolean(endpointSelector);
  const blockReaders = structuredFieldReaders(settings).flatMap((reader) =>
    reader.endpointBlocks ? [reader.endpointBlocks] : [],
  );
  const matched = $(
    endpointSelector ??
      [
        `[${methodAttribute}][${pathAttribute}]`,
        ...blockReaders.map((blocks) => blocks.selector),
      ].join(', '),
  ).toArray();
  // Nested containers describe the same endpoint block; keep the outermost match.
  const elements = matched.filter(
    (element) =>
      !matched.some((other) => other !== element && $.contains(other, element)),
  );
  const used: typeof elements = [];
  const pages = elements.flatMap((element) => {
    const { method, endpointPath, source } = blockIdentity(
      $,
      element,
      { method: methodAttribute, path: pathAttribute },
      blockReaders,
    );
    const hasIdentity =
      HTTP_METHODS.has(method) &&
      endpointPath.startsWith('/') &&
      !/[<>]/.test(endpointPath);
    if (!hasIdentity && !configured) return [];
    // Block attributes are an explicit identity declaration and outrank identities inferred from examples.
    const hints: ExtractionHints = hasIdentity
      ? {
          endpoint: {
            method,
            path: endpointPath,
            source,
          },
        }
      : {};
    used.push(element);
    return [
      {
        page: { ...input, html: `<main>${$(element).html() ?? ''}</main>` },
        hints,
      },
    ];
  });
  // Without a configured container, a single attributed block is ordinary page content.
  const blockPages = configured || pages.length > 1 ? pages : [];
  if (blockPages.length) $(used).remove();
  return {
    segmentation: blockPages.length
      ? {
          operations: blockPages.map((owned) => ({ owned })),
          shared: { ...input, html: $.html() },
          sharedPage: false,
        }
      : undefined,
    configured,
    matched: elements.length,
  };
}

/**
 * Segments the common reference-card shape that declares a method beside an absolute URL. These
 * cards are identity declarations, not request examples: shell variables in another section are
 * deliberately not expanded to manufacture a contract for them. The URL's origin is recorded as the
 * operation's server, as an OpenAPI server would be, so the identity is the same with or without
 * `apiBaseUrl`; whether a request may be sent to it is decided at planning by the same origin rule
 * as for any declared server.
 */
function methodUrlCardSegmentation(
  input: DocumentationPage,
): PageSegmentation | undefined {
  const $ = cheerio.load(input.html);
  const codeElements = $('code').toArray();
  const cardIndexes = new Set<number>();
  const operations = codeElements.flatMap((element, index) => {
    const raw = $(element).text().trim();
    if (!/^https?:\/\/\S+$/i.test(raw)) return [];
    const method = $(element).prev().text().trim();
    if (!HTTP_METHODS.has(method)) return [];
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return [];
    }
    const path = url.pathname;
    if (!path.startsWith('/') || /[<>]/.test(path)) return [];
    const endpoint = {
      method,
      path,
      source: 'html:method-url-card',
      servers: [url.origin],
    };
    cardIndexes.add(index);
    return [
      {
        endpoint,
        ownsRequest: (request: RequestInput) =>
          requestMatchesEndpoint(request, endpoint, endpoint.servers),
      },
    ];
  });
  const unique = new Map(
    operations.map((operation) => [
      operationId(operation.endpoint.method, operation.endpoint.path),
      operation,
    ]),
  );
  if (!unique.size) return undefined;
  for (const index of cardIndexes) $(codeElements[index]).remove();
  return {
    operations: [...unique.values()],
    shared: { ...input, html: $.html() },
    sharedPage: true,
  };
}

/** Reports page sections attributed to operations as shared evidence, if any were. */
function sharedSectionDiagnostic(
  contracts: readonly PageContract[],
  sourceId: string,
): ExtractionDiagnostic | undefined {
  const sharedParameters = contracts.flatMap((contract) =>
    (contract.parameters ?? []).filter(
      (parameter) => parameter.evidence?.scope === 'shared',
    ),
  );
  const sharedFields = contracts.flatMap((contract) =>
    (contract.documentedResponseFields ?? []).filter(
      (field) => field.evidence?.scope === 'shared',
    ),
  );
  if (!sharedParameters.length && !sharedFields.length) return undefined;
  const operations = contracts.filter((contract) =>
    [
      ...(contract.parameters ?? []),
      ...(contract.documentedResponseFields ?? []),
    ].some((fact) => fact.evidence?.scope === 'shared'),
  );
  const unresolvedLocations = sharedParameters.filter(
    (parameter) => parameter.location === undefined,
  ).length;
  return {
    code: 'SHARED_PAGE_SECTIONS',
    severity: 'info',
    message: `Page sections that no single operation owns were attributed to ${operations.length} operation(s) as shared evidence${unresolvedLocations ? `; ${unresolvedLocations} parameter location(s) the page does not state for each operation were left unresolved` : ''}.`,
    sourceId,
    ...(unresolvedLocations
      ? {
          suggestion:
            'State each parameter location on the page, or give each operation its own endpoint block with its own parameter section.',
        }
      : {}),
    details: {
      operationCount: operations.length,
      operationIds: operations.flatMap((contract) =>
        contract.endpoint
          ? [operationId(contract.endpoint.method, contract.endpoint.path)]
          : [],
      ),
      sharedParameterCount: sharedParameters.length,
      sharedResponseFieldCount: sharedFields.length,
      unresolvedLocationCount: unresolvedLocations,
    },
  };
}

/** Counts request examples found on a page versus those parsed into executable requests. */
export function requestExampleSummary(
  contract: ReturnType<typeof extractPreparedDocumentationPage>,
): { detected: number; parsed: number } {
  const parsed = contract.sampleRequests?.length ?? 0;
  // A partly parsed block contributes each command that failed; a wholly unparsed block counts once.
  const unparsed = unparsedRequestCodeBlocks(contract).reduce(
    (total, block) => total + (block.unparsedRequestCommands?.length || 1),
    0,
  );
  return { detected: parsed + unparsed, parsed };
}

function structuredDiagnostics(
  contract: ReturnType<typeof extractPreparedDocumentationPage>,
  sourceId: string,
): ExtractionDiagnostic[] {
  const diagnostics: ExtractionDiagnostic[] = [];
  const source = (contract.source ?? {}) as ExtractionSourceSummary;
  for (const unmatched of source.configuredStructure?.roleSelectors
    ?.unmatched ?? []) {
    const kind = unmatched.kind ?? 'section';
    diagnostics.push({
      code: `${kind.toUpperCase()}_SELECTOR_NOT_MATCHED`,
      severity: 'warning',
      message: `The configured ${kind} selector for ${unmatched.role ?? 'an unknown role'} matched no element; text matching was used as a fallback.`,
      sourceId,
      suggestion: `Check the selector against the static HTML or remove it to use text matching directly.`,
      details: {
        kind,
        role: unmatched.role ?? '',
        selector: unmatched.selector ?? '',
      },
    });
  }
  for (const overlap of source.configuredStructure?.roleSelectors?.overlaps ??
    []) {
    diagnostics.push({
      code: 'HTML_ROLE_SELECTOR_OVERLAP',
      severity: 'warning',
      message: `One ${overlap.kind ?? 'HTML'} element matched multiple configured roles and was used for none of them.`,
      sourceId,
      suggestion:
        'Make role selectors mutually exclusive within each endpoint container.',
      details: {
        kind: overlap.kind ?? '',
        roles: overlap.roles ?? [],
      },
    });
  }
  const unparsedRequestBlocks = unparsedRequestCodeBlocks(contract);
  if (unparsedRequestBlocks.length) {
    const partial = unparsedRequestBlocks.filter(
      (block) => block.unparsedRequestCommands?.length,
    );
    const commandHints = unparsedRequestBlocks.flatMap((block) =>
      [
        ...String(block.text ?? '').matchAll(
          /^\s*([A-Za-z_][\w-]*)\s*\(\)\s*\{/gm,
        ),
      ].map((match) => ({
        codeBlockIndex: block.index ?? -1,
        command: match[1],
      })),
    );
    diagnostics.push({
      code: 'REQUEST_EXAMPLE_UNPARSED',
      severity: 'warning',
      message: partial.length
        ? `${unparsedRequestBlocks.length} request-like code block(s) could not be parsed as executable examples, ${partial.length} of them only in part; the requests that were parsed are kept.`
        : `${unparsedRequestBlocks.length} request-like code block(s) could not be parsed as executable examples.`,
      sourceId,
      suggestion:
        'Provide a supported cURL, HTTPie, METHOD URL, or origin-bounded URL example, or an adapter for the documented request format.',
      details: {
        count: unparsedRequestBlocks.length,
        codeBlockIndexes: unparsedRequestBlocks.map(
          (block) => block.index ?? -1,
        ),
        ...(commandHints.length ? { commandHints } : {}),
        ...(partial.length
          ? {
              unparsedRequestCommands: partial.map((block) => ({
                codeBlockIndex: block.index ?? -1,
                commandIndexes: block.unparsedRequestCommands ?? [],
              })),
            }
          : {}),
      },
    });
  }

  const conditionalBlocks = (source.codeBlocks ?? []).filter(
    (block) => block.conditionalRequestCommands?.length,
  );
  if (conditionalBlocks.length)
    diagnostics.push({
      code: 'REQUEST_EXAMPLE_CONDITIONAL',
      severity: 'info',
      message: `${conditionalBlocks.length} code block(s) contain request commands that run only after an earlier command fails (after \`||\`); they were not used as executable examples.`,
      sourceId,
      suggestion:
        'Document the fallback request as its own example if it should be validated independently.',
      details: {
        conditionalRequestCommands: conditionalBlocks.map((block) => ({
          codeBlockIndex: block.index ?? -1,
          commandIndexes: block.conditionalRequestCommands ?? [],
        })),
      },
    });

  const unsupportedParameterTables = (source.tables ?? [])
    .map((table, index) => ({ table, index }))
    .filter(
      ({ table }) =>
        table.role === 'parameters' &&
        /parameter|request|query|header/i.test(table.heading ?? '') &&
        !(table.normalizedHeaders ?? []).includes('name'),
    );
  if (unsupportedParameterTables.length) {
    diagnostics.push({
      code: 'UNSUPPORTED_PARAMETER_TABLE_HEADERS',
      severity: 'warning',
      message: `${unsupportedParameterTables.length} parameter-like table(s) did not expose a recognized name column.`,
      sourceId,
      suggestion:
        'Configure html.tableColumns aliases, use a recognized parameter-name header, or register a documentation adapter.',
      details: {
        count: unsupportedParameterTables.length,
        tableIndexes: unsupportedParameterTables.map(({ index }) => index),
      },
    });
  }

  const unsupportedResponseTables = (source.tables ?? [])
    .map((table, index) => ({ table, index }))
    .filter(
      ({ table }) =>
        table.role === 'response' &&
        !['name', 'path'].some((column) =>
          (table.normalizedHeaders ?? []).includes(column),
        ),
    );
  if (unsupportedResponseTables.length) {
    diagnostics.push({
      code: 'UNSUPPORTED_RESPONSE_TABLE_HEADERS',
      severity: 'warning',
      message: `${unsupportedResponseTables.length} response table(s) did not expose a recognized field name or path column.`,
      sourceId,
      suggestion:
        'Configure html.responseTableColumns aliases for this layout or register a documentation adapter.',
      details: {
        count: unsupportedResponseTables.length,
        tableIndexes: unsupportedResponseTables.map(({ index }) => index),
      },
    });
  }

  if (
    source.formatEvidence?.responseStructureSection &&
    !(contract.documentedResponseFields ?? []).length &&
    !contract.documentedResponse
  ) {
    diagnostics.push({
      code: 'RESPONSE_HIERARCHY_UNAVAILABLE',
      severity: 'warning',
      message:
        'A response-structure section was found, but no response field hierarchy could be reconstructed.',
      sourceId,
      operationId: contract.endpoint
        ? operationId(contract.endpoint.method, contract.endpoint.path)
        : undefined,
      suggestion:
        'Use explicit field paths, nested list structure, or an adapter for this response layout.',
    });
  }

  const distinctAlternatives = endpointIdentityCandidates(contract);
  if (distinctAlternatives.size > 1) {
    diagnostics.push({
      code: 'MULTIPLE_ENDPOINT_CANDIDATES',
      severity: 'warning',
      message: `Multiple endpoint identities were detected; one candidate was selected deterministically.`,
      sourceId,
      operationId: contract.endpoint
        ? operationId(contract.endpoint.method, contract.endpoint.path)
        : undefined,
      suggestion:
        'Split the page into explicit endpoint blocks or provide an adapter that can return multiple operation candidates.',
      details: { candidateCount: distinctAlternatives.size },
    });
  }
  return diagnostics;
}

/**
 * Method and path evidence for request examples an endpoint block shows for another operation. The
 * block is that operation's only documentation on the page, and it belongs to a different one, so no
 * candidate is emitted; planning lists each one as an operation without a contract instead of
 * dropping it. Examples outside every block become candidates with shared sections instead.
 */
function excludedRequestIdentityEvidence(
  source: SourceDescriptor,
  requests: RequestInput[],
  endpoint: Endpoint,
  servers: readonly string[] | undefined,
  apiBaseUrl: string | null | undefined,
  existing: readonly EvidenceItem[],
): EvidenceItem[] {
  const known = new Set(existing.map((item) => item.id));
  const items: EvidenceItem[] = [];
  for (const request of requests) {
    const method = String(request.method ?? 'GET').toUpperCase();
    if (!HTTP_METHODS.has(method) || !request.url) continue;
    const path = requestOperationPath(request, endpoint, servers, apiBaseUrl);
    const operation = operationId(method, path);
    const pointer = String(request.evidence?.source ?? 'request');
    for (const item of [
      evidenceItem(
        source,
        semanticHtmlAdapter,
        subject('method', 'operation', operation, 'method'),
        method,
        pointer,
      ),
      evidenceItem(
        source,
        semanticHtmlAdapter,
        subject('path', 'operation', operation, 'path'),
        path,
        pointer,
      ),
    ]) {
      if (known.has(item.id)) continue;
      known.add(item.id);
      items.push(item);
    }
  }
  return items;
}

export const semanticHtmlAdapter: DocumentationAdapter = {
  name: 'html-semantic',
  version: '1.0.0',
  canHandle(input) {
    const contentType = input.contentType?.toLowerCase() ?? '';
    const htmlLike =
      contentType.includes('html') ||
      /<(?:html|body|main|h1|title)\b/i.test(input.html);
    return htmlLike
      ? { score: 0.5, reason: 'input contains static HTML markup' }
      : false;
  },
  async extract(input, context) {
    const source = htmlPageSourceDescriptor(input, context);
    const settings = context.htmlSettings ?? {};
    const prepared = prepareDocumentationPage(input, settings);
    const wholeContract = extractPreparedDocumentationPage(
      prepared.page,
      settings,
      { apiBaseUrl: context.apiBaseUrl },
    );
    const blocks = endpointBlockSegmentation(prepared.page, settings);
    const detectedCards = blocks.segmentation
      ? undefined
      : methodUrlCardSegmentation(prepared.page);
    // Cards yield to request examples the page states outside them (#160). Only examples that name
    // their own method count: a method-less URL is admitted only when `apiBaseUrl` is configured,
    // and the operations a page declares must not depend on that run option (#189).
    const cardlessContract = detectedCards?.shared
      ? extractPreparedDocumentationPage(detectedCards.shared, settings, {
          apiBaseUrl: null,
        })
      : undefined;
    const cards = cardlessContract?.sampleRequests?.length
      ? undefined
      : detectedCards;
    const segmentation =
      blocks.segmentation ??
      cards ??
      requestExampleSegmentation(
        prepared.page,
        wholeContract,
        context.apiBaseUrl,
        settings,
      );
    const contracts = segmentation
      ? assembleOperationContracts(segmentation, settings, context.apiBaseUrl)
      : [wholeContract];
    const sharedPage = segmentation?.sharedPage ?? false;
    const blockCount = blocks.segmentation?.operations.length ?? 0;
    const cardCount = cards?.operations.length ?? 0;
    const diagnostics: ExtractionDiagnostic[] = [];
    const evidence: EvidenceItem[] = [];
    const candidates: ExtractionResult['operationCandidates'] = [];

    if (prepared.contentSelectorMatched === false) {
      diagnostics.push({
        code: 'CONTENT_SELECTOR_NOT_MATCHED',
        severity: 'warning',
        message:
          'The configured content selector matched no element; the whole page was extracted instead.',
        sourceId: source.id,
        suggestion:
          'Check html.contentSelector against the static HTML or choose a different profile.',
        details: { contentSelector: settings.contentSelector ?? '' },
      });
    }
    if (blocks.configured && blocks.matched === 0) {
      diagnostics.push({
        code: 'ENDPOINT_SELECTOR_NOT_MATCHED',
        severity: 'warning',
        message:
          'The configured endpoint selector matched no element; the page was extracted as one block.',
        sourceId: source.id,
        suggestion: 'Check html.endpointSelector against the static HTML.',
        details: { endpointSelector: settings.endpointSelector ?? '' },
      });
    }
    if (prepared.ignoredElementCount) {
      diagnostics.push({
        code: 'IGNORED_REGIONS_REMOVED',
        severity: 'info',
        message: `${prepared.ignoredElementCount} element(s) matched configured ignore selectors and were excluded.`,
        sourceId: source.id,
        details: { count: prepared.ignoredElementCount },
      });
    }

    if (blockCount) {
      diagnostics.push({
        code: 'MULTIPLE_ENDPOINT_BLOCKS',
        severity: 'info',
        message: `${blockCount} explicit endpoint blocks were extracted independently.`,
        sourceId: source.id,
        details: { operationCount: blockCount },
      });
    }
    if (cardCount) {
      diagnostics.push({
        code: 'METHOD_URL_CARDS',
        severity: 'info',
        message: `${cardCount} method-and-URL card(s) were extracted as operation identities.`,
        sourceId: source.id,
        details: { operationCount: cardCount },
      });
    }
    // Every contract on a shared page reads the same sections, so page diagnostics are reported once.
    // The page no longer selects one of its operations, so the selection warning does not apply.
    if (sharedPage)
      diagnostics.push(
        ...structuredDiagnostics(wholeContract, source.id).filter(
          (diagnostic) => diagnostic.code !== 'MULTIPLE_ENDPOINT_CANDIDATES',
        ),
      );
    const sharedDiagnostic = sharedSectionDiagnostic(contracts, source.id);
    if (sharedDiagnostic) diagnostics.push(sharedDiagnostic);

    for (const contract of contracts) {
      const contractDiagnostics = sharedPage
        ? []
        : structuredDiagnostics(contract, source.id);
      if (contract.endpoint && contract.sampleRequests?.length) {
        const { matching, mismatched } = partitionRequests(
          contract.sampleRequests,
          contract.endpoint,
          contract.servers,
          context.apiBaseUrl,
        );
        if (mismatched.length) {
          contract.sampleRequests = matching;
          evidence.push(
            ...excludedRequestIdentityEvidence(
              source,
              mismatched,
              contract.endpoint,
              contract.servers,
              context.apiBaseUrl,
              evidence,
            ),
          );
          diagnostics.push({
            code: 'REQUEST_EXAMPLE_OPERATION_MISMATCH',
            severity: 'warning',
            message: `${mismatched.length} parsed request example(s) were excluded because their method or path did not match the selected operation.`,
            sourceId: source.id,
            operationId: operationId(
              contract.endpoint.method,
              contract.endpoint.path,
            ),
            suggestion:
              'Split the page into explicit endpoint blocks or configure html.endpointSelector so each request example has one operation owner.',
            details: { count: mismatched.length },
          });
        }
      }
      if (!contract.endpoint) {
        diagnostics.push({
          code: 'NO_ENDPOINT_IDENTITY',
          severity: 'warning',
          message:
            'No endpoint method and path could be identified in the static HTML.',
          sourceId: source.id,
          suggestion:
            'Provide explicit endpoint evidence or use a documentation adapter for this format.',
        });
      } else {
        const operation = operationId(
          contract.endpoint.method,
          contract.endpoint.path,
        );
        const duplicate = candidates.some(
          (candidate) => candidate.id === operation,
        );
        if (duplicate) {
          diagnostics.push({
            code: 'DUPLICATE_OPERATION_BLOCK',
            severity: 'warning',
            message:
              'A later endpoint block resolved to an operation identity already emitted by this source.',
            sourceId: source.id,
            operationId: operation,
            suggestion: 'Give each endpoint block a unique method and path.',
          });
          continue;
        }
        const evidenceStart = evidence.length;
        evidence.push(
          evidenceItem(
            source,
            semanticHtmlAdapter,
            subject('method', 'operation', operation, 'method'),
            contract.endpoint.method,
            String(contract.endpoint.evidence?.source ?? 'endpoint'),
          ),
          evidenceItem(
            source,
            semanticHtmlAdapter,
            subject('path', 'operation', operation, 'path'),
            contract.endpoint.path,
            String(contract.endpoint.evidence?.source ?? 'endpoint'),
          ),
        );
        // A declared server origin is identity-level evidence, like an OpenAPI `servers` entry.
        if (contract.servers?.length)
          evidence.push(
            evidenceItem(
              source,
              semanticHtmlAdapter,
              subject('servers', 'operation-servers', operation, 'servers'),
              [...contract.servers],
              String(contract.endpoint.evidence?.source ?? 'endpoint'),
            ),
          );
        if (!contract.isEndpointPage) {
          diagnostics.push({
            code: 'INSUFFICIENT_ENDPOINT_EVIDENCE',
            severity: 'warning',
            message:
              'An endpoint identity was found, but no supporting request, parameter, or response evidence was extracted.',
            sourceId: source.id,
            operationId: operationId(
              contract.endpoint.method,
              contract.endpoint.path,
            ),
          });
          diagnostics.push(...contractDiagnostics);
          continue;
        }
        if (contract.service)
          evidence.push(
            evidenceItem(
              source,
              semanticHtmlAdapter,
              subject('service', 'operation', operation, 'service'),
              contract.service,
              'title',
            ),
          );
        for (const [index, parameter] of (contract.parameters ?? []).entries())
          evidence.push(
            ...parameterEvidence(
              source,
              semanticHtmlAdapter,
              operation,
              parameter,
              index,
            ),
          );
        for (const [index, field] of (
          contract.documentedResponseFields ?? []
        ).entries())
          evidence.push(
            ...responseFieldEvidence(
              source,
              semanticHtmlAdapter,
              operation,
              field,
              index,
            ),
          );
        candidates.push({
          id: operation,
          contract,
          sourceEvidenceIds: evidence
            .slice(evidenceStart)
            .map((item) => item.id),
          confidence: 'high',
        });
      }
      diagnostics.push(...contractDiagnostics);
    }

    if (wholeContract.source?.staticContentLikelyIncomplete) {
      diagnostics.push({
        code: 'STATIC_HTML_LIKELY_INCOMPLETE',
        severity: 'warning',
        message: 'The static HTML contains very little readable content.',
        sourceId: source.id,
        suggestion:
          'Check whether the documentation is rendered client-side or whether another source is available.',
      });
    }

    const completenessStates = contracts.map(completeness);
    const resultCompleteness: ExtractionResult['completeness'] =
      completenessStates.every((state) => state === 'complete')
        ? 'complete'
        : completenessStates.every((state) => state === 'unavailable')
          ? 'unavailable'
          : 'partial';

    const result: ExtractionResult = {
      source,
      operationCandidates: candidates,
      evidence,
      diagnostics,
      completeness: resultCompleteness,
    };
    assertValidExtractionBoundary(result.source, result.evidence);
    return result;
  },
};
