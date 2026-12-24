import * as cheerio from '#cheerio';
import {
  parse as parseScript,
  type Expression,
  type Node,
  type ObjectExpression,
  type SpreadElement,
} from 'acorn';
import { ancestor as walk } from 'acorn-walk';
import type { ExtractionDiagnostic } from '../evidence/model.js';
import type { DocumentationPage, JsonValue } from '../types.js';
import {
  urlWithinPrefix,
  type FetchBoundary,
  type TextFetcher,
} from './references.js';

export type DocumentationFramework =
  'swagger-ui' | 'redoc' | 'scalar' | 'docusaurus-openapi-docs' | 'gitbook';

/**
 * How a candidate was found: by a renderer's bootstrap (`DocumentationFramework`), or by the
 * renderer-independent pass (`generic`), which never names a renderer the page may not use.
 */
export type DiscoveryKind = DocumentationFramework | 'generic';

/** A specification a documentation page points at, before it is read. */
export interface SpecificationCandidate {
  framework: DiscoveryKind;
  /**
   * `filename` when only the link target's file name suggests a specification. Such a candidate is
   * kept only when the fetched document maps as OpenAPI.
   */
  confidence?: 'filename';
  mode: 'linked' | 'embedded';
  /** Absolute URL of a linked specification. */
  url?: string;
  /** Specification object embedded in the page or its configuration script. */
  document?: JsonValue;
  /** Specification text embedded in the page or its configuration script. */
  text?: string;
  /** Page or script where the reference was found. */
  foundIn: string;
  /** Bootstrap pattern that declared it, for example `SwaggerUIBundle.url` or `redoc[spec-url]`. */
  pattern: string;
  name?: string;
}

export interface DiscoveryResult {
  frameworks: DocumentationFramework[];
  candidates: SpecificationCandidate[];
  diagnostics: ExtractionDiagnostic[];
}

export interface DiscoveryOptions {
  fetcher: TextFetcher;
  /** URL prefixes from which configuration scripts and specifications may be read besides the page origin. */
  allow?: string[];
  maxBytes?: number;
}

const DYNAMIC = Symbol('dynamic');
type Literal = JsonValue | typeof DYNAMIC;

/** Converts a JavaScript literal expression to JSON; anything computed at run time is `DYNAMIC`. */
function literalValue(
  node: Expression | SpreadElement | null | undefined,
): Literal {
  if (!node) return DYNAMIC;
  switch (node.type) {
    case 'Literal':
      return node.value === undefined ||
        node.value instanceof RegExp ||
        typeof node.value === 'bigint'
        ? DYNAMIC
        : (node.value as JsonValue);
    case 'TemplateLiteral':
      return node.expressions.length
        ? DYNAMIC
        : node.quasis.map((quasi) => quasi.value.cooked ?? '').join('');
    case 'UnaryExpression':
      if (
        node.operator === '-' &&
        node.argument.type === 'Literal' &&
        typeof node.argument.value === 'number'
      )
        return -node.argument.value;
      return DYNAMIC;
    case 'ArrayExpression': {
      const items = node.elements.map((element) => literalValue(element));
      return items.includes(DYNAMIC) ? DYNAMIC : (items as JsonValue[]);
    }
    case 'ObjectExpression': {
      const entries: Array<[string, JsonValue]> = [];
      for (const property of node.properties) {
        if (
          property.type !== 'Property' ||
          property.computed ||
          property.kind !== 'init'
        )
          return DYNAMIC;
        const key =
          property.key.type === 'Identifier'
            ? property.key.name
            : property.key.type === 'Literal'
              ? String(property.key.value)
              : undefined;
        const value = literalValue(property.value as Expression);
        if (key === undefined || value === DYNAMIC) return DYNAMIC;
        entries.push([key, value]);
      }
      return Object.fromEntries(entries);
    }
    default:
      return DYNAMIC;
  }
}

function objectProperty(
  node: ObjectExpression,
  name: string,
): Expression | undefined {
  for (const property of node.properties) {
    if (property.type !== 'Property' || property.computed) continue;
    const key =
      property.key.type === 'Identifier'
        ? property.key.name
        : property.key.type === 'Literal'
          ? String(property.key.value)
          : undefined;
    if (key === name) return property.value as Expression;
  }
  return undefined;
}

