import fs from 'node:fs/promises';
import path from 'node:path';
import { manualContractSchema } from '../contracts/manual-contract.js';
import { validateSchema } from '../core/artifact-validation.js';
import { closestName } from './schema.js';
import {
  mergeHtmlSettings,
  resolveProfile,
  validateHtmlSettings,
  type ProfileRegistry,
} from './profiles.js';
import type {
  ConfigurationIssue,
  ResolvedSourceConfig,
  SourceConfig,
} from './model.js';
import type { CliArgs, ValidatorConfig } from '../types.js';
import { regexPatternBody } from '../util.js';
import { fileStatus, fileStatusMessage } from '../file-status.js';
import { postmanCollectionIssues } from '../postman.js';
import {
  BUILT_IN_EXTENSION_NAMES,
  BUILT_IN_SOURCE_KIND_PROVIDERS,
} from '../extension/catalog.js';

export interface SourceExtensions {
  sourceKindProviders(): Record<string, string>;
  documentationAdapterNames(): string[];
}

const BUILT_IN_SOURCE_EXTENSIONS: SourceExtensions = {
  sourceKindProviders: () => ({ ...BUILT_IN_SOURCE_KIND_PROVIDERS }),
  documentationAdapterNames: () => [
    ...BUILT_IN_EXTENSION_NAMES['documentation-adapter'],
  ],
};

/** Built-in providers by source kind. Kinds are namespaced strings, not a closed core enum. */
export const SOURCE_KIND_PROVIDERS: Readonly<Record<string, string>> =
  BUILT_IN_SOURCE_KIND_PROVIDERS;
export const DOCUMENTATION_ADAPTERS: readonly string[] =
  BUILT_IN_EXTENSION_NAMES['documentation-adapter'];

export const LEGACY_DOCUMENTATION_SOURCE_ID = 'documentation';
export const LEGACY_POSTMAN_SOURCE_ID = 'postman-collection';

const HTML_ONLY_FIELDS = [
  'profile',
  'html',
  'pages',
  'maxPages',
  'allow',
  'deny',
  'adapter',
  'openapiDiscovery',
] as const;
const LEGACY_SOURCE_FIELDS = [
  'docsRoot',
  'postmanCollection',
  'pages',
] as const;

export function isHtmlSource(source: Pick<SourceConfig, 'kind'>): boolean {
  return source.kind === 'documentation/html';
}

export function isOpenApiSource(source: Pick<SourceConfig, 'kind'>): boolean {
  return source.kind === 'openapi/document';
}

function isFileSource(source: Pick<SourceConfig, 'kind'>): boolean {
  return !isHtmlSource(source);
}

/** A source whose kind a plugin evidence provider claims. */
export function isPluginSource(source: Pick<SourceConfig, 'kind'>): boolean {
  return !Object.hasOwn(BUILT_IN_SOURCE_KIND_PROVIDERS, source.kind);
}

/** An invalid `/…/` crawl filter would otherwise fall back to a plain-text match that never matches. */
function crawlPatternIssues(
  patterns: readonly string[] | undefined,
  at: string,
): ConfigurationIssue[] {
  return (patterns ?? []).flatMap((pattern, index) => {
    const body = regexPatternBody(pattern);
    if (body === undefined) return [];
    try {
      new RegExp(body, 'i');
      return [];
    } catch (error) {
      return [
        {
          path: `${at}.${index}`,
          message: `Invalid regular expression ${pattern}: ${error instanceof Error ? error.message : String(error)}`,
          suggestion:
            'Fix the expression, or remove the surrounding slashes to match the text literally',
        },
      ];
    }
  });
}

/** Synthesizes sources from the pre-Phase 2 top-level fields so simple configurations keep working. */
export function legacySources(config: ValidatorConfig): SourceConfig[] {
  const sources: SourceConfig[] = [];
  if (config.docsRoot) {
    sources.push({
      id: LEGACY_DOCUMENTATION_SOURCE_ID,
      kind: 'documentation/html',
      location: config.docsRoot,
      pages: config.pages ?? [],
    });
  }
  if (config.postmanCollection) {
    sources.push({
      id: LEGACY_POSTMAN_SOURCE_ID,
      kind: 'collection/postman',
      location: config.postmanCollection,
    });
  }
  return sources;
}

