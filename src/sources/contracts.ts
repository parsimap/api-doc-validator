import type {
  DocumentationPage,
  Endpoint,
  PostmanCollectionEvidence,
} from '../types.js';
import type {
  ExtractionDiagnostic,
  ExtractionResult,
} from '../evidence/model.js';
import type { HtmlExtractionSettings } from '../configuration/model.js';
import type { ConfiguredSourceReference } from './configured.js';
import type { ManualContractDocument } from '../contracts/manual-contract.js';
import type { OpenApiDocumentInput } from './providers/openapi-document.js';

export interface Confidence {
  score: number;
  reason: string;
}

export interface AdapterContext {
  capturedAt: string;
  provider: { name: string; version: string };
  htmlSettings?: HtmlExtractionSettings;
  configuredSource?: ConfiguredSourceReference;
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

export interface SourceInput {
  kind: string;
  documentationPage?: DocumentationPage;
  postmanCollection?: PostmanCollectionEvidence;
  operationTargets?: Endpoint[];
  selectedProvider?: string;
  selectedAdapter?: string;
  htmlSettings?: HtmlExtractionSettings;
  configuredSource?: ConfiguredSourceReference;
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

export interface EvidenceProvider {
  name: string;
  version: string;
  canHandle(input: SourceInput): boolean | Confidence;
  extract(
    input: SourceInput,
    context: EvidenceProviderContext,
  ): Promise<ExtractionResult>;
}

export interface SelectedHandler<T> {
  handler?: T;
  diagnostic: ExtractionDiagnostic;
}