function calleeName(node: Node & { callee?: Node }): string | undefined {
  const callee = node.callee as
    | (Node & {
        name?: string;
        object?: Node & { name?: string };
        property?: Node & { name?: string };
      })
    | undefined;
  if (!callee) return undefined;
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type === 'MemberExpression')
    return `${callee.object?.name ?? '?'}.${callee.property?.name ?? '?'}`;
  return undefined;
}

function literalFetchFromPromiseChain(node: Node): string | undefined {
  if (node.type !== 'CallExpression') return undefined;
  const call = node as Node & {
    callee: Node & { object?: Node; property?: Node & { name?: string } };
    arguments: Array<Expression | SpreadElement>;
  };
  if (calleeName(call) === 'fetch') {
    const value = literalValue(call.arguments[0]);
    return typeof value === 'string' && value.trim() ? value : undefined;
  }
  return call.callee.type === 'MemberExpression' &&
    call.callee.property?.name === 'then' &&
    call.callee.object
    ? literalFetchFromPromiseChain(call.callee.object)
    : undefined;
}

function fetchedSpecification(
  spec: Expression,
  ancestors: Node[],
): string | undefined {
  if (spec.type !== 'Identifier') return undefined;
  for (let index = ancestors.length - 2; index > 0; index--) {
    const callback = ancestors[index] as Node & {
      params?: Array<Node & { name?: string }>;
    };
    if (
      !['ArrowFunctionExpression', 'FunctionExpression'].includes(
        callback.type,
      ) ||
      !callback.params?.some(
        (parameter) =>
          parameter.type === 'Identifier' && parameter.name === spec.name,
      )
    )
      continue;
    return literalFetchFromPromiseChain(ancestors[index - 1]);
  }
  return undefined;
}

function resolveCandidateUrl(
  value: string,
  baseUrl: string,
  foundIn: string,
  pattern: string,
  diagnostics: ExtractionDiagnostic[],
): string | undefined {
  try {
    return new URL(value, baseUrl).toString();
  } catch {
    diagnostics.push({
      code: 'OPENAPI_DISCOVERY_INVALID_URL',
      severity: 'warning',
      message: `The ${pattern} value ${JSON.stringify(value)} found in ${foundIn} is not a valid URL and was ignored.`,
      suggestion:
        'Use an absolute HTTP(S) URL or a URL reference that is valid relative to the documentation page.',
      details: { pattern, foundIn, value },
    });
    return undefined;
  }
}

function addEmbeddedCandidate(
  findings: ScriptFindings,
  framework: DiscoveryKind,
  value: JsonValue,
  foundIn: string,
  pattern: string,
  name?: string,
): void {
  if (typeof value === 'string') {
    if (!value.trim()) return;
    findings.candidates.push({
      framework,
      mode: 'embedded',
      text: value,
      foundIn,
      pattern,
      name,
    });
  } else if (value && typeof value === 'object') {
    findings.candidates.push({
      framework,
      mode: 'embedded',
      document: value,
      foundIn,
      pattern,
      name,
    });
  }
}

function scalarConfiguration(
  value: Literal,
  baseUrl: string,
  foundIn: string,
  pattern: string,
  findings: ScriptFindings,
  diagnostics: ExtractionDiagnostic[],
): boolean {
  if (value === DYNAMIC) return false;
  if (Array.isArray(value)) {
    let found = false;
    for (const entry of value)
      found =
        scalarConfiguration(
          entry,
          baseUrl,
          foundIn,
          pattern,
          findings,
          diagnostics,
        ) || found;
    return found;
  }
  if (!value || typeof value !== 'object') return false;

  let found = false;
  const addSource = (source: JsonValue, sourcePattern: string): void => {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return;
    const name = typeof source.title === 'string' ? source.title : undefined;
    if (typeof source.url === 'string' && source.url.trim()) {
      const sourceUrl = resolveCandidateUrl(
        source.url,
        baseUrl,
        foundIn,
        `${sourcePattern}.url`,
        diagnostics,
      );
      if (sourceUrl)
        findings.candidates.push({
          framework: 'scalar',
          mode: 'linked',
          url: sourceUrl,
          foundIn,
          pattern: `${sourcePattern}.url`,
          name,
        });
      found = true;
    }
    if (source.content !== undefined) {
      addEmbeddedCandidate(
        findings,
        'scalar',
        source.content,
        foundIn,
        `${sourcePattern}.content`,
        name,
      );
      found = true;
    }
  };

  addSource(value, pattern);
  for (const [index, source] of (Array.isArray(value.sources)
    ? value.sources
    : []
  ).entries())
    addSource(source, `${pattern}.sources[${index}]`);
  if (
    value.spec &&
    typeof value.spec === 'object' &&
    !Array.isArray(value.spec)
  )
    addSource(value.spec, `${pattern}.spec`);
  return found;
}

