import type { ApplicationStatusPolicy } from '../contracts/documentation-contract.js';
import type { ReconciliationConfiguration } from '../reconciliation/configured.js';
import type { ReadinessConfiguration } from '../output/release-readiness.js';
import type { PluginConfig } from '../plugins/load.js';
import type { ExtensionRegistry } from '../plugins/registry.js';
import type { AuthenticationConfig } from './authentication.js';

export const HEADING_ROLES = [
  'request',
  'requiredParameters',
  'optionalParameters',
  'responseSchema',
] as const;
export const PARAMETER_COLUMN_ROLES = [
  'name',
  'type',
  'required',
  'description',
  'example',
  'default',
  'allowed',
  'location',
  'min',
  'max',
] as const;
export const RESPONSE_COLUMN_ROLES = [
  'name',
  'path',
  'type',
  'required',
  'description',
  'example',
] as const;
export const TABLE_SELECTOR_ROLES = [
  'parameters',
  'responseFields',
  'applicationStatuses',
] as const;

/** Built-in structured-field readers that `html.structuredFields` may name. */
export const STRUCTURED_FIELD_READERS = ['gitbook-openapi'] as const;
export type StructuredFieldReaderName =
  (typeof STRUCTURED_FIELD_READERS)[number];
/** Readers used when `html.structuredFields` is unset; `[]` turns them all off. */
export const DEFAULT_STRUCTURED_FIELDS: readonly StructuredFieldReaderName[] = [
  'gitbook-openapi',
];

export type HeadingRole = (typeof HEADING_ROLES)[number];
export type ParameterColumnRole = (typeof PARAMETER_COLUMN_ROLES)[number];
export type ResponseColumnRole = (typeof RESPONSE_COLUMN_ROLES)[number];
export type TableSelectorRole = (typeof TABLE_SELECTOR_ROLES)[number];

export interface HtmlRoleSelectors {
  sections?: Partial<Record<HeadingRole, string>>;
  tables?: Partial<Record<TableSelectorRole, string>>;
  columns?: {
    parameters?: Partial<Record<ParameterColumnRole, string>>;
    responseFields?: Partial<Record<ResponseColumnRole, string>>;
  };
}

export interface StructuredFieldSelectors {
  row: string;
  name: string;
  type?: string;
  required?: string;
  optional?: string;
  description?: string;
  example?: string;
}

export interface StructuredMarkupSelectors {
  endpoint?: { container: string; method: string; path: string };
  parameters?: StructuredFieldSelectors & { location?: string };
  responseFields?: StructuredFieldSelectors;
}

/**
 * Declarative HTML structure hints. Aliases extend the built-in vocabulary; selectors narrow
 * where extraction looks. None of these settings can execute code.
 */
export interface HtmlExtractionSettings {
  contentSelector?: string;
  endpointSelector?: string;
  ignoreSelectors?: string[];
  headings?: Partial<Record<HeadingRole, string[]>>;
  tableColumns?: Partial<Record<ParameterColumnRole, string[]>>;
  responseTableColumns?: Partial<Record<ResponseColumnRole, string[]>>;
  /** Selector-first section, table, and column roles. Text aliases remain fallbacks. */
  selectors?: HtmlRoleSelectors;
  requestExampleSelector?: string;
  responseExampleSelector?: string;
  attributes?: { method?: string; path?: string };
  /**
   * Built-in readers for renderer-specific structured markup, in order. Defaults to
   * `DEFAULT_STRUCTURED_FIELDS`; `[]` disables the built-in readers.
   */
  structuredFields?: StructuredFieldReaderName[];
  structuredFieldSelectors?: StructuredMarkupSelectors;
}

export interface ProfileDefinition {
  description?: string;
  extends?: string;
  detect?: { generator?: string[]; selectors?: string[] };
  html: HtmlExtractionSettings;
}

/** OpenAPI import settings for `openapi/document` sources and for specifications discovered on HTML pages. */
export interface OpenApiSourceSettings {
  /** `servers` (default) prefixes operation paths with the servers' shared base path, `none` keeps spec paths, or a literal prefix such as `/v1`. */
  pathPrefix?: string;
  references?: {
    external?: 'none' | 'same-location' | 'allow-list';
    allow?: string[];
    maxDocuments?: number;
    maxBytes?: number;
    maxTotalBytes?: number;
  };
}

/** Swagger UI and Redoc specification discovery on documentation pages. */
export interface OpenApiDiscoverySettings {
  enabled?: boolean;
  /** URL prefixes from which discovered specifications may be fetched besides the page's own origin. */
  allow?: string[];
  /** Also run HTML extraction on pages whose specification was discovered. */
  extractHtml?: boolean;
  maxSpecifications?: number;
}

export interface SourceLineageConfig {
  relation: string;
  sourceId: string;
}

