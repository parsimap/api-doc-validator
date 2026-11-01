import type {
  Confidence,
  DocumentationAdapter,
  EvidenceProvider,
} from '../sources/contracts.js';
import type {
  DocumentationContract,
  JsonValue,
  MaterializedRequest,
  RequestInput,
} from '../types.js';

export const PLUGIN_CAPABILITIES = [
  'documentation-adapter',
  'evidence-provider',
  'request-builder',
  'authentication-provider',
  'acceptance-classifier',
  'probe-provider',
] as const;

export type PluginCapability = (typeof PLUGIN_CAPABILITIES)[number];

/** What a plugin needs beyond local computation. Both are granted only by explicit configuration. */
export interface PluginRequirements {
  /** The plugin performs its own network I/O (for example, token acquisition). */
  network?: boolean;
  /** Secret names the plugin needs; values come only from its configuration entry. */
  secrets?: string[];
}

export interface PluginSetupContext {
  /** The extension API version this validator provides. */
  apiVersion: string;
  /** Options validated against the plugin's `configSchema`. */
  options: Readonly<Record<string, JsonValue>>;
  /** Only the secrets the plugin declared in `requires.secrets`. */
  secrets: Readonly<Record<string, string>>;
}

export interface PluginContributions {
  documentationAdapters?: DocumentationAdapterDefinition[];
  evidenceProviders?: EvidenceProviderDefinition[];
  requestBuilders?: RequestBuilderDefinition[];
  authenticationProviders?: AuthenticationProviderDefinition[];
  acceptanceClassifiers?: AcceptanceClassifierDefinition[];
  probeProviders?: ProbeProviderDefinition[];
}

export interface ValidatorPlugin {
  name: string;
  version: string;
  /** Extension API version the plugin was built against, such as `1.0`. */
  apiVersion: string;
  description?: string;
  provides: PluginCapability[];
  requires?: PluginRequirements;
  /** JSON Schema (draft 2020-12) for the plugin's configuration options. */
  configSchema?: Record<string, unknown>;
  setup(
    context: PluginSetupContext,
  ): PluginContributions | Promise<PluginContributions>;
}

export type DocumentationAdapterDefinition = DocumentationAdapter;

/** An evidence provider that claims one or more namespaced source kinds, such as `vendor/catalog`. */
export interface EvidenceProviderDefinition extends EvidenceProvider {
  sourceKinds: string[];
}

export interface OperationReference {
  id: string;
  method: string;
  path: string;
}

export interface RequestBuildInput {
  operation: OperationReference;
  /** A read-only copy of the reconciled planning contract. */
  contract: Readonly<DocumentationContract>;
  /** The documented example being materialized; absent when the baseline is synthesized from parameters. */
  example?: Readonly<RequestInput>;
  /** Parameter values selected from documented examples, defaults, and allowed values. */
  parameters: ReadonlyArray<{
    name: string;
    location: string;
    value: JsonValue;
  }>;
  context: Readonly<{
    apiBaseUrl: string | null;
    docsRoot: string | null;
    userAgent: string;
  }>;
}

export interface RequestDraft {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: JsonValue;
}

export interface RequestBuilderDefinition {
  name: string;
  version: string;
  canBuild(contract: Readonly<DocumentationContract>): boolean | Confidence;
  /** Synchronous: signing that needs I/O belongs in an authentication provider. */
  build(input: RequestBuildInput): RequestDraft;
}

export interface AuthenticationContext {
  request: Readonly<{ method: string; url: string }>;
  now: Date;
  /** `initial` for the first acquisition, `expired` when a cached credential reached its expiry. */
  reason: 'initial' | 'expired' | 'per-request';
}

export interface Credential {
  headers?: Record<string, string>;
  query?: Record<string, string>;
  /** ISO time after which the credential is acquired again; omitted credentials last for the run. */
  expiresAt?: string;
}

export interface AuthenticationProviderDefinition {
  name: string;
  version: string;
  /** Header and query names the provider sets; documented values for them are replaced, never sent. */
  credentialNames?: { headers?: string[]; query?: string[] };
  /** Acquire a credential for every request, for example to sign it. */
  perRequest?: boolean;
  authenticate(
    context: AuthenticationContext,
  ): Credential | Promise<Credential>;
}

export type AcceptanceOutcome = 'accepted' | 'rejected' | 'unknown';

export interface ClassifierResponse {
  status: number;
  contentType?: string;
  headers: Readonly<Record<string, string>>;
  json?: JsonValue;
  /** The response text, bounded to the classifier input limit. */
  bodyText?: string;
  bodyTruncated?: boolean;
}

export interface ClassificationInput {
  operation: OperationReference;
  contract: Readonly<DocumentationContract>;
  response: Readonly<ClassifierResponse>;
}

export interface Classification {
  result: AcceptanceOutcome;
  classification: string;
  reason: string;
  /** Compact supporting evidence; at most 2 KiB when serialized. */
  evidence?: Record<string, JsonValue>;
}

export interface AcceptanceClassifierDefinition {
  name: string;
  version: string;
  classify(input: ClassificationInput): Classification;
}

export type ProbeSafety = 'read-only' | 'state-changing';

export interface ProbeChange {
  /** Query parameters to set; `null` omits the parameter. */
  query?: Record<string, string | null>;
  /** Headers to set; `null` removes the header. */
  headers?: Record<string, string | null>;
  body?: JsonValue;
}

export interface ProbeDefinition {
  /** Stable within the provider; the core namespaces it with the plugin and provider names. */
  id: string;
  /** Why the probe is generated. */
  reason: string;
  /** Documented evidence that supports the probe: parameter names and request-example indexes. */
  basis: { parameters?: string[]; examples?: number[] };
  expectedAcceptance: 'accepted' | 'rejected';
  safety: ProbeSafety;
  change: ProbeChange;
}

export interface ProbeGenerationInput {
  operation: OperationReference;
  contract: Readonly<DocumentationContract>;
  baseline: Readonly<MaterializedRequest>;
}

export interface ProbeProviderDefinition {
  name: string;
  version: string;
  /** Upper bound on probes per operation; the core also applies its own per-provider and global caps. */
  maxProbes?: number;
  generate(input: ProbeGenerationInput): ProbeDefinition[];
}