interface ScriptFindings {
  candidates: SpecificationCandidate[];
  configUrls: Array<{ url: string; foundIn: string }>;
  dynamic: Array<{ pattern: string; foundIn: string }>;
  frameworks: Set<DocumentationFramework>;
}

/** Reads supported documentation bootstrap calls from a script without executing it. */
function scanScript(
  source: string,
  scriptUrl: string,
  pageUrl: string,
  findings: ScriptFindings,
  diagnostics: ExtractionDiagnostic[],
): void {
  let program: Node;
  try {
    program = parseScript(source, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
    });
  } catch {
    try {
      program = parseScript(source, {
        ecmaVersion: 'latest',
        sourceType: 'module',
      });
    } catch (error) {
      if (/SwaggerUI|Redoc|Scalar|createApiReference/.test(source)) {
        diagnostics.push({
          code: 'OPENAPI_DISCOVERY_SCRIPT_UNPARSEABLE',
          severity: 'warning',
          message: `A documentation bootstrap script at ${scriptUrl} could not be parsed: ${error instanceof Error ? error.message : String(error)}.`,
          suggestion:
            'Configure an openapi/document source with the specification URL.',
        });
      }
      return;
    }
  }
  const linked = (
    framework: DocumentationFramework,
    value: Literal,
    pattern: string,
    name?: string,
  ): void => {
    if (typeof value === 'string' && value.trim()) {
      const url = resolveCandidateUrl(
        value,
        pageUrl,
        scriptUrl,
        pattern,
        diagnostics,
      );
      if (url)
        findings.candidates.push({
          framework,
          mode: 'linked',
          url,
          foundIn: scriptUrl,
          pattern,
          name,
        });
    } else {
      findings.dynamic.push({ pattern, foundIn: scriptUrl });
    }
  };
  walk(program, {
    CallExpression(node, _state, ancestors) {
      const name = calleeName(node);
      if (
        name === 'SwaggerUIBundle' ||
        name === 'SwaggerUI' ||
        name === 'SwaggerUIBundle.default'
      ) {
        findings.frameworks.add('swagger-ui');
        const options = node.arguments[0];
        if (!options || options.type !== 'ObjectExpression') {
          findings.dynamic.push({
            pattern: `${name}(options)`,
            foundIn: scriptUrl,
          });
          return;
        }
        let declared = false;
        const url = objectProperty(options, 'url');
        if (url) {
          declared = true;
          linked('swagger-ui', literalValue(url), 'SwaggerUIBundle.url');
        }
        const urls = objectProperty(options, 'urls');
        if (urls) {
          declared = true;
          const value = literalValue(urls);
          if (Array.isArray(value)) {
            for (const entry of value) {
              if (entry && typeof entry === 'object' && !Array.isArray(entry))
                linked(
                  'swagger-ui',
                  entry.url ?? null,
                  'SwaggerUIBundle.urls',
                  typeof entry.name === 'string' ? entry.name : undefined,
                );
            }
          } else {
            findings.dynamic.push({
              pattern: 'SwaggerUIBundle.urls',
              foundIn: scriptUrl,
            });
          }
        }
        const spec = objectProperty(options, 'spec');
        if (spec) {
          declared = true;
          const value = literalValue(spec);
          if (value !== DYNAMIC && value && typeof value === 'object')
            findings.candidates.push({
              framework: 'swagger-ui',
              mode: 'embedded',
              document: value,
              foundIn: scriptUrl,
              pattern: 'SwaggerUIBundle.spec',
            });
          else {
            const fetched = fetchedSpecification(spec, ancestors);
            const url = fetched
              ? resolveCandidateUrl(
                  fetched,
                  pageUrl,
                  scriptUrl,
                  'fetch(literal) -> SwaggerUIBundle.spec',
                  diagnostics,
                )
              : undefined;
            if (url)
              findings.candidates.push({
                framework: 'swagger-ui',
                mode: 'linked',
                url,
                foundIn: scriptUrl,
                pattern: 'fetch(literal) -> SwaggerUIBundle.spec',
              });
            else
              findings.dynamic.push({
                pattern: 'SwaggerUIBundle.spec',
                foundIn: scriptUrl,
              });
          }
        }
        const configUrl = objectProperty(options, 'configUrl');
        if (configUrl) {
          declared = true;
          const value = literalValue(configUrl);
          if (typeof value === 'string') {
            const url = resolveCandidateUrl(
              value,
              pageUrl,
              scriptUrl,
              'SwaggerUIBundle.configUrl',
              diagnostics,
            );
            if (url) findings.configUrls.push({ url, foundIn: scriptUrl });
          } else
            findings.dynamic.push({
              pattern: 'SwaggerUIBundle.configUrl',
              foundIn: scriptUrl,
            });
        }
        if (!declared)
          findings.dynamic.push({
            pattern: 'SwaggerUIBundle without url, urls, spec, or configUrl',
            foundIn: scriptUrl,
          });
      } else if (name === 'Redoc.init') {
        findings.frameworks.add('redoc');
        const value = literalValue(node.arguments[0] as Expression);
        if (typeof value === 'string') linked('redoc', value, 'Redoc.init');
        else if (value !== DYNAMIC && value && typeof value === 'object')
          findings.candidates.push({
            framework: 'redoc',
            mode: 'embedded',
            document: value,
            foundIn: scriptUrl,
            pattern: 'Redoc.init',
          });
        else
          findings.dynamic.push({ pattern: 'Redoc.init', foundIn: scriptUrl });
      } else if (
        name === 'Scalar.createApiReference' ||
        name === 'createApiReference' ||
        name === 'Scalar.initialize' ||
        name === 'ScalarApiReference.initialize'
      ) {
        findings.frameworks.add('scalar');
        const argument = name.endsWith('createApiReference')
          ? (node.arguments[1] as Expression | undefined)
          : (node.arguments[0] as Expression | undefined);
        const pattern = `${name}.configuration`;
        if (
          !scalarConfiguration(
            literalValue(argument),
            pageUrl,
            scriptUrl,
            pattern,
            findings,
            diagnostics,
          )
        )
          findings.dynamic.push({ pattern, foundIn: scriptUrl });
      }
    },
    VariableDeclarator(node) {
      // redoc-cli bundles embed the specification as `const __redoc_state = { spec: { data: … } }`.
      if (node.id.type !== 'Identifier' || node.id.name !== '__redoc_state')
        return;
      findings.frameworks.add('redoc');
      const state = literalValue(node.init as Expression);
      const data =
        state !== DYNAMIC &&
        state &&
        typeof state === 'object' &&
        !Array.isArray(state) &&
        state.spec &&
        typeof state.spec === 'object' &&
        !Array.isArray(state.spec)
          ? state.spec.data
          : undefined;
      if (data && typeof data === 'object')
        findings.candidates.push({
          framework: 'redoc',
          mode: 'embedded',
          document: data,
          foundIn: scriptUrl,
          pattern: '__redoc_state.spec.data',
        });
      else
        findings.dynamic.push({ pattern: '__redoc_state', foundIn: scriptUrl });
    },
  });
}

