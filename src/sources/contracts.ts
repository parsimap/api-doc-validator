import type {
  DocumentationPage,
  Endpoint,
  PostmanCollectionEvidence,
} from '../types.js';
import type {
  ExtractionDiagnostic,
  ExtractionResult,
} from '../evidence/model.js';
import type {
  HtmlExtractionSettings,
  ResolvedSourceConfig,
} from '../configuration/model.js';
import type { CredentialLocations } from '../evidence/credentials.js';
import type { ConfiguredSourceReference } from './configured.js';
import type { ManualContractDocument } from '../contracts/manual-contract.js';
import type { OpenApiVersion } from '../openapi/document.js';

export interface Confidence {
  score: number;
  reason: string;
}

export interface AdapterContext {
  capturedAt: string;
  provider: { name: string; version: string };
  htmlSettings?: HtmlExtractionSettings;
  configuredSource?: ConfiguredSourceReference;
  /** Configured runtime base URL, used only as an explicit path-prefix hint during extraction. */
  apiBaseUrl?: string | null;
}

export interface DocumentationAdapter {
  name: string;
  version: string;
  canHandle(input: DocumentationPage): boolean | Confidence;
  extract(
    input: DocumentationPage,
    context: AdapterContext,
  ): Promise<ExtractionResult>;
}

export type HandlerTier = 'registered' | 'built-in-format' | 'fallback';

/** A source file or response read by core acquisition for a plugin-provided source kind. */
export interface SourceDocument {
  locator: string;
  /** SHA-256 of the document text. */
  revision: string;
  mediaType?: string;
  text: string;
}

/** Minimal reference index needed by the public provider contract. */
export interface OpenApiReferenceIndex {
  get(path: string): unknown;
  exists(path: string): boolean;
  paths(): string[];
}

/** Resolved OpenAPI documents without exposing the resolver implementation's third-party types. */
export interface OpenApiDocumentSet {
  rootLocation: string;
  refs: OpenApiReferenceIndex;
  documents: string[];
  servedFrom: ReadonlyMap<string, string>;
  diagnostics: ExtractionDiagnostic[];
}

/** A parsed OpenAPI specification with its external references already loaded. */
export interface OpenApiDocumentInput {
  locator: string;
  revision: string;
  version: OpenApiVersion;
  documents: OpenApiDocumentSet;
  pathPrefix?: string;
  discoveredFrom?: string;
  /** Set when `documents` holds a conversion of the configured document rather than the document itself. */
  conversion?: OpenApiDocumentConversion;
}

/** How a configured Swagger 2.0 document was converted before mapping, so evidence can point into the original. */
export interface OpenApiDocumentConversion {
  from: 'swagger-2.0';
  /** The configured document as parsed, before conversion. */
  original: unknown;
  /** Converted-document pointer prefixes and the original pointers they stand for. */
  pointers: Array<{ converted: string; original: string; collapse?: boolean }>;
  /** Constructs the conversion could not represent, with pointers into the original document. */
  diagnostics: ExtractionDiagnostic[];
  /** Assumptions the conversion made. */
  notes: string[];
}

export interface SourceInput {
  kind: string;
  documentationPage?: DocumentationPage;
  postmanCollection?: PostmanCollectionEvidence;
  operationTargets?: Endpoint[];
  selectedProvider?: string;
  selectedAdapter?: string;
  htmlSettings?: HtmlExtractionSettings;
  configuredSource?: ConfiguredSourceReference;
  /** Configured runtime base URL, when extraction needs a known API origin or path prefix. */
  apiBaseUrl?: string | null;
  manualContract?: {
    locator: string;
    revision: string;
    document: ManualContractDocument;
  };
  openapiDocument?: OpenApiDocumentInput;
  document?: SourceDocument;
}

export interface EvidenceProviderContext {
  capturedAt: string;
}

export interface EvidenceProviderResult extends ExtractionResult {
  /** Literal credentials acquired by an operation-target provider, for redaction only. */
  runtimeSecrets?: string[];
}

export interface EvidenceProvider {
  name: string;
  version: string;
  /** Wait for merged operation targets and contribute evidence to those operations. */
  requiresOperationTargets?: true;
  canHandle(input: SourceInput): boolean | Confidence;
  extract(
    input: SourceInput,
    context: EvidenceProviderContext,
  ): Promise<EvidenceProviderResult>;
}

/** Built-in sources that need format-specific acquisition before matching operations. */
export interface ConfiguredOperationProvider extends EvidenceProvider {
  requiresOperationTargets: true;
  prepareOperationSource(
    source: ResolvedSourceConfig,
    credentialLocations: CredentialLocations,
  ): Promise<SourceInput>;
}

export interface SelectedHandler<T> {
  handler?: T;
  diagnostic: ExtractionDiagnostic;
}
