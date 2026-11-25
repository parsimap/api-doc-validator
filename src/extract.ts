import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import type { AnyNode } from 'domhandler';
import { normalizeWhitespace, safeJsonParse, unique } from './util.js';
import { parseRequestBlock } from './request-parser.js';
import {
  deriveSemanticAssertions,
  parseParameterTokenSection,
  parseResponseFieldTokenSection,
} from './html-sections.js';
import { normalizeDocumentedValue } from './value-normalization.js';
import {
  arrayContainerPath,
  canonicalPath,
  pathSegments,
} from './path-model.js';
import type {
  DocumentedResponseSample,
  DocumentationContract,
  DocumentationPage,
  Endpoint,
  Evidence,
  JsonValue,
  ParameterContract,
  RequestInput,
  ResponseField,
  SemanticToken,
} from './types.js';
import type {
  HeadingRole,
  HtmlExtractionSettings,
  ParameterColumnRole,
  ResponseColumnRole,
} from './configuration/model.js';

interface Cell {
  text: string;
  code: string[];
}
interface ParsedTable {
  index: number;
  heading: string;
  role: 'parameters' | 'response' | 'application-status' | 'unclassified';
  headers: string[];
  rawHeaders: string[];
  rows: Cell[][];
}
interface CodeText {
  index: number;
  heading: string;
  text: string;
  requestCandidate?: boolean;
  responseCandidate?: boolean;
}
interface RequestExample extends RequestInput {
  method: string;
  url: string;
  heading: string;
  evidence: Evidence & { source: string };
}
interface ResponseExample extends DocumentedResponseSample {
  heading: string;
  evidence: Evidence;
}
interface EndpointCandidate {
  method: string;
  raw: string;
  source: string;
}
interface DiscoveredEndpoint extends Endpoint {
  raw: string;
  alternatives: Array<{ method?: string; raw: string; source: string }>;
}
interface BehavioralStatement {
  text: string;
  evidence: Evidence;
}

interface SelectorMatchIssue {
  kind: 'section' | 'table' | 'column';
  role?: string;
  selector?: string;
  roles?: string[];
}