export interface SourceConfig {
  id: string;
  kind: string;
  location: string;
  label?: string;
  revision?: string;
  environment?: string;
  provider?: string;
  adapter?: string;
  profile?: string;
  html?: HtmlExtractionSettings;
  pages?: string[];
  maxPages?: number;
  allow?: string[];
  deny?: string[];
  lineage?: SourceLineageConfig[];
  openapi?: OpenApiSourceSettings;
  openapiDiscovery?: OpenApiDiscoverySettings;
  /**
   * The routes the source is meant to document, as globs over paths (`/orders/*`). An operation
   * on a covered route that the source lacks is a difference that needs review; without a
   * declaration, a source covers the routes it documents.
   */
  coverage?: { paths: string[] };
}

export interface ResolvedSourceConfig extends SourceConfig {
  /** Location as written in configuration, kept for sanitized reporting. */
  configuredLocation: string;
  /** Effective provider name selected for this source kind. */
  provider: string;
  /** Effective HTML settings after profile and source-level layering. */
  htmlSettings?: HtmlExtractionSettings;
  /** Profiles applied in precedence order, from the most general to the selected profile. */
  profileChain?: string[];
  pages?: string[];
  maxPages?: number;
  allow?: string[];
  deny?: string[];
  /** True when the source was synthesized from legacy top-level fields. */
  legacy?: boolean;
  /** False for a source registered only because a selected source's lineage references it. */
  acquired?: boolean;
}

export interface ConfigurationIssue {
  path: string;
  message: string;
  suggestion?: string;
}

export class ConfigurationError extends Error {
  constructor(
    readonly issues: ConfigurationIssue[],
    readonly origin = 'configuration',
  ) {
    super(
      `Invalid ${origin}:\n${issues.map((issue) => `- ${issue.path || '/'}: ${issue.message}${issue.suggestion ? ` (${issue.suggestion})` : ''}`).join('\n')}`,
    );
    this.name = 'ConfigurationError';
  }
}

export interface RequestSettings {
  timeoutMs?: number;
  retries?: number;
  concurrency?: number;
  minIntervalMsPerHost?: number;
  maxResponseBytes?: number;
  userAgent: string;
}

export interface ProbeSettings {
  maxGeneratedPerEndpoint: number;
  testOptionalOmission: boolean;
  testRequiredOmission: boolean;
  testBooleans: boolean;
  testEnums: boolean;
  testInvalidEnums: boolean;
  testDocumentedBounds: boolean;
  maxProbesPerProvider?: number;
  unauthenticatedNegatives?: boolean;
}

export interface ValidatorConfig {
  docsRoot?: string | null;
  apiBaseUrl?: string | null;
  outputDir?: string;
  postmanCollection?: string | null;
  pages?: string[];
  dryRun?: boolean;
  allowWriteMethods?: boolean;
  maxPages?: number;
  allow?: string[];
  deny?: string[];
  request?: RequestSettings;
  probe?: ProbeSettings;
  acceptance?: {
    classifier?: string;
    applicationStatus?: ApplicationStatusPolicy;
    booleanField?: { path: string; acceptedValue?: boolean };
  };
  auth: AuthenticationConfig;
  redaction?: { sensitiveNames?: string[] };
  manualOverrides?: Record<string, unknown>;
  sources?: SourceConfig[];
  profiles?: Record<string, ProfileDefinition>;
  reconciliation?: ReconciliationConfiguration;
  readiness?: ReadinessConfiguration;
  planning?: {
    /**
     * Regular expressions that also mark a path segment as a concrete value, such as
     * `^acct_[A-Za-z0-9]{8,}$` for prefixed record IDs. Matched against each whole segment.
     */
    concretePathSegmentPatterns?: string[];
  };
  openapiOutput?: { enabled?: boolean; title?: string; version?: string };
  plugins?: PluginConfig[];
  runtimeSecrets?: Set<string>;
  unresolvedCredentials?: string[];
  [key: string]: unknown;
}

export interface ResolvedValidatorConfig extends ValidatorConfig {
  docsRoot: string | null;
  apiBaseUrl: string | null;
  outputDir: string;
  postmanCollection: string | null;
  pages: string[];
  dryRun: boolean;
  allowWriteMethods: boolean;
  maxPages: number;
  allow: string[];
  deny: string[];
  request: Required<RequestSettings>;
  probe: ProbeSettings;
  manualOverrides: Record<string, unknown>;
  sources: ResolvedSourceConfig[];
  referencedSources?: ResolvedSourceConfig[];
  extensions?: ExtensionRegistry;
}

export interface MaterializeConfig {
  docsRoot?: string | null;
  apiBaseUrl?: string | null;
  auth: { headers: Record<string, string>; query: Record<string, string> };
  request?: Pick<RequestSettings, 'userAgent'>;
}
