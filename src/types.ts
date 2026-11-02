import type {
  ProfileDefinition,
  ResolvedSourceConfig,
  SourceConfig,
} from './configuration/model.js';
import type { ReconciliationConfiguration } from './reconciliation/configured.js';
import type { ReadinessConfiguration } from './output/release-readiness.js';
import type { PluginConfig } from './plugins/load.js';
import type { ExtensionRegistry } from './plugins/registry.js';
import type { AuthenticationConfig } from './configuration/authentication.js';

export type Scalar = string | number | boolean | null;
export type JsonValue = Scalar | JsonValue[] | { [key: string]: JsonValue };
export type OptionalScalar = Scalar | undefined;
export type OptionalJsonValue = JsonValue | undefined;
export type ConfigValue =
  OptionalScalar | ConfigValue[] | { [key: string]: ConfigValue };
export type UnknownRecord = Record<string, unknown>;
export type JsonRecord = { [key: string]: OptionalJsonValue };

export interface Evidence {
  class?: string;
  source?: string;
  text?: string;
  [key: string]: unknown;
}

export interface Endpoint {
  method: string;
  path: string;
  evidence?: Evidence;
}

export interface ParameterContract {
  name: string;
  type?: string;
  rawType?: string;
  itemsType?: string;
  location?: 'path' | 'query' | 'header' | 'body' | string;
  required?: boolean;
  description?: string;
  example?: JsonValue;
  default?: JsonValue;
  min?: JsonValue;
  max?: JsonValue;
  allowedValues?: JsonValue[];
  format?: string;
  nullable?: boolean;
  evidence?: Evidence;
  [key: string]: unknown;
}

/** One media type of a documented request or response body. */
export interface BodyContent {
  mediaType: string;
  schema?: JsonValue;
  example?: JsonValue;
}

/** A documented response status (`200`, `4XX`, `default`) and its media types. */
export interface DocumentedResponse {
  status: string;
  description?: string;
  content: BodyContent[];
  evidence?: Evidence;
}

/** One security scheme within a requirement set; all schemes of a set apply together. */
export interface SecurityRequirement {
  scheme: string;
  type?: string;
  in?: string;
  name?: string;
  httpScheme?: string;
  scopes: string[];
}

export interface OperationMetadata {
  operationId?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  deprecated?: boolean;
}

export interface ResponseField extends ParameterContract {
  path?: string | null;
  pathSegments?: PathSegment[];
  pathConfidence?: string;
  synthetic?: boolean;
  itemSchema?: string;
}

export interface PathSegment {
  kind?: 'field' | 'arrayItem';
  name?: string;
}

export interface SemanticAssertion {
  id?: string;
  source?: Evidence;
  when?: { parameter: string; equals?: JsonValue; notEquals?: JsonValue };
  assert?: { operation: string; path: string; value?: JsonValue };
  operation?: string;
  path?: string;
  value?: JsonValue;
  confidence?: string;
  [key: string]: unknown;
}

export interface ApplicationStatusPolicy {
  path?: string | null;
  name?: string;
  fieldNames?: string[];
  fieldPaths?: string[];
  successValues?: JsonValue[];
  acceptedValues?: JsonValue[];
  failureValues?: JsonValue[];
  pathConfidence?: string;
  evidence?: Evidence;
}