function admitted(
  url: string,
  pageUrl: string,
  allow: readonly string[],
): boolean {
  try {
    const target = new URL(url);
    if (!/^https?:$/.test(target.protocol)) return false;
    return (
      target.origin === new URL(pageUrl).origin ||
      allow.some((prefix) => urlWithinPrefix(url, prefix))
    );
  } catch {
    return false;
  }
}

/** The locations discovery may fetch for a page: its own origin and the configured allow prefixes. */
export function discoveryBoundary(
  pageUrl: string,
  allow: readonly string[] = [],
): FetchBoundary {
  return (url) =>
    admitted(url, pageUrl, allow)
      ? undefined
      : 'outside the page origin and openapiDiscovery.allow';
}

function sameCandidate(
  left: SpecificationCandidate,
  right: SpecificationCandidate,
): boolean {
  return (
    left.mode === right.mode &&
    (left.mode === 'linked'
      ? left.url === right.url
      : JSON.stringify(left.document) === JSON.stringify(right.document) &&
        left.text === right.text)
  );
}

const OPENAPI_MEDIA_TYPE =
  /^application\/(?:vnd\.oai\.openapi(?:\+(?:json|yaml))?|openapi\+(?:json|yaml))\s*(?:;.*)?$/i;
const SPECIFICATION_FILE_NAME =
  /(?:^|\/)(?:openapi|swagger)(?:[-_.][\w-]+)*\.(?:json|ya?ml)$/i;

