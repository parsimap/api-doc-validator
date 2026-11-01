import * as cheerio from 'cheerio';
import {
  parse as parseScript,
  type Expression,
  type Node,
  type ObjectExpression,
  type SpreadElement,
} from 'acorn';
import { simple as walk } from 'acorn-walk';
import type { ExtractionDiagnostic } from '../evidence/model.js';
import type { DocumentationPage, JsonValue } from '../types.js';
import {
  urlWithinPrefix,
  type FetchBoundary,
  type TextFetcher,
} from './references.js';

export type DocumentationFramework = 'swagger-ui' | 'redoc';

/** A specification a documentation page points at, before it is read. */
export interface SpecificationCandidate {
  framework: DocumentationFramework;
  mode: 'linked' | 'embedded';
  /** Absolute URL of a linked specification. */
  url?: string;
  /** Specification object embedded in the page or its configuration script. */
  document?: JsonValue;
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

interface ScriptFindings {
  candidates: SpecificationCandidate[];
  configUrls: Array<{ url: string; foundIn: string }>;
  dynamic: Array<{ pattern: string; foundIn: string }>;
  frameworks: Set<DocumentationFramework>;
}

/** Reads Swagger UI and Redoc bootstrap calls from a script without executing it. */
function scanScript(
  source: string,
  scriptUrl: string,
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
      if (/SwaggerUI|Redoc/.test(source)) {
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
      findings.candidates.push({
        framework,
        mode: 'linked',
        url: new URL(value, scriptUrl).toString(),
        foundIn: scriptUrl,
        pattern,
        name,
      });
    } else {
      findings.dynamic.push({ pattern, foundIn: scriptUrl });
    }
  };
  walk(program, {
    CallExpression(node) {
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
          else
            findings.dynamic.push({
              pattern: 'SwaggerUIBundle.spec',
              foundIn: scriptUrl,
            });
        }
        const configUrl = objectProperty(options, 'configUrl');
        if (configUrl) {
          declared = true;
          const value = literalValue(configUrl);
          if (typeof value === 'string')
            findings.configUrls.push({
              url: new URL(value, scriptUrl).toString(),
              foundIn: scriptUrl,
            });
          else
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
      : JSON.stringify(left.document) === JSON.stringify(right.document))
  );
}

/**
 * Finds the OpenAPI documents behind Swagger UI and Redoc pages from static HTML and the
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
    scanScript($(element).text(), page.url, findings, diagnostics),
  );

  // Swagger UI 4+ keeps its configuration in swagger-initializer.js; other deployments use similar files.
  const configScripts = $('script[src]')
    .toArray()
    .map((element) => $(element).attr('src') ?? '')
    .filter(
      (src) =>
        /initializer|swagger-config|swagger-ui-init|redoc-init/i.test(src) &&
        !/bundle|standalone|\.min\./i.test(src),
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
    // Relative bootstrap values resolve against where the script was served, after any redirect.
    scanScript(result.text, result.finalUrl, findings, diagnostics);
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
