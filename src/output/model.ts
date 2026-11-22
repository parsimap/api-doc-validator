import type { ParameterProvenanceMap } from './parameter-provenance.js';
import type { UnknownRecord } from '../core/json.js';
import type {
  DocumentationContract,
  PlanningBlock,
  ResponseField,
} from '../contracts/documentation-contract.js';
import type { Execution } from '../execution/model.js';
import type {
  CompactFinding,
  Decision,
  EvidenceComparison,
  Finding,
  ResponseShape,
  ResponseVariantModel,
} from '../evaluation/model.js';
import type { PostmanRequestEvidence } from '../sources/postman-model.js';
import type { ValidatorConfig } from '../configuration/model.js';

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
  /** Sources behind each parameter row of `review.md`. */
  parameterProvenance?: ParameterProvenanceMap;
}

export interface ReportEntry {
  slug: string;
  dir: string;
  report: ReportModel;
  openapiInput: OpenApiInputModel;
  probePlan?: string;
  responseCatalog?: string;
  /** Why the operation is listed without planned requests. */
  planningBlock?: PlanningBlock;
}

export interface ReportIndex extends UnknownRecord {
  schemaVersion: number;
  endpoints: UnknownRecord[];
}
