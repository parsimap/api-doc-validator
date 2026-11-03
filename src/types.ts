/** Compatibility type barrel. New code should import from the owning domain module. */
export type {
  ConfigValue,
  JsonRecord,
  JsonValue,
  OptionalJsonValue,
  OptionalScalar,
  Scalar,
  UnknownRecord,
} from './core/json.js';
export type {
  ApplicationStatusPolicy,
  BodyContent,
  DocumentationContract,
  DocumentedResponse,
  DocumentedResponseSample,
  Endpoint,
  Evidence,
  OperationMetadata,
  ParameterContract,
  PathSegment,
  ResponseField,
  SecurityRequirement,
  SemanticAssertion,
} from './contracts/documentation-contract.js';
export type {
  MaterializeConfig,
  ProbeSettings,
  RequestSettings,
  ResolvedValidatorConfig,
  ValidatorConfig,
} from './configuration/model.js';
export type { CliArgs } from './cli/args.js';
export type {
  AcceptanceResult,
  EvaluatedAssertion,
  Execution,
  ExecutionResponse,
  MaterializedRequest,
  ProbePlan,
  RequestInput,
  SemanticValidation,
  ValidationResult,
  VerificationCase,
} from './execution/model.js';
export type {
  CompactFinding,
  Decision,
  EvidenceComparison,
  Finding,
  ResponseComparison,
  ResponseShape,
  ResponseVariantModel,
  ShapeField,
  StructuralComparison,
} from './evaluation/model.js';
export type {
  CrawlProgress,
  CrawlResult,
  DocumentationPage,
  SemanticToken,
} from './acquisition/model.js';
export type {
  PostmanCollectionEvidence,
  PostmanRequestEvidence,
} from './sources/postman-model.js';
export type {
  BuildOutputModelsInput,
  OpenApiInputModel,
  OutputModels,
  ReportEntry,
  ReportIndex,
  ReportModel,
  WriteEndpointReportInput,
} from './output/model.js';