interface SelectorMatchSummary {
  unmatched: SelectorMatchIssue[];
  overlaps: SelectorMatchIssue[];
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];
const METHOD_PATH_RE = new RegExp(
  `\\b(${METHODS.join('|')})\\s+((?:https?:\\/\\/[^\\s"'<>]+)|(?:\\/[A-Za-z0-9_./:{}?&=%+,-]+))`,
  'ig',
);
const URL_RE = /https?:\/\/[A-Za-z0-9._~:/?#\[\]@!$&()*+,;=%\-]+/gi;
const STATUS_LITERAL_RE = /\b[A-Z][A-Z0-9_]{1,79}\b/g;

const HEADER_ALIASES: Record<ParameterColumnRole, string[]> = {
  name: ['parameter', 'parameter name', 'name', 'param', 'key'],
  type: ['type', 'datatype', 'data type'],
  required: ['required', 'mandatory', 'optional'],
  description: ['description', 'details', 'meaning'],
  example: ['example', 'sample', 'example value'],
  default: ['default', 'default value'],
  allowed: ['allowed', 'allowed values', 'enum', 'values'],
  location: ['location', 'in'],
  min: ['minimum', 'min'],
  max: ['maximum', 'max'],
};

// Response-table columns. Order matters for substring matching: "field path" is a path column.
const RESPONSE_HEADER_ALIASES: Array<[ResponseColumnRole, string[]]> = [
  ['path', ['path', 'field path', 'json path', 'jsonpath']],
  [
    'name',
    [
      'field',
      'field name',
      'name',
      'property',
      'parameter',
      'key',
      'attribute',
    ],
  ],
  ['type', ['type', 'datatype', 'data type']],
  ['required', ['required', 'mandatory', 'optional', 'always present']],
  ['description', ['description', 'details', 'meaning']],
  ['example', ['example', 'sample', 'example value']],
];

const DEFAULT_HEADINGS: Record<HeadingRole, RegExp> = {
  request: /^request/i,
  requiredParameters: /^required\s+parameters?$/i,
  optionalParameters: /^optional\s+parameters?$/i,
  responseSchema: /^response\s+(?:structure|schema)$/i,
};
const RESPONSE_TABLE_HEADING = /^response\b/i;
// The first column of a table that lists application status values rather than response fields.
const STATUS_VALUE_HEADER =
  /^(?:application\s+|response\s+)?(?:status|state|result)(?:\s+(?:code|value))?s?$|^(?:code|value)s?$/;

function normalizedLabel(text: string): string {
  return normalizeWhitespace(text).toLowerCase();
}

function exactAlias<Role extends string>(
  normalized: string,
  configured: Partial<Record<Role, string[]>> = {},
): Role | undefined {
  for (const [role, aliases] of Object.entries(configured) as Array<
    [Role, string[] | undefined]
  >) {
    if ((aliases ?? []).some((alias) => normalizedLabel(alias) === normalized))
      return role;
  }
  return undefined;
}

function canonicalHeader(
  text: string,
  configured?: HtmlExtractionSettings['tableColumns'],
): string {
  const normalized = normalizedLabel(text);
  const explicit = exactAlias<ParameterColumnRole>(normalized, configured);
  if (explicit) return explicit;
  // Exact labels win before substrings, so "Minimum" is min rather than location (via "in").
  const roles = Object.entries(HEADER_ALIASES);
  return (
    roles.find(([, aliases]) => aliases.includes(normalized))?.[0] ??
    roles.find(([, aliases]) =>
      aliases.some((alias) => normalized.includes(alias)),
    )?.[0] ??
    normalized
  );
}

function canonicalResponseHeader(
  text: string,
  configured?: HtmlExtractionSettings['responseTableColumns'],
): string {
  const normalized = normalizedLabel(text);
  const explicit = exactAlias<ResponseColumnRole>(normalized, configured);
  if (explicit) return explicit;
  for (const [key, aliases] of RESPONSE_HEADER_ALIASES) {
    if (aliases.some((alias) => normalized === alias)) return key;
  }
  for (const [key, aliases] of RESPONSE_HEADER_ALIASES) {
    if (aliases.some((alias) => normalized.includes(alias))) return key;
  }
  return normalized;
}

type HeadingMatcher = (text: string) => boolean;

function headingMatcher(
  role: HeadingRole,
  settings: HtmlExtractionSettings,
): HeadingMatcher {
  const aliases = (settings.headings?.[role] ?? []).map(normalizedLabel);
  return (text) =>
    DEFAULT_HEADINGS[role].test(text) ||
    aliases.includes(normalizedLabel(text));
}

function isResponseTableHeading(
  heading: string,
  settings: HtmlExtractionSettings,
): boolean {
  return (
    RESPONSE_TABLE_HEADING.test(heading) ||
    headingMatcher('responseSchema', settings)(heading)
  );
}

function nearestHeading($: CheerioAPI, el: AnyNode): string {
  let current = $(el);
  while (current.length) {
    const heading = current.prevAll('h1,h2,h3,h4,h5,h6').first();
    if (heading.length) return normalizeWhitespace(heading.text());
    current = current.parent();
  }
  return '';
}

function scopedMatches($: CheerioAPI, selector: string): AnyNode[] {
  const root = ($('main').length ? $('main') : $('body')).first();
  return root.find(selector).addBack(selector).toArray();
}

function outermost(elements: AnyNode[], $: CheerioAPI): AnyNode[] {
  return elements.filter(
    (element) =>
      !elements.some(
        (other) => other !== element && $.contains(other, element),
      ),
  );
}

function selectorMatchesByRole(
  $: CheerioAPI,
  kind: SelectorMatchIssue['kind'],
  selectors: Record<string, string | undefined>,
  summary: SelectorMatchSummary,
): {
  byRole: Map<string, Set<AnyNode>>;
  rolesByElement: Map<AnyNode, string[]>;
  matchedRoles: Set<string>;
} {
  const byRole = new Map<string, Set<AnyNode>>();
  const rolesByElement = new Map<AnyNode, string[]>();
  const matchedRoles = new Set<string>();
  for (const [role, selector] of Object.entries(selectors)) {
    if (!selector) continue;
    const matches = scopedMatches($, selector);
    if (!matches.length) {
      summary.unmatched.push({ kind, role, selector });
      continue;
    }
    matchedRoles.add(role);
    const selected = new Set(matches);
    byRole.set(role, selected);
    for (const element of selected)
      rolesByElement.set(element, [
        ...(rolesByElement.get(element) ?? []),
        role,
      ]);
  }
  for (const [element, roles] of rolesByElement) {
    if (roles.length < 2) continue;
    summary.overlaps.push({ kind, roles: [...roles].sort() });
    for (const role of roles) byRole.get(role)?.delete(element);
  }
  return { byRole, rolesByElement, matchedRoles };
}

function normalizeType(value?: string): string | undefined {
  const t = normalizeWhitespace(value).toLowerCase();
  if (!t) return undefined;
  if (/bool/.test(t)) return 'boolean';
  if (/int|integer|long/.test(t)) return 'integer';
  if (/float|double|number|decimal/.test(t)) return 'number';
  if (/array|list|\[\]/.test(t)) return 'array';
  if (/object|json/.test(t)) return 'object';
  if (/string|text|char/.test(t)) return 'string';
  return t;
}

function parseRequired(value?: string, headerText = ''): boolean | undefined {
  const v = normalizeWhitespace(value).toLowerCase();
  const h = normalizeWhitespace(headerText).toLowerCase();
  if (/optional/.test(h)) {
    if (/^(yes|true|1)$/i.test(v)) return false;
    if (/^(no|false|0)$/i.test(v)) return true;
  }
  if (/^(yes|required|true|1)$/i.test(v)) return true;
  if (/^(no|optional|false|0)$/i.test(v)) return false;
  if (/optional/.test(v)) return false;
  if (/required|mandatory/.test(v)) return true;
  return undefined;
}

function extractDefault(text: string): string | undefined {
  const m = String(text).match(
    /default(?:\s+value)?\s*[:=]?\s*[`"']?([^,;\s`"']+)/i,
  );
  // Sentence punctuation after the value ("Default: 20.") is not part of it.
  return m?.[1].replace(/(?<=\w)[.)]+$/, '');
}

function extractAllowedValues(
  text: string,
  codeValues: string[] = [],
): string[] {
  const out = [...codeValues];
  const m = String(text).match(
    /(?:allowed values?|values?|enum)\s*[:=]?\s*([^.;\n]+)/i,
  );
  if (m) {
    for (const token of m[1].split(/[,|]/)) {
      const cleaned = normalizeWhitespace(token).replace(/^[`"']|[`"']$/g, '');
      if (/^[\w.-]+$/u.test(cleaned)) out.push(cleaned);
    }
  }
  return unique(out);
}

function inferLocation(
  name: string,
  endpointPath: string,
  examples: RequestExample[],
  explicit?: string,
  fallback: string | null = 'query',
): string | undefined {
  const e = normalizeWhitespace(explicit).toLowerCase();
  if (/path/.test(e)) return 'path';
  if (/head/.test(e)) return 'header';
  if (/body|json|payload/.test(e)) return 'body';
  if (/query/.test(e)) return 'query';
  if (
    endpointPath &&
    new RegExp(`[{:][^}]*${name}[^}]*[}]|:${name}(?:/|$)`, 'i').test(
      endpointPath,
    )
  )
    return 'path';
  for (const ex of examples) {
    try {
      if (new URL(ex.url).searchParams.has(name)) return 'query';
    } catch {
      /* keep the default query location for an unparseable example */
    }
  }
  return fallback ?? undefined;
}

/**
 * A response-section table that lists status values and their meanings (`Status | Description`)
 * documents application statuses, not response fields. A table with a type column but no recognized
 * field column stays a response-field table, so an unrecognized field layout is still reported.
 */
function isApplicationStatusTable(headers: string[]): boolean {
  if (
    headers.includes('name') ||
    headers.includes('path') ||
    headers.includes('type')
  )
    return false;
  return STATUS_VALUE_HEADER.test(headers[0] ?? '');
}

// eslint-disable-next-line complexity,max-lines-per-function -- one precedence pass assigns selector, alias, and heuristic table roles together
function parseTables(
  $: CheerioAPI,
  settings: HtmlExtractionSettings,
  selectorSummary: SelectorMatchSummary,
): ParsedTable[] {
  const tables: ParsedTable[] = [];
  const tableSelectors = selectorMatchesByRole(
    $,
    'table',
    settings.selectors?.tables ?? {},
    selectorSummary,
  );
  const parameterColumnSelectors = selectorMatchesByRole(
    $,
    'column',
    settings.selectors?.columns?.parameters ?? {},
    selectorSummary,
  );
  const responseColumnSelectors = selectorMatchesByRole(
    $,
    'column',
    settings.selectors?.columns?.responseFields ?? {},
    selectorSummary,
  );
  // eslint-disable-next-line max-lines-per-function -- one table is classified and normalized without duplicating its DOM traversal
  $('table').each((index, table) => {
    const rows: Cell[][] = [];
    $(table)
      .find('tr')
      .each((_, tr) => {
        const cells = $(tr)
          .find('th,td')
          .map((__, td) => ({
            text: normalizeWhitespace($(td).text()),
            code: $(td)
              .find('code')
              .map((___, c) => normalizeWhitespace($(c).text()))
              .get(),
          }))
          .get();
        if (cells.length) rows.push(cells);
      });
    if (rows.length < 2) return;
    const rawHeaders = rows[0].map((c) => c.text);
    const heading = nearestHeading($, table);
    const responseSection = isResponseTableHeading(heading, settings);
    const heuristicHeaders = rawHeaders.map((header) =>
      responseSection
        ? canonicalResponseHeader(header, settings.responseTableColumns)
        : canonicalHeader(header, settings.tableColumns),
    );
    const inferredRole = responseSection
      ? isApplicationStatusTable(heuristicHeaders)
        ? 'application-status'
        : 'response'
      : 'parameters';
    const configuredRoles = [
      ['parameters', 'parameters'],
      ['responseFields', 'response'],
      ['applicationStatuses', 'application-status'],
    ] as const;
    const selectedRoles = configuredRoles.filter(([configuredRole]) =>
      [...(tableSelectors.byRole.get(configuredRole) ?? [])].some(
        (element) =>
          element === table ||
          $.contains(element, table) ||
          $.contains(table, element),
      ),
    );
    const inferredConfiguredRole =
      inferredRole === 'response'
        ? 'responseFields'
        : inferredRole === 'application-status'
          ? 'applicationStatuses'
          : 'parameters';
    const role =
      selectedRoles.length === 1
        ? selectedRoles[0][1]
        : selectedRoles.length > 1 ||
            tableSelectors.matchedRoles.has(inferredConfiguredRole)
          ? 'unclassified'
          : inferredRole;
    if (selectedRoles.length > 1)
      selectorSummary.overlaps.push({
        kind: 'table',
        roles: selectedRoles.map(([selectedRole]) => selectedRole),
      });

    const headerElements = $(table).find('tr').first().find('th,td').toArray();
    const columnSelectors =
      role === 'response'
        ? responseColumnSelectors
        : role === 'parameters'
          ? parameterColumnSelectors
          : undefined;
    const headers = rawHeaders.map((header, headerIndex) => {
      if (!columnSelectors)
        return role === 'response'
          ? canonicalResponseHeader(header, settings.responseTableColumns)
          : canonicalHeader(header, settings.tableColumns);
      const headerElement = headerElements[headerIndex];
      const selected = [...columnSelectors.byRole.entries()]
        .filter(([, elements]) =>
          [...elements].some(
            (element) =>
              element === headerElement ||
              $.contains(element, headerElement) ||
              $.contains(headerElement, element),
          ),
        )
        .map(([selectedRole]) => selectedRole);
      if (selected.length === 1) return selected[0];
      if (selected.length > 1) {
        selectorSummary.overlaps.push({ kind: 'column', roles: selected });
        return normalizedLabel(header);
      }
      const fallback =
        role === 'response'
          ? canonicalResponseHeader(header, settings.responseTableColumns)
          : canonicalHeader(header, settings.tableColumns);
      return columnSelectors.matchedRoles.has(fallback)
        ? normalizedLabel(header)
        : fallback;
    });
    tables.push({
      index,
      heading,
      role,
      headers,
      rawHeaders,
      rows: rows.slice(1),
    });
  });
  return tables;
}

/**
 * A documented bound cell, kept verbatim for declared-type normalization. Cells that say there is
 * no bound (empty, a dash, "n/a", "none") are absent rather than invented.
 */
function tableBound(cell: Cell | undefined): string | undefined {
  const text = normalizeWhitespace(cell?.text);
  return !text || /^(?:[-–—]|n\/?a|none|no limit|unbounded)$/i.test(text)
    ? undefined
    : text;
}

function tableParameters(tables: ParsedTable[]): ParameterContract[] {
  const params: ParameterContract[] = [];
  for (const table of tables) {
    if (table.role !== 'parameters' || !table.headers.includes('name'))
      continue;
    for (const cells of table.rows) {
      const get = (key: string): Cell | undefined => {
        const i = table.headers.indexOf(key);
        return i >= 0 ? cells[i] : undefined;
      };
      const name = normalizeWhitespace(get('name')?.text).replace(
        /^[-`]|[-`]$/g,
        '',
      );
      if (!name || name.length > 100) continue;
      const description = get('description')?.text ?? '';
      const requiredCell = get('required');
      const descriptionDeclaresValues = /(?:allowed values?|enum|one of)/i.test(
        description,
      );
      const allowed = extractAllowedValues(
        get('allowed')?.text ?? description,
        [
          ...(get('allowed')?.code ?? []),
          ...(descriptionDeclaresValues
            ? (get('description')?.code ?? [])
            : []),
        ],
      );
      params.push({
        name,
        type: normalizeType(get('type')?.text),
        required: parseRequired(
          requiredCell?.text,
          (() => {
            const i = table.headers.indexOf('required');
            return i >= 0 ? table.rawHeaders[i] : '';
          })(),
        ),
        description,
        example: get('example')?.text || undefined,
        default: get('default')?.text || extractDefault(description),
        allowedValues: allowed.length ? allowed : undefined,
        min: tableBound(get('min')),
        max: tableBound(get('max')),
        location: get('location')?.text || undefined,
        evidence: {
          class: 'documented',
          source: `table:${table.index}`,
          heading: table.heading,
        },
      });
    }
  }
  return params;
}

function getCodeBlocks(
  $: CheerioAPI,
  settings: HtmlExtractionSettings,
): CodeText[] {
  const requestSelector = settings.requestExampleSelector;
  const responseSelector = settings.responseExampleSelector;
  if (!requestSelector && !responseSelector) {
    return $('pre')
      .map((index, pre) => {
        const raw = (
          $(pre).find('code').length
            ? $(pre).find('code').text()
            : $(pre).text()
        ).trim();
        return raw
          ? { index, heading: nearestHeading($, pre), text: raw }
          : null;
      })
      .get()
      .filter((item): item is CodeText => Boolean(item));
  }
  const selector = ['pre', requestSelector, responseSelector]
    .filter(Boolean)
    .join(', ');
  const matched = $(selector).toArray();
  // A configured container and the <pre> inside it describe the same example; keep the outermost.
  const outermost = matched.filter(
    (element) =>
      !matched.some((other) => other !== element && $.contains(other, element)),
  );
  // The kept outermost node is classified by the selector whether it matches the node, a container around it, or a <code> inside it.
  const within = (element: AnyNode, target?: string): boolean =>
    Boolean(target) &&
    ($(element).is(target) ||
      $(element).closest(target).length > 0 ||
      $(element).find(target).length > 0);
  return outermost
    .map((element, index): CodeText | null => {
      const node = $(element);
      const codeText =
        node.is('pre') && node.find('code').length
          ? node.find('code').text()
          : node.find('pre').length
            ? node.find('pre').text()
            : node.text();
      const raw = codeText.trim();
      if (!raw) return null;
      return {
        index,
        heading: nearestHeading($, element),
        text: raw,
        requestCandidate: requestSelector
          ? within(element, requestSelector)
          : true,
        responseCandidate: responseSelector
          ? within(element, responseSelector)
          : true,
      };
    })
    .filter((item): item is CodeText => Boolean(item));
}

function getInlineCode($: CheerioAPI): CodeText[] {
  return $('code')
    .map((index, el) => {
      if ($(el).closest('pre').length) return null;
      const text = normalizeWhitespace($(el).text());
      return text ? { index, heading: nearestHeading($, el), text } : null;
    })
    .get()
    .filter((item): item is CodeText => Boolean(item));
}

// eslint-disable-next-line max-lines-per-function -- one recursive DOM walk keeps token ordering and list depth together
function collectSemanticTokens(
  $: CheerioAPI,
  roots?: AnyNode[],
): SemanticToken[] {
  const semanticRoots =
    roots ??
    ([$('main').first()[0] ?? $('body').first()[0]].filter(
      Boolean,
    ) as AnyNode[]);
  const tokens: SemanticToken[] = [];
  if (!semanticRoots.length) return tokens;

  // eslint-disable-next-line complexity -- tag-specific tokenization stays in one recursive traversal
  function walk(
    node: AnyNode,
    context: { listDepth: number } = { listDepth: 0 },
  ): void {
    if (!node) return;
    if (node.type === 'text') {
      const text = normalizeWhitespace(node.data ?? '');
      if (text)
        tokens.push({ kind: 'text', text, listDepth: context.listDepth });
      return;
    }
    if (node.type !== 'tag') return;
    const tag = String(node.name ?? '').toLowerCase();
    if (
      [
        'script',
        'style',
        'noscript',
        'template',
        'svg',
        'button',
        'select',
        'option',
      ].includes(tag)
    )
      return;
    if (/^h[1-6]$/.test(tag)) {
      const text = normalizeWhitespace($(node).text());
      if (text)
        tokens.push({
          kind: 'heading',
          level: Number(tag.slice(1)),
          text,
          listDepth: context.listDepth,
        });
      return;
    }
    if (tag === 'pre') {
      const text = (
        $(node).find('code').length
          ? $(node).find('code').text()
          : $(node).text()
      ).trim();
      if (text)
        tokens.push({ kind: 'pre', text, listDepth: context.listDepth });
      return;
    }
    if (tag === 'code') {
      const text = normalizeWhitespace($(node).text());
      if (text)
        tokens.push({ kind: 'code', text, listDepth: context.listDepth });
      return;
    }
    if (tag === 'input') {
      const value = $(node).attr('value');
      if (value)
        tokens.push({
          kind: 'text',
          text: normalizeWhitespace(value),
          listDepth: context.listDepth,
        });
      return;
    }

    const nextContext =
      tag === 'li' ? { ...context, listDepth: context.listDepth + 1 } : context;
    for (const child of node.children ?? []) walk(child, nextContext);
  }

  for (const root of semanticRoots) walk(root);
  return tokens;
}

function selectedSectionTokens(
  $: CheerioAPI,
  settings: HtmlExtractionSettings,
  summary: SelectorMatchSummary,
): Map<HeadingRole, SemanticToken[]> {
  const selections = selectorMatchesByRole(
    $,
    'section',
    settings.selectors?.sections ?? {},
    summary,
  );
  const out = new Map<HeadingRole, SemanticToken[]>();
  for (const [role, elements] of selections.byRole) {
    if (!selections.matchedRoles.has(role)) continue;
    out.set(
      role as HeadingRole,
      collectSemanticTokens($, outermost([...elements], $)),
    );
  }
  return out;
}

function sectionTokens(
  tokens: SemanticToken[],
  matches: HeadingMatcher,
): SemanticToken[] {
  const start = tokens.findIndex(
    (t) => t.kind === 'heading' && matches(t.text),
  );
  if (start < 0) return [];
  const level = tokens[start].level;
  let end = tokens.length;
  for (let i = start + 1; i < tokens.length; i++) {
    if (tokens[i].kind === 'heading' && tokens[i].level <= level) {
      end = i;
      break;
    }
  }
  return tokens.slice(start + 1, end);
}

function semanticParameters(
  tokens: SemanticToken[],
  settings: HtmlExtractionSettings,
  selected: Map<HeadingRole, SemanticToken[]>,
): { parameters: ParameterContract[]; sectionsPresent: boolean } {
  const generalTokens =
    selected.get('request') ??
    sectionTokens(tokens, headingMatcher('request', settings));
  const requiredTokens =
    selected.get('requiredParameters') ??
    sectionTokens(tokens, headingMatcher('requiredParameters', settings));
  const optionalTokens =
    selected.get('optionalParameters') ??
    sectionTokens(tokens, headingMatcher('optionalParameters', settings));
  const general = parseParameterTokenSection(generalTokens, undefined).map(
    (p) => ({
      ...p,
      evidence: { class: 'documented', source: 'section:request' },
    }),
  );
  const required = parseParameterTokenSection(requiredTokens, true).map(
    (p) => ({
      ...p,
      evidence: { class: 'documented', source: 'section:required-parameters' },
    }),
  );
  const optional = parseParameterTokenSection(optionalTokens, false).map(
    (p) => ({
      ...p,
      evidence: { class: 'documented', source: 'section:optional-parameters' },
    }),
  );
  const parameters = [...general];
  for (const parameter of [...required, ...optional]) {
    const index = parameters.findIndex(
      (candidate) => candidate.name === parameter.name,
    );
    if (index < 0) parameters.push(parameter);
    else parameters[index] = { ...parameters[index], ...parameter };
  }
  return {
    parameters,
    sectionsPresent: Boolean(
      generalTokens.length || requiredTokens.length || optionalTokens.length,
    ),
  };
}

function semanticResponseFields(
  tokens: SemanticToken[],
  settings: HtmlExtractionSettings,
  selected: Map<HeadingRole, SemanticToken[]>,
): { fields: ResponseField[]; sectionPresent: boolean } {
  const responseTokens =
    selected.get('responseSchema') ??
    sectionTokens(tokens, headingMatcher('responseSchema', settings));
  const fields = parseResponseFieldTokenSection(responseTokens).map((f) => ({
    ...f,
    evidence: { class: 'documented', source: 'section:response-structure' },
  }));
  return { fields, sectionPresent: Boolean(responseTokens.length) };
}

/** Path segments with every placeholder (`{id}`, `:id`) reduced to `{}`. */
function templateSegments(path: string): string[] {
  return path
    .split('?')[0]
    .split('/')
    .filter(Boolean)
    .map((segment) =>
      /^\{[^}]+\}$|^:[A-Za-z0-9_]+$/.test(segment) ? '{}' : segment,
    );
}

/**
 * Whether `candidate` names the same path as the template, allowing one of them to omit a
 * leading base path and a placeholder in either to stand for any one segment.
 */
function samePathTemplate(template: string, candidate: string): boolean {
  const a = templateSegments(template);
  const b = templateSegments(candidate);
  const [longer, shorter] = a.length >= b.length ? [a, b] : [b, a];
  if (!shorter.length) return false;
  const offset = longer.length - shorter.length;
  return shorter.every(
    (segment, i) =>
      segment === longer[offset + i] ||
      segment === '{}' ||
      longer[offset + i] === '{}',
  );
}

function pathOf(raw: string): string {
  try {
    const pathname = new URL(raw).pathname;
    try {
      return decodeURIComponent(pathname);
    } catch {
      return pathname;
    }
  } catch {
    return raw.split('?')[0];
  }
}

/** Whether `raw` names no origin (a bare path) or the same origin as `templateUrl`. */
function sameOriginOrRelative(raw: string, templateUrl: string): boolean {
  try {
    return new URL(raw).origin === new URL(templateUrl).origin;
  } catch {
    return true;
  }
}

interface TemplateMethodEvidence {
  method: string;
  source: string;
  raw: string;
}

/**
 * The method evidence the page states for a URL template shown in inline code: the first
 * `METHOD /path` declaration for the same path, and the first request example for it. Absolute URLs
 * count only on the template's origin, so an example for another host cannot decide the method.
 */
function templateMethodEvidence(
  templateUrl: string,
  text: string,
  codeText: Array<{ text: string; source: string }>,
  examples: RequestExample[],
): {
  declaration?: TemplateMethodEvidence;
  example?: TemplateMethodEvidence;
} {
  const path = pathOf(templateUrl);
  const matches = (raw: string): boolean =>
    sameOriginOrRelative(raw, templateUrl) &&
    samePathTemplate(path, pathOf(raw));
  const sources = [
    ...codeText.map((item) => ({ value: item.text, source: item.source })),
    ...text.split('\n').map((value) => ({ value, source: 'page-text' })),
  ];
  let declaration: TemplateMethodEvidence | undefined;
  for (const { value, source } of sources) {
    // `-X PUT https://…` inside a command is a request example, not a declaration.
    const match = [...String(value).matchAll(METHOD_PATH_RE)].find(
      (m) =>
        matches(m[2]) &&
        !/(?:^|\s)(?:-X|--request)[\s=]*$/i.test(
          String(value).slice(0, m.index),
        ),
    );
    if (match) {
      declaration = { method: match[1].toUpperCase(), source, raw: match[2] };
      break;
    }
  }
  const request = examples.find((candidate) => matches(candidate.url));
  const example = request && {
    method: request.method,
    source: request.evidence?.source ?? 'example',
    raw: request.url,
  };
  return { declaration, example };
}

function inlineTemplateEndpoint(
  text: string,
  codeBlocks: CodeText[],
  inlineCode: CodeText[],
  examples: RequestExample[],
): DiscoveredEndpoint | null {
  const explicitTemplate = inlineCode
    .map((item) => ({
      ...item,
      raw: item.text.match(/https?:\/\/[^\s"'<>]+/i)?.[0],
    }))
    .find(
      (item) => item.raw && /\{[^}]+\}|:[A-Za-z0-9_]+(?:\/|$)/.test(item.raw),
    );
  if (!explicitTemplate) return null;
  const path = pathOf(explicitTemplate.raw);
  const { declaration, example } = templateMethodEvidence(
    explicitTemplate.raw,
    text,
    [
      ...codeBlocks.map((block) => ({
        ...block,
        source: `code:${block.index}`,
      })),
      ...inlineCode.map((item) => ({
        ...item,
        source: `inline-code:${item.index}`,
      })),
    ],
    examples,
  );
  // A template without a stated method is not an operation identity: defaulting to GET would
  // invent one. Discovery falls back to the page's examples and declarations instead. An explicit
  // declaration outranks an example; when they disagree, the declaration is kept and also listed
  // as an alternative, so the conflict is reported rather than settled silently.
  const chosen = declaration ?? example;
  if (!chosen) return null;
  const conflicting =
    declaration && example && declaration.method !== example.method;
  return {
    method: chosen.method,
    path,
    raw: explicitTemplate.raw,
    evidence: {
      class: 'documented',
      source: `inline-code:${explicitTemplate.index}`,
    },
    alternatives: [
      ...(conflicting
        ? [
            {
              method: declaration.method,
              raw: declaration.raw,
              source: declaration.source,
            },
          ]
        : []),
      ...examples.map((candidate) => ({
        method: candidate.method,
        raw: candidate.url,
        source: candidate.evidence?.source ?? 'example',
      })),
    ],
  };
}

function discoverEndpoint(
  text: string,
  codeBlocks: CodeText[],
  inlineCode: CodeText[],
  examples: RequestExample[],
): DiscoveredEndpoint | null {
  const template = inlineTemplateEndpoint(
    text,
    codeBlocks,
    inlineCode,
    examples,
  );
  if (template) return template;

  if (examples.length) {
    const first = examples[0];
    try {
      const u = new URL(first.url);
      let examplePath = u.pathname;
      try {
        examplePath = decodeURIComponent(u.pathname);
      } catch {
        /* keep encoded path */
      }
      return {
        method: first.method,
        path: examplePath,
        raw: `${u.origin}${u.pathname}`,
        evidence: {
          class: 'documented',
          source: first.evidence?.source ?? 'example',
        },
        alternatives: [],
      };
    } catch {
      /* fall through */
    }
  }

  const candidates: EndpointCandidate[] = [];
  const scan = (value: string, source: string): void => {
    for (const m of String(value).matchAll(METHOD_PATH_RE))
      candidates.push({ method: m[1].toUpperCase(), raw: m[2], source });
  };
  for (const block of codeBlocks) scan(block.text, `code:${block.index}`);
  for (const line of text.split('\n')) scan(line, 'page-text');
  if (!candidates.length) return null;

  const preferred = candidates.find((c) => /^\//.test(c.raw)) ?? candidates[0];
  let path = preferred.raw;
  try {
    const pathname = new URL(preferred.raw).pathname;
    try {
      path = decodeURIComponent(pathname);
    } catch {
      path = pathname;
    }
  } catch {
    path = preferred.raw.split('?')[0];
  }
  return {
    method: preferred.method,
    path,
    raw: preferred.raw,
    evidence: { class: 'documented', source: preferred.source },
    alternatives: candidates,
  };
}

// One list for both predicates, so a representation the word test accepts is also one a body can be.
const BINARY_REPRESENTATIONS = String.raw`binary|blob|byte\s+array|raw\s+bytes|octet-stream`;
const BINARY_WORD = new RegExp(
  String.raw`\b(?:${BINARY_REPRESENTATIONS})\b`,
  'i',
);
const NOT_JSON = /\bnot\s+(?:an?\s+)?json\b/i;
const BODY_IS_BINARY = new RegExp(
  String.raw`\b(?:response|body|returns?|returned)\b[^.;]*\b(?:${BINARY_REPRESENTATIONS})\b`,
  'i',
);

/**
 * Response-section sentences that state the body is binary: they name a binary representation and
 * either say the body is not JSON or say the response or body is that representation.
 */
function binaryResponseStatements(
  $: CheerioAPI,
  settings: HtmlExtractionSettings,
): string[] {
  const statements: string[] = [];
  $('p,li').each((_, element) => {
    const text = normalizeWhitespace($(element).text());
    if (
      !BINARY_WORD.test(text) ||
      !(NOT_JSON.test(text) || BODY_IS_BINARY.test(text))
    )
      return;
    if (isResponseTableHeading(nearestHeading($, element), settings))
      statements.push(text);
  });
  return statements;
}

/**
 * A binary success body, from an inline `blob`/`binary` marker or, when the page documents no JSON
 * response fields or examples, from an explicit binary statement in the response section.
 */
function documentedBinaryResponse(
  inlineCode: CodeText[],
  codeBlocks: CodeText[],
  statements: string[],
  jsonDocumented: boolean,
): DocumentationContract['documentedResponse'] | undefined {
  const blob = inlineCode.find(
    (item) =>
      /^(?:blob|binary|binary\s+image)$/i.test(
        normalizeWhitespace(item.text),
      ) && /response/i.test(item.heading),
  );
  if (!blob && (jsonDocumented || !statements.length)) return undefined;
  const imageEvidence = /image|\.png\b|\.jpe?g\b|\.webp\b/i.test(
    [
      ...inlineCode.map((item) => `${item.heading} ${item.text}`),
      ...codeBlocks.map((item) => `${item.heading} ${item.text}`),
      ...statements,
    ].join(' '),
  );
  return {
    kind: 'binary',
    type: 'string',
    format: 'binary',
    mediaTypes: [imageEvidence ? 'image/*' : 'application/octet-stream'],
    evidence: { class: 'documented', source: 'section:response' },
  };
}

function uniqueBy<T>(items: T[], keyFn: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = keyFn(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A URL with no path or query: a base URL stated on the page, not a request to document. */
function isBareOrigin(url: string): boolean {
  const u = new URL(url);
  return u.pathname === '/' && !u.search;
}

function extractExamples(
  codeBlocks: CodeText[],
  pageUrl: string,
  apiBaseUrl?: string | null,
): {
  requests: RequestExample[];
  responses: ResponseExample[];
  unparsedRequestCommands: Map<number, number[]>;
} {
  const requests: RequestExample[] = [];
  const responses: ResponseExample[] = [];
  const unparsedRequestCommands = new Map<number, number[]>();
  for (const block of codeBlocks) {
    const parsedBlock =
      block.requestCandidate === false
        ? { requests: [], unparsedCommands: [] }
        : parseRequestBlock(block.text, { apiBaseUrl });
    if (parsedBlock.requests.length) {
      if (parsedBlock.unparsedCommands.length)
        unparsedRequestCommands.set(block.index, parsedBlock.unparsedCommands);
      for (const request of parsedBlock.requests) {
        if (request.source === 'inferred-get' && isBareOrigin(request.url))
          continue;
        if (request.url.startsWith('/'))
          request.url = new URL(request.url, pageUrl).toString();
        requests.push({
          ...request,
          method: request.method ?? 'GET',
          url: request.url,
          heading: block.heading,
          evidence: { class: 'documented', source: `code:${block.index}` },
        });
      }
      continue;
    }
    if (block.responseCandidate === false) continue;
    const parsed = safeJsonParse(block.text);
    if (parsed.ok && parsed.value && typeof parsed.value === 'object') {
      const heading = block.heading.toLowerCase();
      responses.push({
        value: parsed.value,
        heading: block.heading,
        evidence: { class: 'documented', source: `code:${block.index}` },
        likelyResponse: /response|result|output/.test(heading),
      });
    }
  }
  return {
    requests: uniqueBy(requests, (r) => `${r.method} ${r.url}`),
    responses,
    unparsedRequestCommands,
  };
}

function extractStatements($: CheerioAPI): BehavioralStatement[] {
  const statements: BehavioralStatement[] = [];
  $('p,li').each((index, el) => {
    const text = normalizeWhitespace(
      $(el).clone().children('ul,ol').remove().end().text(),
    );
    if (text.length < 15 || text.length > 800) return;
    if (
      /(?:\bif\b|\bwhen\b|\bonly\b|\bdefault\b|\bomit|\bmust\b|\brequired\b|\boptional\b)/i.test(
        text,
      )
    ) {
      statements.push({
        text,
        evidence: { class: 'documented', source: `text:${index}` },
      });
    }
  });
  return statements.slice(0, 100);
}

function contextualStatusLiterals(
  $: CheerioAPI,
  responseFields: ResponseField[],
): string[] {
  const excluded = new Set([...METHODS, 'HTTP', 'HTTPS', 'JSON', 'API', 'URL']);
  const values: string[] = [];
  for (const field of responseFields.filter(
    (f) => (f.path && /(^|\.)status$/i.test(f.path)) || /status/i.test(f.name),
  )) {
    if (field.example && STATUS_LITERAL_RE.test(String(field.example)))
      values.push(String(field.example).replace(/^["']|["']$/g, ''));
    STATUS_LITERAL_RE.lastIndex = 0;
  }
  $('p,li').each((_, el) => {
    const text = normalizeWhitespace($(el).text());
    if (!/(?:\bstatus\b|\bresult\b)/i.test(text)) return;
    for (const literal of text.match(STATUS_LITERAL_RE) ?? []) {
      if (!excluded.has(literal)) values.push(literal);
    }
  });
  return unique(values).slice(0, 100);
}

function successCriteria(
  responseFields: ResponseField[],
  statusLiterals: string[],
): DocumentationContract['successCriteria'] {
  const statusFields = responseFields.filter(
    (f) => /status/i.test(f.name) || (f.path && /(^|\.)status$/i.test(f.path)),
  );
  const statusField = statusFields.find((field) => {
    const segments = pathSegments(field.path ?? field.name);
    return segments.length === 1 && segments[0].kind === 'field';
  });
  if (statusFields.length && !statusField) return { http: '2xx-3xx' };
  const explicitOk =
    statusField?.example && /^OK$/i.test(String(statusField.example))
      ? String(statusField.example).toUpperCase()
      : undefined;
  const successValues = unique(
    [explicitOk, ...statusLiterals.filter((x) => /^OK$/i.test(x))].filter(
      Boolean,
    ),
  );
  if (!successValues.length) return { http: '2xx-3xx' };
  return {
    http: '2xx-3xx',
    applicationStatus: {
      path: statusField?.path ?? null,
      name: statusField?.name ?? 'status',
      pathConfidence: statusField?.pathConfidence ?? 'unresolved',
      successValues,
      failureValues: [] as JsonValue[],
      evidence: statusField?.evidence ?? {
        class: 'documented',
        source: 'response-status-context',
      },
    },
  };
}

function extractReferencedUrls(
  $: CheerioAPI,
  codeBlocks: CodeText[],
  inlineCode: CodeText[],
): string[] {
  const urls: string[] = [];
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href || !/^https?:\/\//i.test(href)) return;
    urls.push(href);
  });
  for (const source of [...codeBlocks, ...inlineCode]) {
    for (const url of source.text.match(URL_RE) ?? [])
      urls.push(url.replace(/[),.;]+$/, ''));
  }
  return unique(urls);
}

function tableResponseFields(tables: ParsedTable[]): ResponseField[] {
  const fields: ResponseField[] = [];
  for (const table of tables) {
    if (
      table.role !== 'response' ||
      !(table.headers.includes('name') || table.headers.includes('path'))
    )
      continue;
    for (const cells of table.rows) {
      const get = (key: string): Cell | undefined => {
        const i = table.headers.indexOf(key);
        return i >= 0 ? cells[i] : undefined;
      };
      const rawPath = normalizeWhitespace(get('path')?.text ?? '').replace(
        /^`|`$/g,
        '',
      );
      const rawName = normalizeWhitespace(get('name')?.text ?? '').replace(
        /^`|`$/g,
        '',
      );
      const pathText = rawPath || (/[.[]/.test(rawName) ? rawName : '');
      const type = normalizeType(get('type')?.text);
      // Only explicit dotted or bracketed paths are trusted; table order never invents a parent.
      const explicit = pathText ? canonicalPath(pathText) : null;
      const path =
        explicit && explicit !== '$'
          ? type === 'array'
            ? arrayContainerPath(explicit)
            : explicit
          : null;
      const name =
        rawName && !/[.[]/.test(rawName)
          ? rawName
          : path
            ? path
                .split('.')
                .at(-1)
                .replace(/(?:\[\])+$/, '')
            : rawName;
      if (!name || name.length > 100) continue;
      const description = get('description')?.text || undefined;
      fields.push({
        name,
        type,
        rawType: get('type')?.text || undefined,
        required: parseRequired(
          get('required')?.text,
          (() => {
            const i = table.headers.indexOf('required');
            return i >= 0 ? table.rawHeaders[i] : '';
          })(),
        ),
        description,
        example: normalizeDocumentedValue(
          get('example')?.text || undefined,
          type,
        ),
        path,
        pathConfidence: path ? 'explicit' : 'unresolved',
        evidence: {
          class: 'documented',
          source: `table:${table.index}`,
          heading: table.heading,
        },
      });
    }
  }
  return fields;
}

function gitBookExample(
  $: CheerioAPI,
  presentation: AnyNode,
): string | undefined {
  const element = $(presentation).find('.openapi-schema-example').first();
  const code = normalizeWhitespace(element.find('code').first().text());
  if (code) return code;
  return (
    normalizeWhitespace(element.text()).replace(/^example:\s*/i, '') ||
    undefined
  );
}

function gitBookType(
  $: CheerioAPI,
  presentation: AnyNode,
): {
  normalized?: string;
  raw?: string;
} {
  const raw = normalizeWhitespace(
    $(presentation).find('.openapi-schema-type').first().text(),
  ).split(' · ')[0];
  return { raw: raw || undefined, normalized: normalizeType(raw) };
}

/** Structured fields rendered by GitBook's OpenAPI block, kept local to the operation block. */
function gitBookOpenApiParameters($: CheerioAPI): ParameterContract[] {
  const parameters: ParameterContract[] = [];
  $('.openapi-section.openapi-parameters').each((sectionIndex, section) => {
    const heading = normalizeWhitespace(
      $(section).find('.openapi-parameters-header-content').first().text(),
    );
    const location = /path/i.test(heading)
      ? 'path'
      : /header/i.test(heading)
        ? 'header'
        : /body|payload/i.test(heading)
          ? 'body'
          : 'query';
    $(section)
      .find('.openapi-schema-presentation')
      .each((fieldIndex, presentation) => {
        const name = normalizeWhitespace(
          $(presentation).find('.openapi-schema-propertyname').first().text(),
        );
        if (!name || parameters.some((parameter) => parameter.name === name))
          return;
        const type = gitBookType($, presentation);
        parameters.push({
          name,
          type: type.normalized,
          rawType: type.raw,
          location,
          required:
            $(presentation).find('.openapi-schema-required').length > 0
              ? true
              : $(presentation).find('.openapi-schema-optional').length > 0
                ? false
                : undefined,
          description:
            normalizeWhitespace(
              $(presentation)
                .find('.openapi-schema-description')
                .first()
                .text(),
            ) || undefined,
          example: gitBookExample($, presentation),
          evidence: {
            class: 'documented',
            source: `gitbook:parameter:${sectionIndex}:${fieldIndex}`,
            heading,
          },
        });
      });
  });
  return parameters;
}

function gitBookPresentationName($: CheerioAPI, presentation: AnyNode): string {
  return normalizeWhitespace(
    $(presentation).find('.openapi-schema-propertyname').first().text(),
  );
}

function gitBookPresentationSegment(
  $: CheerioAPI,
  presentation: AnyNode,
): string {
  const name = gitBookPresentationName($, presentation);
  return gitBookType($, presentation).normalized === 'array'
    ? `${name}[]`
    : name;
}

function gitBookOpenApiResponseFields($: CheerioAPI): ResponseField[] {
  const responseGroups = $('.openapi-section.openapi-responses').find(
    '.openapi-disclosure-group',
  );
  const successful = responseGroups
    .filter(
      (_, group) => $(group).find('.openapi-statuscode-success').length > 0,
    )
    .first();
  const response = successful.length ? successful : responseGroups.first();
  if (!response.length) return [];
  const fields: ResponseField[] = [];
  response.find('.openapi-schema-presentation').each((index, presentation) => {
    const name = gitBookPresentationName($, presentation);
    if (!name) return;
    const segments: string[] = [];
    for (const disclosure of $(presentation)
      .parents('.openapi-disclosure')
      .toArray()
      .reverse()) {
      const ancestorPresentation = $(disclosure)
        .children('.openapi-disclosure-trigger')
        .find('.openapi-schema-presentation')
        .first()[0];
      if (!ancestorPresentation || ancestorPresentation === presentation)
        continue;
      const segment = gitBookPresentationSegment($, ancestorPresentation);
      if (segment) segments.push(segment);
    }
    const ownSegment = gitBookPresentationSegment($, presentation);
    if (!ownSegment) return;
    segments.push(ownSegment);
    const path = canonicalPath(segments.join('.'));
    const type = gitBookType($, presentation);
    const key = `${path}|${type.normalized ?? ''}`;
    if (fields.some((field) => `${field.path}|${field.type ?? ''}` === key))
      return;
    fields.push({
      name,
      type: type.normalized,
      rawType: type.raw,
      required:
        $(presentation).find('.openapi-schema-required').length > 0
          ? true
          : $(presentation).find('.openapi-schema-optional').length > 0
            ? false
            : undefined,
      description:
        normalizeWhitespace(
          $(presentation).find('.openapi-schema-description').first().text(),
        ) || undefined,
      example: normalizeDocumentedValue(
        gitBookExample($, presentation),
        type.normalized,
      ),
      path,
      pathConfidence: 'explicit',
      evidence: {
        class: 'documented',
        source: `gitbook:response-field:${index}`,
        heading: 'Responses',
      },
    });
  });
  return fields;
}

export interface PreparedDocumentationPage {
  page: DocumentationPage;
  /** Whether a configured content selector matched; undefined when none is configured. */
  contentSelectorMatched?: boolean;
  ignoredElementCount: number;
}

/**
 * Applies the configured content root and ignored regions before extraction. Without those
 * settings the page is returned unchanged so default extraction stays byte-for-byte stable.
 */
export function prepareDocumentationPage(
  page: DocumentationPage,
  settings: HtmlExtractionSettings = {},
): PreparedDocumentationPage {
  if (!settings.contentSelector && !settings.ignoreSelectors?.length)
    return { page, ignoredElementCount: 0 };
  const $ = cheerio.load(page.html);
  let ignoredElementCount = 0;
  for (const selector of settings.ignoreSelectors ?? []) {
    const ignored = $(selector);
    ignoredElementCount += ignored.length;
    ignored.remove();
  }
  if (!settings.contentSelector)
    return { page: { ...page, html: $.html() }, ignoredElementCount };
  const root = $(settings.contentSelector).first();
  if (!root.length)
    return {
      page: { ...page, html: $.html() },
      contentSelectorMatched: false,
      ignoredElementCount,
    };
  const title =
    normalizeWhitespace(root.find('h1').first().text()) ||
    normalizeWhitespace($('h1').first().text()) ||
    normalizeWhitespace($('title').text());
  const escapedTitle = title
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  return {
    page: {
      ...page,
      html: `<html><head><title>${escapedTitle}</title></head><body><main>${root.html() ?? ''}</main></body></html>`,
    },
    contentSelectorMatched: true,
    ignoredElementCount,
  };
}

export function extractDocumentationPage(
  page: DocumentationPage,
  settings: HtmlExtractionSettings = {},
): DocumentationContract {
  const prepared = prepareDocumentationPage(page, settings);
  const contract = extractPreparedDocumentationPage(prepared.page, settings);
  if (
    prepared.contentSelectorMatched !== undefined ||
    prepared.ignoredElementCount
  ) {
    contract.source = {
      ...contract.source,
      configuredStructure: {
        contentSelectorMatched: prepared.contentSelectorMatched,
        ignoredElementCount: prepared.ignoredElementCount,
      },
    };
  }
  return contract;
}

export interface ExtractionHints {
  /** Explicit endpoint identity declared by the page structure, such as endpoint-block attributes. */
  endpoint?: { method: string; path: string; source: string };
  /** Configured API root used to admit method-less request examples. */
  apiBaseUrl?: string | null;
  /**
   * The page's sections do not belong to this operation alone. Section facts are marked `shared`,
   * and only the request examples `ownsRequest` accepts are this operation's. When several
   * operations share the sections, a parameter location that only the `query` default would supply
   * is left unset, because the same table can describe a query parameter for one method and a body
   * field for another.
   */
  sharedSections?: {
    operationCount: number;
    ownsRequest: (request: RequestInput) => boolean;
  };
}

const TEXT_BLOCKS =
  'address,article,aside,blockquote,div,dl,dt,dd,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,tr,ul,br';

/**
 * Content-root text with one line per block element, so a line-by-line scan cannot run from one
 * block into the next. Source whitespace is collapsed first: a line break inside a paragraph is
 * formatting, not a block boundary.
 */
function blockSeparatedText($: CheerioAPI): string {
  const root = ($('main').length ? $('main') : $('body')).first().clone();
  root
    .find('*')
    .addBack()
    .contents()
    .each((_, node) => {
      if (node.type === 'text') node.data = node.data.replace(/\s+/g, ' ');
    });
  root.find(TEXT_BLOCKS).each((_, element) => {
    $(element).before('\n').after('\n');
  });
  return root.text();
}

/** Extracts a page whose content root and ignored regions have already been applied. */
export function extractPreparedDocumentationPage(
  page: DocumentationPage,
  settings: HtmlExtractionSettings = {},
  hints: ExtractionHints = {},
): DocumentationContract {
  const $ = cheerio.load(page.html);
  $('script,style,noscript,template,svg').remove();
  const title =
    normalizeWhitespace($('h1').first().text()) ||
    normalizeWhitespace($('title').text()) ||
    page.url;
  const text = normalizeWhitespace(
    $('main').length ? $('main').text() : $('body').text(),
  );
  const selectorSummary: SelectorMatchSummary = {
    unmatched: [],
    overlaps: [],
  };
  const codeBlocks = getCodeBlocks($, settings);
  const inlineCode = getInlineCode($);
  const tokens = collectSemanticTokens($);
  const selectedSections = selectedSectionTokens($, settings, selectorSummary);
  const pageExamples = extractExamples(codeBlocks, page.url, hints.apiBaseUrl);
  const shared = hints.sharedSections;
  const examples = shared
    ? {
        ...pageExamples,
        requests: pageExamples.requests.filter(shared.ownsRequest),
      }
    : pageExamples;
  const endpointText = blockSeparatedText($);
  const endpoint: DiscoveredEndpoint | null = hints.endpoint
    ? {
        method: hints.endpoint.method,
        path: hints.endpoint.path,
        raw: hints.endpoint.path,
        evidence: { class: 'documented', source: hints.endpoint.source },
        alternatives: [],
      }
    : discoverEndpoint(endpointText, codeBlocks, inlineCode, examples.requests);
  const tables = parseTables($, settings, selectorSummary);

  const semanticParamResult = semanticParameters(
    tokens,
    settings,
    selectedSections,
  );
  const gitBookParameters = gitBookOpenApiParameters($);
  const semanticParams = semanticParamResult.parameters;
  const tableParams = tableParameters(tables);
  const parameters: ParameterContract[] = [...gitBookParameters];
  for (const p of [...semanticParams, ...tableParams])
    if (!parameters.some((x) => x.name === p.name)) parameters.push(p);

  if (shared)
    for (const p of parameters) p.evidence = { ...p.evidence, scope: 'shared' };
  if (endpoint) {
    const fallback = shared && shared.operationCount > 1 ? null : 'query';
    for (const p of parameters)
      p.location = inferLocation(
        p.name,
        endpoint.path,
        examples.requests,
        p.location,
        fallback,
      );
  }

  // Documented executable examples are strong evidence for example values, but do not override
  // explicitly documented examples/defaults/requiredness.
  for (const ex of examples.requests) {
    let url: URL;
    try {
      url = new URL(ex.url);
    } catch {
      /* skip query evidence from a relative or unparseable sample */
      continue;
    }
    for (const [name, value] of url.searchParams.entries()) {
      const existing = parameters.find((p) => p.name === name);
      if (existing) {
        existing.location ??= 'query';
        existing.example ??= value;
      } else {
        parameters.push({
          name,
          location: 'query',
          example: value,
          required: undefined,
          evidence: {
            class: 'documented',
            source: ex.evidence.source,
            note: 'Observed in documented request example',
          },
        });
      }
    }
  }

  for (const parameter of parameters) {
    parameter.example = normalizeDocumentedValue(
      parameter.example,
      parameter.type,
    );
    parameter.default = normalizeDocumentedValue(
      parameter.default,
      parameter.type,
    );
    parameter.min = normalizeDocumentedValue(parameter.min, parameter.type);
    parameter.max = normalizeDocumentedValue(parameter.max, parameter.type);
    if (parameter.allowedValues) {
      parameter.allowedValues = unique(
        parameter.allowedValues.map((value) =>
          normalizeDocumentedValue(value, parameter.type),
        ),
      );
    }
  }

  const responseResult = semanticResponseFields(
    tokens,
    settings,
    selectedSections,
  );
  const gitBookResponseFields = gitBookOpenApiResponseFields($);
  const responseTableFields = tableResponseFields(tables);
  const responseFields = [...gitBookResponseFields];
  for (const field of [...responseResult.fields, ...responseTableFields]) {
    if (
      !responseFields.some(
        (existing) =>
          (existing.path ?? existing.name) === (field.path ?? field.name),
      )
    )
      responseFields.push(field);
  }
  if (shared)
    for (const field of responseFields)
      field.evidence = { ...field.evidence, scope: 'shared' };
  const jsonDocumented =
    responseFields.length > 0 || examples.responses.length > 0;
  const documentedResponse = documentedBinaryResponse(
    inlineCode,
    codeBlocks,
    binaryResponseStatements($, settings),
    jsonDocumented,
  );
  const statusLiterals = contextualStatusLiterals($, responseFields);
  const authText = $('p,li,td')
    .map((_, el) =>
      normalizeWhitespace(
        $(el).clone().children('ul,ol').remove().end().text(),
      ),
    )
    .get()
    .filter((t) => /(api.?key|authorization|bearer|token|referer)/i.test(t))
    .slice(0, 20);

  const semanticAssertions = deriveSemanticAssertions(
    parameters,
    responseFields,
  );
  const hasSectionedParams =
    semanticParamResult.sectionsPresent || gitBookParameters.length > 0;
  const responseTables = tables.filter((table) => table.role === 'response');
  const hasSectionedResponse =
    responseResult.sectionPresent ||
    responseTables.length > 0 ||
    gitBookResponseFields.length > 0;
  const unresolvedResponsePaths = responseFields.filter(
    (f) => !f.synthetic && (!f.path || f.pathConfidence === 'unresolved'),
  ).length;
  const sourceCompleteness = {
    parameters: {
      status:
        hasSectionedParams && parameters.length
          ? 'complete'
          : parameters.length
            ? 'partial'
            : 'unavailable',
      parsedCount: parameters.length,
    },
    responses: {
      status:
        documentedResponse ||
        (hasSectionedResponse &&
          responseFields.length &&
          unresolvedResponsePaths === 0)
          ? 'complete'
          : responseFields.length
            ? 'partial'
            : 'unavailable',
      parsedCount: responseFields.length,
      unresolvedPathCount: unresolvedResponsePaths,
      kind: documentedResponse?.kind,
    },
    semantics: {
      status: semanticAssertions.length ? 'partial' : 'unavailable',
      assertionCount: semanticAssertions.length,
    },
  };
  const isEndpointPage =
    Boolean(endpoint) &&
    Boolean(
      parameters.length > 0 ||
      examples.requests.length > 0 ||
      examples.responses.length > 0 ||
      responseFields.length > 0 ||
      documentedResponse,
    );

  return {
    service: title,
    documentationUrl: page.url,
    isEndpointPage,
    endpoint,
    authentication: authText,
    parameters,
    sampleRequests: examples.requests,
    sampleResponses: examples.responses,
    documentedResponse,
    documentedResponseFields: responseFields,
    semanticAssertions,
    sourceCompleteness,
    behavioralStatements: extractStatements($),
    applicationStatusLiterals: statusLiterals,
    successCriteria: successCriteria(responseFields, statusLiterals),
    referencedUrls: extractReferencedUrls($, codeBlocks, inlineCode),
    source: {
      title,
      textLength: text.length,
      staticContentLikelyIncomplete: text.length < 200,
      configuredStructure:
        selectorSummary.unmatched.length || selectorSummary.overlaps.length
          ? { roleSelectors: selectorSummary }
          : undefined,
      format:
        gitBookParameters.length || gitBookResponseFields.length
          ? 'gitbook-openapi'
          : hasSectionedParams || responseResult.sectionPresent
            ? 'sectioned-api'
            : tables.length
              ? 'table-api'
              : 'generic',
      formatEvidence: {
        parameterSections: hasSectionedParams,
        responseStructureSection: hasSectionedResponse,
        responseTables: responseTables.length,
        gitbookOpenApi: Boolean(
          gitBookParameters.length || gitBookResponseFields.length,
        ),
      },
      tables: tables.map((t) => ({
        heading: t.heading,
        role: t.role,
        headers: t.rawHeaders,
        normalizedHeaders: t.headers,
        rowCount: t.rows.length,
      })),
      codeBlocks: codeBlocks.map((b) => ({
        index: b.index,
        heading: b.heading,
        text: b.text.slice(0, 8000),
        requestCandidate: b.requestCandidate,
        ...(examples.unparsedRequestCommands.has(b.index)
          ? {
              unparsedRequestCommands: examples.unparsedRequestCommands.get(
                b.index,
              ),
            }
          : {}),
      })),
      inlineCode: inlineCode.map((b) => ({
        index: b.index,
        heading: b.heading,
        text: b.text.slice(0, 1000),
      })),
    },
  };
}
