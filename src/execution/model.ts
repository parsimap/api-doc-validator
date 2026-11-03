import type { JsonRecord, JsonValue, UnknownRecord } from '../core/json.js';
import type {
  Evidence,
  SemanticAssertion,
} from '../contracts/documentation-contract.js';
import type { StructuralComparison } from '../evaluation/model.js';
import type { OperationSecurityResolution } from '../security-requirements.js';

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
  responseHeaders?: Record<string, string>;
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
  omitted?: VerificationCase[];
  omissionReasons?: Record<string, string>;
  security?: Pick<
    OperationSecurityResolution,
    'status' | 'schemes' | 'mappings'
  >;
  notRun?: { reason: 'security-unsatisfied'; schemes: string[] };
}

export interface AcceptanceResult extends UnknownRecord {
  result: string;
  classification?: string;
  reason?: string;
  evidence?: UnknownRecord;
}