async function jsonFileIssues(
  file: string,
  check: (document: unknown) => string[],
): Promise<string[]> {
  let document: unknown;
  try {
    document = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    return [
      `not readable JSON (${error instanceof Error ? error.message : String(error)})`,
    ];
  }
  return check(document);
}

/** File sources whose content is checked with configuration, before any network activity. */
const FILE_SOURCE_CHECKS: Readonly<
  Record<string, { label: string; check: (document: unknown) => string[] }>
> = {
  'manual/contract': {
    label: 'Contract file',
    check: (document) => validateSchema(manualContractSchema, document),
  },
  'collection/postman': {
    label: 'Postman collection',
    check: postmanCollectionIssues,
  },
};

export interface SourceResolutionInput {
  /** Configuration after defaults, profiles, file values, command-line overrides, and interpolation. */
  config: ValidatorConfig;
  /** Raw file configuration, used to detect conflicting source modes. */
  fileConfig: Record<string, unknown>;
  cli: CliArgs;
  profiles: ProfileRegistry;
  /** Plugin-provided source kinds and documentation adapters. */
  extensions?: SourceExtensions;
}

function absoluteHttpUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export interface SourceResolution {
  /** Sources selected for acquisition. */
  sources: ResolvedSourceConfig[];
  /** Unselected sources that selected sources reference through lineage; registered, never acquired. */
  referencedSources: ResolvedSourceConfig[];
  issues: ConfigurationIssue[];
}

/** Follows lineage from the selected sources so every persisted lineage reference resolves. */
function lineageClosure(
  declared: readonly SourceConfig[],
  selected: ReadonlySet<string>,
): SourceConfig[] {
  const byId = new Map(declared.map((source) => [source.id, source]));
  const referenced = new Map<string, SourceConfig>();
  const pending = [...selected];
  while (pending.length) {
    for (const lineage of byId.get(pending.pop())?.lineage ?? []) {
      const target = byId.get(lineage.sourceId);
      if (!target || selected.has(target.id) || referenced.has(target.id))
        continue;
      referenced.set(target.id, target);
      pending.push(target.id);
    }
  }
  return [...referenced.values()];
}

