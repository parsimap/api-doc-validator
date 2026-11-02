import type {
  BodyContent,
  JsonValue,
  OperationMetadata,
  PathSegment,
  SecurityRequirement,
} from '../types.js';
import type { ReconciliationResolution } from '../reconciliation/planning.js';

export const ENDPOINT_CONTRACT_SCHEMA_VERSION = '1.1.0' as const;

export type ContractStage = 'planning' | 'resolved';
export type ParameterLocation =
  'path' | 'query' | 'header' | 'cookie' | 'body' | 'unknown';
export type PathConfidence =
  | 'explicit'
  | 'structural-root'
  | 'structural-parent'
  | 'synthetic-array-item'
  | 'unresolved';
export type CompletenessStatus = 'complete' | 'partial' | 'unavailable';

export interface EvidenceBacked {
  evidenceIds: string[];
}

export interface ContractOperation extends EvidenceBacked {
  id: string;
  method: string;
  path: string;
}

export interface ContractParameter extends EvidenceBacked {
  name: string;
  location: ParameterLocation;
  type?: string;
  itemsType?: string;
  required?: boolean;
  description?: string;
  example?: JsonValue;
  default?: JsonValue;
  minimum?: JsonValue;
  maximum?: JsonValue;
  enum?: JsonValue[];
  format?: string;
  nullable?: boolean;
}

export interface ContractRequestExample extends EvidenceBacked {
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: JsonValue;
}

export interface ContractResponseField extends EvidenceBacked {
  name: string;
  path: string | null;
  pathSegments?: PathSegment[];
  pathConfidence: PathConfidence;
  type?: string;
  itemsType?: string;
  nullable?: boolean;
  required?: boolean;
  description?: string;
  example?: JsonValue;
  enum?: JsonValue[];
  synthetic?: boolean;
}

export interface ContractCompleteness extends EvidenceBacked {
  status: CompletenessStatus;
}

export interface EndpointContractProjection {
  schemaVersion: typeof ENDPOINT_CONTRACT_SCHEMA_VERSION;
  stage: ContractStage;
  operation: ContractOperation;
  service?: string;
  documentationUrl?: string;
  authentication?: EvidenceBacked & { statements: string[] };
  parameters: ContractParameter[];
  requestExamples: ContractRequestExample[];
  response: {
    examples: Array<EvidenceBacked & { value: JsonValue }>;
    fields: ContractResponseField[];
    binary?: EvidenceBacked & {
      kind: string;
      type?: string;
      format?: string;
      mediaTypes?: string[];
    };
    /** Documented response statuses and media types; runtime observations live in the response catalog. */
    variants?: Array<
      EvidenceBacked & {
        status: string;
        description?: string;
        content: BodyContent[];
      }
    >;
  };
  metadata?: EvidenceBacked & OperationMetadata;
  requestBody?: EvidenceBacked & {
    required?: boolean;
    description?: string;
    content: BodyContent[];
  };
  security?: EvidenceBacked & { alternatives: SecurityRequirement[][] };
  servers?: EvidenceBacked & { urls: string[] };
  applicationStatus?: EvidenceBacked & {
    path: string | null;
    name?: string;
    pathConfidence: PathConfidence;
    successValues?: JsonValue[];
    failureValues?: JsonValue[];
  };
  semanticAssertions: Array<
    EvidenceBacked & {
      id?: string;
      when?: { parameter: string; equals?: JsonValue; notEquals?: JsonValue };
      assert?: { operation: string; path: string; value?: JsonValue };
      confidence?: string;
    }
  >;
  completeness: {
    parameters: ContractCompleteness;
    responses: ContractCompleteness;
    semantics: ContractCompleteness;
  };
  behavioralStatements: Array<EvidenceBacked & { text: string }>;
  referencedUrls: Array<EvidenceBacked & { url: string }>;
  sourceEvidenceIds: string[];
  reconciliationBasis: ReconciliationResolution[];
  unresolvedClaimGroupIds: string[];
  resolutionStatus?: 'resolved' | 'review-required';
}