/**
 * Renderer-independent references, found on every page after the renderer passes: a
 * `<link rel="alternate">` with an OpenAPI media type, which explicitly declares the document, and a
 * same-origin link whose file name is `openapi` or `swagger` with a JSON or YAML extension, which
 * only suggests one and is marked `confidence: 'filename'`.
 */
function genericCandidates(
  $: cheerio.CheerioAPI,
  pageUrl: string,
  findings: ScriptFindings,
  diagnostics: ExtractionDiagnostic[],
): void {
  const pattern = 'link[rel=alternate][type=OpenAPI]';
  $('link[rel][href][type]').each((_, element) => {
    const rel = ($(element).attr('rel') ?? '').toLowerCase().split(/\s+/);
    if (!rel.includes('alternate')) return;
    if (!OPENAPI_MEDIA_TYPE.test(($(element).attr('type') ?? '').trim()))
      return;
    const url = resolveCandidateUrl(
      $(element).attr('href') ?? '',
      pageUrl,
      pageUrl,
      pattern,
      diagnostics,
    );
    if (url)
      findings.candidates.push({
        framework: 'generic',
        mode: 'linked',
        url,
        foundIn: pageUrl,
        pattern,
      });
  });
  const origin = new URL(pageUrl).origin;
  $('a[href]').each((_, element) => {
    let target: URL;
    try {
      target = new URL($(element).attr('href') ?? '', pageUrl);
    } catch {
      return;
    }
    if (target.origin !== origin) return;
    if (!SPECIFICATION_FILE_NAME.test(target.pathname)) return;
    findings.candidates.push({
      framework: 'generic',
      confidence: 'filename',
      mode: 'linked',
      url: target.toString(),
      foundIn: pageUrl,
      pattern: 'OpenAPI file-name link',
    });
  });
}

/**
 * Finds the OpenAPI documents behind supported reference pages from static HTML and the
 * configuration scripts and files it references. Scripts are parsed, never executed; references
 * outside the page origin and the allow list are reported instead of fetched.
 */