export async function resolveSources(
  input: SourceResolutionInput,
): Promise<SourceResolution> {
  const { config, fileConfig, cli, profiles } = input;
  const extensions = input.extensions ?? BUILT_IN_SOURCE_EXTENSIONS;
  const kindProviders = extensions.sourceKindProviders();
  const adapters = extensions.documentationAdapterNames();
  const issues: ConfigurationIssue[] = [
    ...crawlPatternIssues(config.allow, 'allow'),
    ...crawlPatternIssues(config.deny, 'deny'),
  ];
  const configured = Array.isArray(config.sources)
    ? (config.sources as SourceConfig[])
    : undefined;

  if (configured) {
    for (const field of LEGACY_SOURCE_FIELDS) {
      const value = fileConfig[field];
      if (
        value !== undefined &&
        value !== null &&
        !(Array.isArray(value) && value.length === 0)
      ) {
        issues.push({
          path: field,
          message: `"${field}" cannot be combined with "sources"; the two source modes conflict.`,
          suggestion:
            field === 'postmanCollection'
              ? 'Add a collection/postman entry to "sources" instead'
              : 'Move this value into a documentation/html entry in "sources"',
        });
      }
    }
    if (cli.docsRoot !== undefined)
      issues.push({
        path: '--docs',
        message: 'cannot be combined with configured "sources"',
        suggestion: 'Select configured sources with --source <id>',
      });
    if (cli.postmanCollection !== undefined)
      issues.push({
        path: '--postman',
        message: 'cannot be combined with configured "sources"',
        suggestion: 'Add a collection/postman entry to "sources" instead',
      });
  }

  const declared = configured ?? legacySources(config);
  const legacy = !configured;
  const ids = new Set<string>();
  for (const [index, source] of declared.entries()) {
    if (ids.has(source.id))
      issues.push({
        path: `sources.${index}.id`,
        message: `Duplicate source ID "${source.id}"`,
      });
    ids.add(source.id);
  }

  const selectedIds = cli.sourceIds?.length
    ? new Set(cli.sourceIds)
    : undefined;
  for (const id of selectedIds ?? []) {
    if (!ids.has(id)) {
      const suggestion = closestName(id, [...ids]);
      issues.push({
        path: '--source',
        message: `Unknown source ID "${id}"`,
        suggestion: suggestion
          ? `Did you mean "${suggestion}"?`
          : `Configured sources: ${[...ids].join(', ') || 'none'}`,
      });
    }
  }

  const resolved: ResolvedSourceConfig[] = [];
  for (const [index, source] of declared.entries()) {
    const at = legacy
      ? isHtmlSource(source)
        ? 'docsRoot'
        : 'postmanCollection'
      : `sources.${index}`;
    const expectedProvider = kindProviders[source.kind];
    if (!expectedProvider) {
      issues.push({
        path: `${at}.kind`,
        message: `No provider is registered for source kind "${source.kind}".`,
        suggestion: `Supported kinds: ${Object.keys(kindProviders).join(', ')}. Plugin source kinds require the plugin to be configured in "plugins"`,
      });
      continue;
    }
    if (source.provider && source.provider !== expectedProvider) {
      const known = Object.values(kindProviders);
      issues.push({
        path: `${at}.provider`,
        message: known.includes(source.provider)
          ? `Provider "${source.provider}" cannot handle source kind "${source.kind}".`
          : `Unknown provider "${source.provider}".`,
        suggestion: `Use "${expectedProvider}" or omit the field`,
      });
    }
    if (!isHtmlSource(source)) {
      for (const field of HTML_ONLY_FIELDS) {
        if (source[field] !== undefined)
          issues.push({
            path: `${at}.${field}`,
            message: `"${field}" applies only to documentation/html sources.`,
          });
      }
    }
    if (
      source.openapi !== undefined &&
      !isHtmlSource(source) &&
      !isOpenApiSource(source)
    ) {
      issues.push({
        path: `${at}.openapi`,
        message:
          '"openapi" applies only to openapi/document and documentation/html sources.',
      });
    }
    if (source.adapter && !adapters.includes(source.adapter)) {
      issues.push({
        path: `${at}.adapter`,
        message: `Unknown documentation adapter "${source.adapter}".`,
        suggestion: `Available adapters: ${adapters.join(', ')}`,
      });
    }
    for (const [lineageIndex, lineage] of (source.lineage ?? []).entries()) {
      if (lineage.sourceId === source.id)
        issues.push({
          path: `${at}.lineage.${lineageIndex}.sourceId`,
          message: 'A source cannot declare lineage to itself',
        });
      else if (!ids.has(lineage.sourceId))
        issues.push({
          path: `${at}.lineage.${lineageIndex}.sourceId`,
          message: `Lineage references unknown source "${lineage.sourceId}"`,
        });
    }

    if (selectedIds && !selectedIds.has(source.id)) continue;

    if (isHtmlSource(source)) {
      const location = absoluteHttpUrl(source.location);
      if (!location) {
        issues.push({
          path: `${at}${legacy ? '' : '.location'}`,
          message: `Documentation location must be an absolute http(s) URL, received "${source.location}"`,
        });
        continue;
      }
      let htmlSettings = mergeHtmlSettings({}, {});
      let profileChain: string[] | undefined;
      if (source.profile) {
        const result = resolveProfile(
          source.profile,
          profiles,
          `${at}.profile`,
        );
        issues.push(...result.issues);
        if (result.profile) {
          htmlSettings = result.profile.settings;
          profileChain = result.profile.chain;
        }
      }
      issues.push(...validateHtmlSettings(source.html, `${at}.html`));
      issues.push(
        ...crawlPatternIssues(source.allow, `${at}.allow`),
        ...crawlPatternIssues(source.deny, `${at}.deny`),
      );
      htmlSettings = mergeHtmlSettings(htmlSettings, source.html);
      const pages = (source.pages ?? []).flatMap((page) => {
        try {
          return [new URL(page, location).toString()];
        } catch {
          issues.push({
            path: `${at}.pages`,
            message: `Invalid page "${page}"`,
          });
          return [];
        }
      });
      resolved.push({
        ...source,
        configuredLocation: source.location,
        location,
        provider: expectedProvider,
        htmlSettings: Object.keys(htmlSettings).length
          ? htmlSettings
          : undefined,
        profileChain,
        pages,
        maxPages: source.maxPages ?? config.maxPages,
        allow: source.allow ?? config.allow ?? [],
        deny: source.deny ?? config.deny ?? [],
        legacy: legacy || undefined,
      });
    } else if (
      (isOpenApiSource(source) || isPluginSource(source)) &&
      absoluteHttpUrl(source.location)
    ) {
      // Remote specifications are fetched during acquisition, never during configuration validation.
      resolved.push({
        ...source,
        configuredLocation: source.location,
        location: absoluteHttpUrl(source.location),
        provider: expectedProvider,
        legacy: legacy || undefined,
      });
    } else if (isFileSource(source)) {
      const location = path.resolve(source.location);
      const status = await fileStatus(location);
      if (status.kind !== 'file') {
        issues.push({
          path: `${at}${legacy ? '' : '.location'}`,
          message: `Source file ${fileStatusMessage(status)}: ${source.location}`,
        });
        continue;
      }
      const fileCheck = Object.hasOwn(FILE_SOURCE_CHECKS, source.kind)
        ? FILE_SOURCE_CHECKS[source.kind]
        : undefined;
      if (fileCheck) {
        const fileIssues = await jsonFileIssues(location, fileCheck.check);
        if (fileIssues.length) {
          issues.push(
            ...fileIssues.map((message) => ({
              path: `${at}.location`,
              message: `${fileCheck.label} ${source.location} is invalid: ${message}`,
            })),
          );
          continue;
        }
      }
      resolved.push({
        ...source,
        configuredLocation: source.location,
        location,
        provider: expectedProvider,
        legacy: legacy || undefined,
      });
    }
  }

  const htmlSources = resolved.filter(isHtmlSource);
  if (cli.allSite) {
    for (const source of htmlSources) source.pages = [];
  } else if (cli.pages?.length && configured) {
    if (htmlSources.length !== 1) {
      issues.push({
        path: '--page',
        message: `applies to exactly one documentation/html source, but ${htmlSources.length} are selected`,
        suggestion: 'Select one source with --source <id>',
      });
    } else {
      htmlSources[0].pages = cli.pages.map((page) =>
        new URL(page, htmlSources[0].location).toString(),
      );
    }
  }
  if (cli.maxPages !== undefined) {
    for (const source of htmlSources) source.maxPages = cli.maxPages;
  }
  if (!issues.length && !resolved.length) {
    issues.push({
      path: configured ? 'sources' : 'docsRoot',
      message: 'No evidence source is configured.',
      suggestion: 'Provide --docs, set docsRoot, or add an entry to "sources"',
    });
  }
  const referencedSources = selectedIds
    ? lineageClosure(
        declared,
        new Set(resolved.map((source) => source.id)),
      ).flatMap((source): ResolvedSourceConfig[] => {
        const provider = kindProviders[source.kind];
        return provider
          ? [
              {
                ...source,
                configuredLocation: source.location,
                provider,
                acquired: false,
              },
            ]
          : [];
      })
    : [];
  return { sources: resolved, referencedSources, issues };
}
