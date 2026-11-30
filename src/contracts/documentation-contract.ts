import type { JsonValue } from '../core/json.js';
import type { RequestInput } from '../execution/model.js';
import type { Decision } from '../evaluation/model.js';

export interface Evidence {
  class?: string;
  source?: string;
  text?: string;
  /** `shared`: the fact comes from a page section that several documented operations share. */
  scope?: 'shared';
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

export interface BodyContent {
  mediaType: string;
  schema?: JsonValue;
  example?: JsonValue;
}

export interface DocumentedResponse {
  status: string;
  description?: string;
  content: BodyContent[];
  evidence?: Evidence;
}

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

export interface PathSegment {
  kind?: 'field' | 'arrayItem';
  name?: string;
}

export interface ResponseField extends ParameterContract {
  path?: string | null;
  pathSegments?: PathSegment[];
  pathConfidence?: string;
  synthetic?: boolean;
  itemSchema?: string;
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

export interface DocumentedResponseSample {
  likelyResponse?: boolean;
  value: JsonValue;
  [key: string]: unknown;
}

/**
 * Why an operation is listed but not planned. Present only on an operation whose identity some source
 * supplied but whose contract no source did; probe planning sends no request for it.
 */
/** Why no request was planned for an operation that a source identifies. */
export type PlanningBlockCode =
  | 'OPERATION_CONTRACT_UNAVAILABLE'
  | 'CONCRETE_PATH'
  | 'PARAMETER_LOCATION_UNKNOWN'
  | 'NO_REQUEST_BODY_EVIDENCE'
  | 'PARAMETER_VALUE_UNKNOWN'
  | 'OUTSIDE_REFERENCE_SOURCES'
  | 'REFERENCE_SOURCES_UNEXAMINED';

export interface PlanningBlock {
  code: PlanningBlockCode;
  reason: string;
  /** Sources whose evidence identifies the operation. */
  identifiedBy: string[];
}

export interface DocumentationContract {
  service?: string;
  documentationUrl?: string;
  isEndpointPage?: boolean;
  planningBlock?: PlanningBlock;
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
  security?: SecurityRequirement[][];
  servers?: string[];
  [key: string]: unknown;
}