export interface DocumentationContract {
  service?: string;
  documentationUrl?: string;
  isEndpointPage?: boolean;
  endpoint?: Endpoint | null;
  parameters?: ParameterContract[];
  documentedResponseFields?: ResponseField[];
  semanticAssertions?: SemanticAssertion[];
  sampleRequests?: RequestInput[];
  sampleResponses?: DocumentedResponseSample[];
  sourceCompleteness?: {
    responses?: { status?: string; [key: string]: unknown };
    [key: string]: unknown;
  };
  successCriteria?: {
    applicationStatus?: ApplicationStatusPolicy;
    [key: string]: unknown;
  };
  documentedResponse?: {
    kind?: string;
    type?: string;
    format?: string;
    mediaTypes?: string[];
    evidence?: Evidence;
    [key: string]: unknown;
  };
  source?: { staticContentLikelyIncomplete?: boolean; [key: string]: unknown };
  humanDecisions?: Decision[];
  decisions?: Decision[];
  operationMetadata?: OperationMetadata;
  requestBody?: {
    required?: boolean;
    description?: string;
    content: BodyContent[];
    evidence?: Evidence;
  };
  documentedResponses?: DocumentedResponse[];
  /** Alternative requirement sets; an empty set means the operation may be called anonymously. */
  security?: SecurityRequirement[][];
  servers?: string[];
  [key: string]: unknown;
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
  /** Upper bound on probes each plugin probe provider may add per operation. */
  maxProbesPerProvider?: number;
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
    /** Acceptance classifier: `application-status` (default), `http-status`, `boolean-field`, or a plugin classifier. */
    classifier?: string;
    applicationStatus?: ApplicationStatusPolicy;
    /** Settings for the `boolean-field` classifier. */
    booleanField?: { path: string; acceptedValue?: boolean };
  };
  auth: AuthenticationConfig;
  manualOverrides?: Record<string, unknown>;
  sources?: SourceConfig[];
  profiles?: Record<string, ProfileDefinition>;
  reconciliation?: ReconciliationConfiguration;
  readiness?: ReadinessConfiguration;
  /** Optional candidate OpenAPI package projected from resolved contracts. */
  openapiOutput?: { enabled?: boolean; title?: string; version?: string };
  /** Explicitly configured local plugins. */
  plugins?: PluginConfig[];
  /** Credentials acquired during the run (for example by authentication providers), redacted from every output. */
  runtimeSecrets?: Set<string>;
  /** Authentication fields whose `${VAR}` reference named an unset environment variable; nothing is sent while any remain. */
  unresolvedCredentials?: string[];
  [key: string]: unknown;
}

export interface ResolvedValidatorConfig extends ValidatorConfig {
  /** Location of the first selected documentation/html source, kept for compatibility projections. */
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
  /** Unselected sources kept in the registry because selected sources' lineage references them. */
  referencedSources?: ResolvedSourceConfig[];
  /** Loaded plugins and their contributions; never serialized. */
  extensions?: ExtensionRegistry;
}

export interface MaterializeConfig {
  docsRoot?: string | null;
  apiBaseUrl?: string | null;
  auth: { headers: Record<string, string>; query: Record<string, string> };
  request?: Pick<RequestSettings, 'userAgent'>;
}

export interface CliArgs {
  configPath?: string;
  docsRoot?: string;
  apiBaseUrl?: string;
  outputDir?: string;
  postmanCollection?: string;
  envFile?: string;
  maxPages?: number;
  pages?: string[];
  allSite?: boolean;
  dryRun?: boolean;
  help?: boolean;
  sourceIds?: string[];
  command?: 'validate' | 'inspect';
  reportPath?: string;
  fixturesDir?: string;
  openapiOutput?: boolean;
}

export interface RequestInput {
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: JsonValue;
  evidence?: Evidence;
  [key: string]: unknown;
}

export interface MaterializedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: JsonValue;
}

export interface ExecutionResponse {
  status?: number;
  ok?: boolean;
  skipped?: boolean;
  reason?: string;
  json?: JsonValue;
  bodyText?: string;
  contentType?: string;
  networkError?: boolean;
  error?: string;
  headers?: Record<string, string>;
  bodyBytes?: number;
  [key: string]: unknown;
}

export interface ValidationResult {
  result?: string;
  reason?: string;
  execution?: UnknownRecord;
  acceptance?: {
    result?: string;
    classification?: string;
    reason?: string;
    evidence?: UnknownRecord;
  };
  expectation?: { result?: string; [key: string]: unknown };
  basicContract?: { result?: string; [key: string]: unknown };
}

