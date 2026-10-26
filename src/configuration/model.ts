export const HEADING_ROLES = ['request', 'requiredParameters', 'optionalParameters', 'responseSchema'] as const;
export const PARAMETER_COLUMN_ROLES = ['name', 'type', 'required', 'description', 'example', 'default', 'allowed', 'location', 'min', 'max'] as const;
export const RESPONSE_COLUMN_ROLES = ['name', 'path', 'type', 'required', 'description', 'example'] as const;

export type HeadingRole = typeof HEADING_ROLES[number];
export type ParameterColumnRole = typeof PARAMETER_COLUMN_ROLES[number];
export type ResponseColumnRole = typeof RESPONSE_COLUMN_ROLES[number];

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
  requestExampleSelector?: string;
  responseExampleSelector?: string;
  attributes?: { method?: string; path?: string };
}

export interface ProfileDefinition {
  description?: string;
  extends?: string;
  detect?: { generator?: string[]; selectors?: string[] };
  html: HtmlExtractionSettings;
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
  constructor(readonly issues: ConfigurationIssue[], readonly origin = 'configuration') {
    super(`Invalid ${origin}:\n${issues.map((issue) => `- ${issue.path || '/'}: ${issue.message}${issue.suggestion ? ` (${issue.suggestion})` : ''}`).join('\n')}`);
    this.name = 'ConfigurationError';
  }
}
