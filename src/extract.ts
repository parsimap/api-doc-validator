import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import type { AnyNode } from 'domhandler';
import { normalizeWhitespace, safeJsonParse, unique } from './util.js';
import { parseRequestCode } from './request-parser.js';
import { deriveSemanticAssertions, normalizeDocumentedValue, parseParameterTokenSection, parseResponseFieldTokenSection } from './semantic.js';
import type { DocumentedResponseSample, DocumentationContract, DocumentationPage, Endpoint, Evidence, JsonValue, ParameterContract, RequestInput, ResponseField, SemanticToken } from './types.js';

interface Cell { text: string; code: string[] }
interface ParsedTable { index: number; heading: string; headers: string[]; rawHeaders: string[]; rows: Cell[][] }
interface CodeText { index: number; heading: string; text: string }
interface RequestExample extends RequestInput { method: string; url: string; heading: string; evidence: Evidence & { source: string } }
interface ResponseExample extends DocumentedResponseSample { heading: string; evidence: Evidence }
interface EndpointCandidate { method: string; raw: string; source: string }
interface DiscoveredEndpoint extends Endpoint { raw: string; alternatives: Array<{ method?: string; raw: string; source: string }> }
interface BehavioralStatement { text: string; evidence: Evidence }

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];
const METHOD_PATH_RE = new RegExp(`\\b(${METHODS.join('|')})\\s+((?:https?:\\/\\/[^\\s"'<>]+)|(?:\\/[A-Za-z0-9_./:{}?&=%+,-]+))`, 'ig');
const URL_RE = /https?:\/\/[A-Za-z0-9._~:/?#\[\]@!$&()*+,;=%\-]+/ig;
const STATUS_LITERAL_RE = /\b[A-Z][A-Z0-9_]{1,79}\b/g;

const HEADER_ALIASES = {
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

function canonicalHeader(text: string): string {
  const normalized = normalizeWhitespace(text).toLowerCase();
  for (const [key, aliases] of Object.entries(HEADER_ALIASES)) {
    if (aliases.some((alias) => normalized === alias || normalized.includes(alias))) return key;
  }
  return normalized;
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
  const m = String(text).match(/default(?:\s+value)?\s*[:=]?\s*[`"']?([^,;\s`"']+)/i);
  return m?.[1];
}

function extractAllowedValues(text: string, codeValues: string[] = []): string[] {
  const out = [...codeValues];
  const m = String(text).match(/(?:allowed values?|values?|enum)\s*[:=]?\s*([^.;\n]+)/i);
  if (m) {
    for (const token of m[1].split(/[,|]/)) {
      const cleaned = normalizeWhitespace(token).replace(/^[`"']|[`"']$/g, '');
      if (/^[\w.-]+$/u.test(cleaned)) out.push(cleaned);
    }
  }
  return unique(out);
}

function inferLocation(name: string, endpointPath: string, examples: RequestExample[], explicit?: string): string {
  const e = normalizeWhitespace(explicit).toLowerCase();
  if (/path/.test(e)) return 'path';
  if (/head/.test(e)) return 'header';
  if (/body|json|payload/.test(e)) return 'body';
  if (/query/.test(e)) return 'query';
  if (endpointPath && new RegExp(`[{:][^}]*${name}[^}]*[}]|:${name}(?:/|$)`, 'i').test(endpointPath)) return 'path';
  for (const ex of examples) {
    try {
      if (new URL(ex.url).searchParams.has(name)) return 'query';
    } catch { /* noop */ }
  }
  return 'query';
}

function parseTables($: CheerioAPI): ParsedTable[] {
  const tables: ParsedTable[] = [];
  $('table').each((index, table) => {
    const rows: Cell[][] = [];
    $(table).find('tr').each((_, tr) => {
      const cells = $(tr).find('th,td').map((__, td) => ({
        text: normalizeWhitespace($(td).text()),
        code: $(td).find('code').map((___, c) => normalizeWhitespace($(c).text())).get(),
      })).get();
      if (cells.length) rows.push(cells);
    });
    if (rows.length < 2) return;
    const rawHeaders = rows[0].map((c) => c.text);
    const headers = rawHeaders.map(canonicalHeader);
    tables.push({ index, heading: nearestHeading($, table), headers, rawHeaders, rows: rows.slice(1) });
  });
  return tables;
}

function tableParameters(tables: ParsedTable[]): ParameterContract[] {
  const params: ParameterContract[] = [];
  for (const table of tables) {
    if (!table.headers.includes('name')) continue;
    for (const cells of table.rows) {
      const get = (key: string): Cell | undefined => {
        const i = table.headers.indexOf(key);
        return i >= 0 ? cells[i] : undefined;
      };
      const name = normalizeWhitespace(get('name')?.text).replace(/^[-`]|[-`]$/g, '');
      if (!name || name.length > 100) continue;
      const description = get('description')?.text ?? '';
      const requiredCell = get('required');
      const descriptionDeclaresValues = /(?:allowed values?|enum|one of)/i.test(description);
      const allowed = extractAllowedValues(get('allowed')?.text ?? description, [
        ...(get('allowed')?.code ?? []),
        ...(descriptionDeclaresValues ? (get('description')?.code ?? []) : []),
      ]);
      params.push({
        name,
        type: normalizeType(get('type')?.text),
        required: parseRequired(requiredCell?.text, (() => { const i = table.headers.indexOf('required'); return i >= 0 ? table.rawHeaders[i] : ''; })()),
        description,
        example: get('example')?.text || undefined,
        default: get('default')?.text || extractDefault(description),
        allowedValues: allowed.length ? allowed : undefined,
        location: get('location')?.text || undefined,
        evidence: { class: 'documented', source: `table:${table.index}`, heading: table.heading },
      });
    }
  }
  return params;
}

function getCodeBlocks($: CheerioAPI): CodeText[] {
  return $('pre').map((index, pre) => {
    const raw = ($(pre).find('code').length ? $(pre).find('code').text() : $(pre).text()).trim();
    return raw ? { index, heading: nearestHeading($, pre), text: raw } : null;
  }).get().filter((item): item is CodeText => Boolean(item));
}

function getInlineCode($: CheerioAPI): CodeText[] {
  return $('code').map((index, el) => {
    if ($(el).closest('pre').length) return null;
    const text = normalizeWhitespace($(el).text());
    return text ? { index, heading: nearestHeading($, el), text } : null;
  }).get().filter((item): item is CodeText => Boolean(item));
}

function collectSemanticTokens($: CheerioAPI): SemanticToken[] {
  const root = $('main').first()[0] ?? $('body').first()[0];
  const tokens: SemanticToken[] = [];
  if (!root) return tokens;

  function walk(node: AnyNode, context: { listDepth: number } = { listDepth: 0 }): void {
    if (!node) return;
    if (node.type === 'text') {
      const text = normalizeWhitespace(node.data ?? '');
      if (text) tokens.push({ kind: 'text', text, listDepth: context.listDepth });
      return;
    }
    if (node.type !== 'tag') return;
    const tag = String(node.name ?? '').toLowerCase();
    if (['script', 'style', 'noscript', 'template', 'svg', 'button', 'select', 'option'].includes(tag)) return;
    if (/^h[1-6]$/.test(tag)) {
      const text = normalizeWhitespace($(node).text());
      if (text) tokens.push({ kind: 'heading', level: Number(tag.slice(1)), text, listDepth: context.listDepth });
      return;
    }
    if (tag === 'pre') {
      const text = ($(node).find('code').length ? $(node).find('code').text() : $(node).text()).trim();
      if (text) tokens.push({ kind: 'pre', text, listDepth: context.listDepth });
      return;
    }
    if (tag === 'code') {
      const text = normalizeWhitespace($(node).text());
      if (text) tokens.push({ kind: 'code', text, listDepth: context.listDepth });
      return;
    }
    if (tag === 'input') {
      const value = $(node).attr('value');
      if (value) tokens.push({ kind: 'text', text: normalizeWhitespace(value), listDepth: context.listDepth });
      return;
    }

    const nextContext = tag === 'li'
      ? { ...context, listDepth: context.listDepth + 1 }
      : context;
    for (const child of node.children ?? []) walk(child, nextContext);
  }

  walk(root);
  return tokens;
}

function sectionTokens(tokens: SemanticToken[], headingPattern: RegExp): SemanticToken[] {
  const start = tokens.findIndex((t) => t.kind === 'heading' && headingPattern.test(t.text));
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

function semanticParameters(tokens: SemanticToken[]): { parameters: ParameterContract[]; sectionsPresent: boolean } {
  const generalTokens = sectionTokens(tokens, /^request/i);
  const requiredTokens = sectionTokens(tokens, /^required\s+parameters?$/i);
  const optionalTokens = sectionTokens(tokens, /^optional\s+parameters?$/i);
  const general = parseParameterTokenSection(generalTokens, undefined).map((p) => ({ ...p, evidence: { class: 'documented', source: 'section:request' } }));
  const required = parseParameterTokenSection(requiredTokens, true).map((p) => ({ ...p, evidence: { class: 'documented', source: 'section:required-parameters' } }));
  const optional = parseParameterTokenSection(optionalTokens, false).map((p) => ({ ...p, evidence: { class: 'documented', source: 'section:optional-parameters' } }));
  const parameters = [...general];
  for (const parameter of [...required, ...optional]) {
    const index = parameters.findIndex((candidate) => candidate.name === parameter.name);
    if (index < 0) parameters.push(parameter);
    else parameters[index] = { ...parameters[index], ...parameter };
  }
  return {
    parameters,
    sectionsPresent: Boolean(generalTokens.length || requiredTokens.length || optionalTokens.length),
  };
}

function semanticResponseFields(tokens: SemanticToken[]): { fields: ResponseField[]; sectionPresent: boolean } {
  const responseTokens = sectionTokens(tokens, /^response\s+(?:structure|schema)$/i);
  const fields = parseResponseFieldTokenSection(responseTokens).map((f) => ({ ...f, evidence: { class: 'documented', source: 'section:response-structure' } }));
  return { fields, sectionPresent: Boolean(responseTokens.length) };
}

function discoverEndpoint(text: string, codeBlocks: CodeText[], inlineCode: CodeText[], examples: RequestExample[]): DiscoveredEndpoint | null {
  const explicitTemplate = inlineCode
    .map((item) => ({ ...item, raw: item.text.match(/https?:\/\/[^\s"'<>]+/i)?.[0] }))
    .find((item) => item.raw && /\{[^}]+\}|:[A-Za-z0-9_]+(?:\/|$)/.test(item.raw));
  if (explicitTemplate) {
    let path = explicitTemplate.raw;
    try { path = decodeURIComponent(new URL(explicitTemplate.raw).pathname); } catch { path = explicitTemplate.raw.split('?')[0]; }
    return {
      method: examples[0]?.method ?? 'GET',
      path,
      raw: explicitTemplate.raw,
      evidence: { class: 'documented', source: `inline-code:${explicitTemplate.index}` },
      alternatives: examples.map((example) => ({ method: example.method, raw: example.url, source: example.evidence?.source ?? 'example' })),
    };
  }

  if (examples.length) {
    const first = examples[0];
    try {
      const u = new URL(first.url);
      return { method: first.method, path: u.pathname, raw: `${u.origin}${u.pathname}`, evidence: { class: 'documented', source: first.evidence?.source ?? 'example' }, alternatives: [] };
    } catch { /* fall through */ }
  }

  const candidates: EndpointCandidate[] = [];
  const scan = (value: string, source: string): void => {
    for (const m of String(value).matchAll(METHOD_PATH_RE)) candidates.push({ method: m[1].toUpperCase(), raw: m[2], source });
  };
  for (const block of codeBlocks) scan(block.text, `code:${block.index}`);
  scan(text, 'page-text');
  if (!candidates.length) return null;

  const preferred = candidates.find((c) => /^\//.test(c.raw)) ?? candidates[0];
  let path = preferred.raw;
  try { path = new URL(preferred.raw).pathname; } catch { path = preferred.raw.split('?')[0]; }
  return { method: preferred.method, path, raw: preferred.raw, evidence: { class: 'documented', source: preferred.source }, alternatives: candidates };
}

function documentedBinaryResponse(inlineCode: CodeText[], codeBlocks: CodeText[]): DocumentationContract['documentedResponse'] | undefined {
  const blob = inlineCode.find((item) => /^(?:blob|binary|binary\s+image)$/i.test(normalizeWhitespace(item.text))
    && /response/i.test(item.heading));
  if (!blob) return undefined;
  const imageEvidence = /image|\.png\b|\.jpe?g\b|\.webp\b/i.test([
    ...inlineCode.map((item) => `${item.heading} ${item.text}`),
    ...codeBlocks.map((item) => `${item.heading} ${item.text}`),
  ].join(' '));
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

function extractExamples(codeBlocks: CodeText[], pageUrl: string): { requests: RequestExample[]; responses: ResponseExample[] } {
  const requests: RequestExample[] = [];
  const responses: ResponseExample[] = [];
  for (const block of codeBlocks) {
    const request = parseRequestCode(block.text);
    if (request) {
      if (request.url.startsWith('/')) request.url = new URL(request.url, pageUrl).toString();
      requests.push({ ...request, method: request.method ?? 'GET', url: request.url, heading: block.heading, evidence: { class: 'documented', source: `code:${block.index}` } });
      continue;
    }
    const parsed = safeJsonParse(block.text);
    if (parsed.ok && parsed.value && typeof parsed.value === 'object') {
      const heading = block.heading.toLowerCase();
      responses.push({ value: parsed.value, heading: block.heading, evidence: { class: 'documented', source: `code:${block.index}` }, likelyResponse: /response|result|output/.test(heading) });
    }
  }
  return { requests: uniqueBy(requests, (r) => `${r.method} ${r.url}`), responses };
}

function extractStatements($: CheerioAPI): BehavioralStatement[] {
  const statements: BehavioralStatement[] = [];
  $('p,li').each((index, el) => {
    const text = normalizeWhitespace($(el).clone().children('ul,ol').remove().end().text());
    if (text.length < 15 || text.length > 800) return;
    if (/(?:\bif\b|\bwhen\b|\bonly\b|\bdefault\b|\bomit|\bmust\b|\brequired\b|\boptional\b)/i.test(text)) {
      statements.push({ text, evidence: { class: 'documented', source: `text:${index}` } });
    }
  });
  return statements.slice(0, 100);
}

function contextualStatusLiterals($: CheerioAPI, responseFields: ResponseField[]): string[] {
  const excluded = new Set([...METHODS, 'HTTP', 'HTTPS', 'JSON', 'API', 'URL']);
  const values: string[] = [];
  for (const field of responseFields.filter((f) => (f.path && /(^|\.)status$/i.test(f.path)) || /status/i.test(f.name))) {
    if (field.example && STATUS_LITERAL_RE.test(String(field.example))) values.push(String(field.example).replace(/^["']|["']$/g, ''));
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

function successCriteria(responseFields: ResponseField[], statusLiterals: string[]): DocumentationContract['successCriteria'] {
  const statusField = responseFields.find((f) => /status/i.test(f.name) || (f.path && /(^|\.)status$/i.test(f.path)));
  const explicitOk = statusField?.example && /^OK$/i.test(String(statusField.example)) ? String(statusField.example).toUpperCase() : undefined;
  const successValues = unique([explicitOk, ...statusLiterals.filter((x) => /^OK$/i.test(x))].filter(Boolean));
  if (!successValues.length) return { http: '2xx-3xx' };
  return {
    http: '2xx-3xx',
    applicationStatus: {
      path: statusField?.path ?? null,
      name: statusField?.name ?? 'status',
      pathConfidence: statusField?.pathConfidence ?? 'unresolved',
      successValues,
      failureValues: [] as JsonValue[],
      evidence: statusField?.evidence ?? { class: 'documented', source: 'response-status-context' },
    },
  };
}

function extractReferencedUrls($: CheerioAPI, codeBlocks: CodeText[], inlineCode: CodeText[]): string[] {
  const urls: string[] = [];
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href || !/^https?:\/\//i.test(href)) return;
    urls.push(href);
  });
  for (const source of [...codeBlocks, ...inlineCode]) {
    for (const url of source.text.match(URL_RE) ?? []) urls.push(url.replace(/[),.;]+$/, ''));
  }
  return unique(urls);
}

export function extractDocumentationPage(page: DocumentationPage): DocumentationContract {
  const $ = cheerio.load(page.html);
  $('script,style,noscript,template,svg').remove();
  const title = normalizeWhitespace($('h1').first().text()) || normalizeWhitespace($('title').text()) || page.url;
  const text = normalizeWhitespace($('main').length ? $('main').text() : $('body').text());
  const codeBlocks = getCodeBlocks($);
  const inlineCode = getInlineCode($);
  const tokens = collectSemanticTokens($);
  const examples = extractExamples(codeBlocks, page.url);
  const endpoint = discoverEndpoint(text, codeBlocks, inlineCode, examples.requests);
  const tables = parseTables($);

  const semanticParamResult = semanticParameters(tokens);
  const semanticParams = semanticParamResult.parameters;
  const tableParams = tableParameters(tables);
  const parameters: ParameterContract[] = [...semanticParams];
  for (const p of tableParams) if (!parameters.some((x) => x.name === p.name)) parameters.push(p);

  if (endpoint) {
    for (const p of parameters) p.location = inferLocation(p.name, endpoint.path, examples.requests, p.location);
  }

  // Documented executable examples are strong evidence for example values, but do not override
  // explicitly documented examples/defaults/requiredness.
  for (const ex of examples.requests) {
    try {
      const u = new URL(ex.url);
      for (const [name, value] of u.searchParams.entries()) {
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
            evidence: { class: 'documented', source: ex.evidence.source, note: 'Observed in documented request example' },
          });
        }
      }
    } catch { /* ignore relative/unparseable sample */ }
  }

  for (const parameter of parameters) {
    parameter.example = normalizeDocumentedValue(parameter.example, parameter.type);
    parameter.default = normalizeDocumentedValue(parameter.default, parameter.type);
    if (parameter.allowedValues) {
      parameter.allowedValues = unique(parameter.allowedValues.map((value) => normalizeDocumentedValue(value, parameter.type)));
    }
  }

  const responseResult = semanticResponseFields(tokens);
  const responseFields = responseResult.fields;
  const documentedResponse = documentedBinaryResponse(inlineCode, codeBlocks);
  const statusLiterals = contextualStatusLiterals($, responseFields);
  const authText = $('p,li,td').map((_, el) => normalizeWhitespace($(el).clone().children('ul,ol').remove().end().text())).get()
    .filter((t) => /(api.?key|authorization|bearer|token|referer)/i.test(t))
    .slice(0, 20);

  const semanticAssertions = deriveSemanticAssertions(parameters, responseFields);
  const hasSectionedParams = semanticParamResult.sectionsPresent;
  const hasSectionedResponse = responseResult.sectionPresent;
  const unresolvedResponsePaths = responseFields.filter((f) => !f.synthetic && (!f.path || f.pathConfidence === 'unresolved')).length;
  const sourceCompleteness = {
    parameters: {
      status: hasSectionedParams && parameters.length ? 'complete' : (parameters.length ? 'partial' : 'unavailable'),
      parsedCount: parameters.length,
    },
    responses: {
      status: documentedResponse || (hasSectionedResponse && responseFields.length && unresolvedResponsePaths === 0) ? 'complete' : (responseFields.length ? 'partial' : 'unavailable'),
      parsedCount: responseFields.length,
      unresolvedPathCount: unresolvedResponsePaths,
      kind: documentedResponse?.kind,
    },
    semantics: {
      status: semanticAssertions.length ? 'partial' : 'unavailable',
      assertionCount: semanticAssertions.length,
    },
  };
  const isEndpointPage = Boolean(endpoint) && Boolean(parameters.length > 0 || examples.requests.length > 0 || examples.responses.length > 0 || responseFields.length > 0 || documentedResponse);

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
      format: hasSectionedParams || hasSectionedResponse ? 'sectioned-api' : (tables.length ? 'table-api' : 'generic'),
      formatEvidence: {
        parameterSections: hasSectionedParams,
        responseStructureSection: hasSectionedResponse,
      },
      tables: tables.map((t) => ({ heading: t.heading, headers: t.rawHeaders, normalizedHeaders: t.headers, rowCount: t.rows.length })),
      codeBlocks: codeBlocks.map((b) => ({ index: b.index, heading: b.heading, text: b.text.slice(0, 8000) })),
      inlineCode: inlineCode.map((b) => ({ index: b.index, heading: b.heading, text: b.text.slice(0, 1000) })),
    },
  };
}