export async function discoverSpecifications(
  page: DocumentationPage,
  options: DiscoveryOptions,
): Promise<DiscoveryResult> {
  const $ = cheerio.load(page.html);
  const allow = options.allow ?? [];
  const maxBytes = options.maxBytes ?? 2_000_000;
  const diagnostics: ExtractionDiagnostic[] = [];
  const findings: ScriptFindings = {
    candidates: [],
    configUrls: [],
    dynamic: [],
    frameworks: new Set(),
  };

  if (
    $('#swagger-ui, .swagger-ui').length ||
    $('script[src*="swagger-ui"], link[href*="swagger-ui"]').length
  )
    findings.frameworks.add('swagger-ui');
  if ($('redoc').length || $('script[src*="redoc"]').length)
    findings.frameworks.add('redoc');
  const scalarElements = $(
    '#api-reference[data-url], #api-reference[data-configuration]',
  );
  const scalarScripts = $('script[src]').filter((_, element) =>
    /(?:@scalar\/api-reference|scalar[-./]api-reference|api-reference[-./]scalar)/i.test(
      $(element).attr('src') ?? '',
    ),
  );
  if (scalarElements.length || scalarScripts.length)
    findings.frameworks.add('scalar');
  $('#api-reference[data-url]').each((_, element) => {
    const value = $(element).attr('data-url');
    if (value) {
      const url = resolveCandidateUrl(
        value,
        page.url,
        page.url,
        '#api-reference[data-url]',
        diagnostics,
      );
      if (url)
        findings.candidates.push({
          framework: 'scalar',
          mode: 'linked',
          url,
          foundIn: page.url,
          pattern: '#api-reference[data-url]',
        });
    }
  });
  $('#api-reference[data-configuration]').each((_, element) => {
    const raw = $(element).attr('data-configuration');
    if (!raw) return;
    try {
      const found = scalarConfiguration(
        JSON.parse(raw) as JsonValue,
        page.url,
        page.url,
        '[data-configuration]',
        findings,
        diagnostics,
      );
      if (!found)
        findings.dynamic.push({
          pattern:
            '#api-reference[data-configuration] without url, sources, or content',
          foundIn: page.url,
        });
    } catch {
      findings.dynamic.push({
        pattern: '#api-reference[data-configuration]',
        foundIn: page.url,
      });
    }
  });

  const gitBookOpenApi = $('.openapi-operation.openapi-block').length > 0;
  if (gitBookOpenApi) findings.frameworks.add('gitbook');
  if (gitBookOpenApi)
    $('a[href]').each((_, element) => {
      const href = $(element).attr('href');
      const label = $(element).text().replace(/\s+/g, ' ').trim();
      if (
        !href ||
        !/(?:openapi|swagger)[^/]*\.(?:json|ya?ml)(?:$|[?#])/i.test(
          `${label} ${href}`,
        )
      )
        return;
      const url = resolveCandidateUrl(
        href,
        page.url,
        page.url,
        'GitBook OpenAPI source link',
        diagnostics,
      );
      if (url)
        findings.candidates.push({
          framework: 'gitbook',
          mode: 'linked',
          url,
          foundIn: page.url,
          pattern: 'GitBook OpenAPI source link',
        });
    });
  const docusaurusOpenApi =
    !gitBookOpenApi && $('.api-method, [class*="openapi-"]').length > 0;
  if (docusaurusOpenApi) findings.frameworks.add('docusaurus-openapi-docs');
  if (docusaurusOpenApi)
    $('a[href]').each((_, element) => {
      const href = $(element).attr('href');
      const label = $(element).text().replace(/\s+/g, ' ').trim();
      if (
        !href ||
        (!/download\s+openapi\s+spec/i.test(label) &&
          !/(?:^|\/)openapi\.(?:json|ya?ml)(?:$|[?#])/i.test(href))
      )
        return;
      findings.frameworks.add('docusaurus-openapi-docs');
      const url = resolveCandidateUrl(
        href,
        page.url,
        page.url,
        'docusaurus-plugin-openapi-docs download link',
        diagnostics,
      );
      if (url)
        findings.candidates.push({
          framework: 'docusaurus-openapi-docs',
          mode: 'linked',
          url,
          foundIn: page.url,
          pattern: 'docusaurus-plugin-openapi-docs download link',
        });
    });
  $('redoc[spec-url]').each((_, element) => {
    const value = $(element).attr('spec-url');
    if (value)
      findings.candidates.push({
        framework: 'redoc',
        mode: 'linked',
        url: new URL(value, page.url).toString(),
        foundIn: page.url,
        pattern: 'redoc[spec-url]',
      });
  });
  $('script:not([src])').each((_, element) =>
    scanScript($(element).text(), page.url, page.url, findings, diagnostics),
  );

  // Swagger UI 4+ keeps its configuration in swagger-initializer.js; other deployments use similar files.
  const configScripts = $('script[src]')
    .toArray()
    .map((element) => $(element).attr('src') ?? '')
    .filter(
      (src) =>
        /initializer|swagger-config|swagger(?:-ui)?-init|redoc-init|scalar-(?:config|init)|api-reference-init/i.test(
          src,
        ) && !/bundle|standalone|\.min\./i.test(src),
    )
    .map((src) => new URL(src, page.url).toString());
  for (const scriptUrl of [...new Set(configScripts)]) {
    if (!admitted(scriptUrl, page.url, allow)) {
      diagnostics.push({
        code: 'OPENAPI_DISCOVERY_BLOCKED',
        severity: 'warning',
        message: `Configuration script ${scriptUrl} is outside the page origin and openapiDiscovery.allow; it was not read.`,
        suggestion:
          'Add its URL prefix to openapiDiscovery.allow or configure an openapi/document source.',
      });
      continue;
    }
    const result = await options.fetcher(
      scriptUrl,
      maxBytes,
      discoveryBoundary(page.url, allow),
    );
    if (!result.ok || result.text === undefined) {
      diagnostics.push({
        code: 'OPENAPI_DISCOVERY_SCRIPT_UNAVAILABLE',
        severity: 'warning',
        message: `Configuration script ${scriptUrl} could not be read: ${result.error ?? `HTTP ${result.status}`}.`,
      });
      continue;
    }
    // Browser URL references in a script resolve against the document, not the script location.
    scanScript(result.text, result.finalUrl, page.url, findings, diagnostics);
  }
  for (const { url } of findings.configUrls) {
    if (!admitted(url, page.url, allow)) {
      diagnostics.push({
        code: 'OPENAPI_DISCOVERY_BLOCKED',
        severity: 'warning',
        message: `Swagger UI configuration ${url} is outside the page origin and openapiDiscovery.allow; it was not read.`,
        suggestion: 'Add its URL prefix to openapiDiscovery.allow.',
      });
      continue;
    }
    const result = await options.fetcher(
      url,
      maxBytes,
      discoveryBoundary(page.url, allow),
    );
    let config: unknown;
    try {
      config = result.ok && result.text ? JSON.parse(result.text) : undefined;
    } catch {
      config = undefined;
    }
    if (!config || typeof config !== 'object') {
      diagnostics.push({
        code: 'OPENAPI_DISCOVERY_SCRIPT_UNAVAILABLE',
        severity: 'warning',
        message: `Swagger UI configuration ${url} could not be read as JSON.`,
      });
      continue;
    }
    // Relative entries resolve against where the configuration was served, after any redirect.
    const served = result.finalUrl;
    const record = config as { url?: unknown; urls?: unknown };
    if (typeof record.url === 'string')
      findings.candidates.push({
        framework: 'swagger-ui',
        mode: 'linked',
        url: new URL(record.url, served).toString(),
        foundIn: served,
        pattern: 'configUrl.url',
      });
    for (const entry of Array.isArray(record.urls) ? record.urls : []) {
      if (entry && typeof entry.url === 'string')
        findings.candidates.push({
          framework: 'swagger-ui',
          mode: 'linked',
          url: new URL(entry.url, served).toString(),
          foundIn: served,
          pattern: 'configUrl.urls',
          name: typeof entry.name === 'string' ? entry.name : undefined,
        });
    }
  }

  genericCandidates($, page.url, findings, diagnostics);
  const candidates = findings.candidates.filter(
    (candidate, index) =>
      findings.candidates.findIndex((other) =>
        sameCandidate(candidate, other),
      ) === index,
  );
  if (findings.frameworks.size && !candidates.length) {
    diagnostics.push({
      code: 'OPENAPI_DISCOVERY_UNRESOLVED',
      severity: 'warning',
      message: findings.dynamic.length
        ? `The page bootstraps ${[...findings.frameworks].join(' and ')} with values computed in the browser (${findings.dynamic.map((entry) => entry.pattern).join(', ')}); the specification location cannot be determined statically.`
        : `The page looks like ${[...findings.frameworks].join(' and ')}, but no specification reference was found in its static HTML or configuration scripts.`,
      suggestion:
        'Configure an openapi/document source with the specification URL or file.',
      details: {
        frameworks: [...findings.frameworks],
        patterns: findings.dynamic.map((entry) => entry.pattern),
      },
    });
  } else if (findings.dynamic.length) {
    diagnostics.push({
      code: 'OPENAPI_DISCOVERY_PARTIAL',
      severity: 'info',
      message: `Some bootstrap values are computed in the browser and were ignored (${findings.dynamic.map((entry) => entry.pattern).join(', ')}).`,
    });
  }
  if (candidates.length > 1) {
    diagnostics.push({
      code: 'OPENAPI_DISCOVERY_MULTIPLE_CANDIDATES',
      severity: 'warning',
      message: `The page references ${candidates.length} specifications; each is registered as its own source snapshot.`,
      suggestion:
        'Review whether every listed specification belongs to this documentation, or configure openapi/document sources explicitly.',
      details: {
        candidates: candidates.map(
          (candidate) =>
            candidate.url ?? `${candidate.foundIn} (${candidate.pattern})`,
        ),
      },
    });
  }
  for (const candidate of candidates.filter(
    (entry) =>
      entry.mode === 'linked' && !admitted(entry.url ?? '', page.url, allow),
  )) {
    diagnostics.push({
      code: 'OPENAPI_DISCOVERY_BLOCKED',
      severity: 'warning',
      message: `Specification ${candidate.url} is outside the page origin and openapiDiscovery.allow; it was not fetched.`,
      suggestion:
        'Add its URL prefix to openapiDiscovery.allow or configure an openapi/document source.',
    });
  }
  return {
    frameworks: [...findings.frameworks],
    candidates: candidates.filter(
      (entry) =>
        entry.mode === 'embedded' || admitted(entry.url ?? '', page.url, allow),
    ),
    diagnostics,
  };
}