export interface EvaluatedAssertion extends UnknownRecord {
  id?: string;
  operation?: string;
  result?: string;
  assertion?: SemanticAssertion['assert'];
  path?: string;
  expected?: JsonValue;
}

export interface SemanticValidation extends UnknownRecord {
  assertions?: EvaluatedAssertion[];
}

export interface Execution {
  id?: string;
  rule?: string;
  source?: Evidence;
  parameter?: string;
  expectation?: JsonRecord;
  expectedAcceptance?: string;
  probe?: JsonRecord;
  request?: Partial<MaterializedRequest>;
  attempts?: UnknownRecord[];
  response: ExecutionResponse;
  validation?: ValidationResult;
  semanticValidation?: SemanticValidation;
  structuralComparison?: StructuralComparison;
  responseObservations?: UnknownRecord;
  [key: string]: unknown;
}

export interface VerificationCase {
  id: string;
  rule: string;
  source?: Evidence;
  parameter?: string;
  probe?: JsonRecord;
  expectedAcceptance: string;
  expectation: JsonRecord;
  request: MaterializedRequest;
  /** A contract-level safety refusal that applies even when the materialized request itself is valid. */
  executionBlock?: {
    code: 'server-origin-mismatch';
    reason: string;
  };
}

export interface ProbePlan {
  baseline: MaterializedRequest | null;
  cases: VerificationCase[];
  blockedReason?: string;
  generatedTotal?: number;
  generatedSelected?: number;
  /** Generated cases left out by bounded selection, kept so plans can explain omissions. */
  omitted?: VerificationCase[];
  /** Specific omission reasons by case ID; cases without one were cut by the global cap. */
  omissionReasons?: Record<string, string>;
}

export interface ShapeField {
  path: string;
  types: string[];
  observedIn?: number;
  totalExecutions?: number;
  examples?: JsonValue[];
  [key: string]: unknown;
}

export interface ResponseShape {
  completeness?: string;
  successfulJsonExecutions?: number;
  fields: ShapeField[];
  [key: string]: unknown;
}

export interface DocumentedResponseSample {
  likelyResponse?: boolean;
  value: JsonValue;
  [key: string]: unknown;
}

export interface AcceptanceResult extends UnknownRecord {
  result: string;
  classification?: string;
  reason?: string;
  evidence?: UnknownRecord;
}

export interface Finding {
  id: string;
  severity?: string;
  category: string;
  summary?: string;
  evidenceClass?: string;
  evidence: string[];
  details?: UnknownRecord;
}

export interface CompactFinding extends Finding {
  parameter?: string;
  probeValue?: JsonValue;
  requestAccepted?: boolean;
  behaviorRelativeToBaseline?: string;
  interpretation?: string;
}

export interface EvidenceComparison {
  findings: Finding[];
  unknowns: Array<string | Decision>;
}

export interface DocumentationPage {
  url: string;
  status?: number;
  contentType?: string;
  html: string;
}

export interface CrawlProgress {
  type: string;
  url: string;
  visited: number;
  queued: number;
}

export interface CrawlResult {
  pages: DocumentationPage[];
  failures: UnknownRecord[];
  truncated: boolean;
  mode: string;
  stats: {
    visited?: number;
    fetched?: number;
    failed?: number;
    remaining?: number;
  };
}

export interface SemanticToken {
  kind: 'code' | 'text' | 'heading' | 'pre';
  text: string;
  listDepth?: number;
  level?: number;
  [key: string]: unknown;
}

export interface PostmanRequestEvidence {
  name?: string;
  folderPath?: string[];
  method?: string;
  rawUrl?: string;
  path?: string;
  operationIdentity?: string;
  parameters?: ParameterContract[];
  headers?: UnknownRecord[];
  body?: JsonValue;
  evidence?: Evidence;
  [key: string]: unknown;
}

export interface PostmanCollectionEvidence {
  name?: string;
  requests: PostmanRequestEvidence[];
  /** Literal credentials found at credential locations; loading already replaced them in `requests`. */
  credentialLiterals?: string[];
  source?: {
    locator: string;
    revision: { kind: 'sha256'; value: string };
  };
}

export interface Decision extends UnknownRecord {
  id: string;
  status?: string;
  question?: string;
  parameter?: string;
  resolution?: (UnknownRecord & { publicValues?: JsonValue[] }) | null;
  evidence?: UnknownRecord | unknown[];
}

export interface ResponseVariantModel extends UnknownRecord {
  httpStatus?: number;
  schemaRef?: string;
  evidence?: string[];
  documentedStatuses?: unknown[];
  observedStatuses?: unknown[];
  observedSchema?: { fields?: unknown[] };
}

export interface StructuralComparison extends UnknownRecord {
  completed?: boolean;
  baseline?: string;
  sameStructure?: boolean;
  addedPaths?: string[];
  removedPaths?: string[];
  typeChanges?: UnknownRecord[];
  arrayLengthChanges?: UnknownRecord[];
  changedValuePaths?: Array<{
    path: string;
    baseline: OptionalJsonValue[];
    probe: OptionalJsonValue[];
  }>;
}

export interface ResponseComparison extends StructuralComparison {
  reason?: string;
}

export interface OpenApiInputModel extends UnknownRecord {
  schemaVersion?: number;
  operation?: { service?: string; method?: string; path?: string };
  authentication?: {
    scheme?: string | { type?: string; in?: string; name?: string };
    required?: string[] | boolean;
    [key: string]: unknown;
  };
  parameters?: UnknownRecord[];
  responseSchema?: { fields?: ResponseField[]; body?: UnknownRecord };
  responseObservations?: {
    typeConflicts?: UnknownRecord[];
    undocumentedFields?: UnknownRecord[];
    unobservedDocumentedFields?: UnknownRecord[];
    conditionalFields?: UnknownRecord[];
  };
  responseVariants?: Record<string, ResponseVariantModel>;
  conditionalBehavior?: UnknownRecord[];
  findings?: UnknownRecord[];
  decisions?: Decision[];
  authorityOrder?: string[];
  postman?: { resolvedPath?: string; [key: string]: unknown };
}

export interface ReportModel extends UnknownRecord {
  schemaVersion?: number;
  service?: string;
  documentationUrl?: string;
  operation?: { method?: string; path?: string };
  sourceCompleteness?: DocumentationContract['sourceCompleteness'];
  executions?: Array<
    UnknownRecord & { structuralChanges?: { removedSubtrees?: string[] } }
  >;
  findings?: CompactFinding[];
  decisions?: Decision[];
}

export interface OutputModels {
  openapiInput: OpenApiInputModel;
  report: ReportModel;
}

export interface BuildOutputModelsInput {
  contract: DocumentationContract;
  postmanMatches: PostmanRequestEvidence[];
  postmanAvailable: boolean;
  executions: Execution[];
  observedShape: ResponseShape;
  findings: Finding[];
  unknowns: EvidenceComparison['unknowns'];
  probeSummary?: {
    generatedTotal?: number;
    generatedSelected?: number;
    blockedReason?: string;
    plannedCases?: Array<{
      id: string;
      rule: string;
      expectation?: UnknownRecord;
    }>;
  };
}

export interface WriteEndpointReportInput extends BuildOutputModelsInput {
  config: ValidatorConfig;
  documentedShape?: ResponseShape;
}

export interface ReportEntry {
  slug: string;
  dir: string;
  report: ReportModel;
  openapiInput: OpenApiInputModel;
  /** Output-relative path of the endpoint probe plan, when one was written. */
  probePlan?: string;
  /** Output-relative path of the endpoint response catalog, when one was written. */
  responseCatalog?: string;
}

export interface ReportIndex extends UnknownRecord {
  schemaVersion: number;
  endpoints: UnknownRecord[];
}
