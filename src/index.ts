/**
 * The supported public extension API. Anything not exported here is internal and may change in
 * any release; see docs/extension-api.md.
 */

export {
  EXTENSION_API_VERSION,
  checkApiCompatibility,
  isSemanticVersion,
  type ApiCompatibility,
} from './extension/version.js';
export {
  ExtensionDefinitionError,
  defineAcceptanceClassifier,
  defineAuthenticationProvider,
  defineDocumentationAdapter,
  defineEvidenceProvider,
  definePlugin,
  defineProbeProvider,
  defineRequestBuilder,
} from './extension/define.js';
export {
  PLUGIN_CAPABILITIES,
  type AcceptanceClassifierDefinition,
  type AcceptanceOutcome,
  type AuthenticationContext,
  type AuthenticationProviderDefinition,
  type Classification,
  type ClassificationInput,
  type ClassifierResponse,
  type Credential,
  type DocumentationAdapterDefinition,
  type EvidenceProviderDefinition,
  type OperationReference,
  type PluginCapability,
  type PluginContributions,
  type PluginRequirements,
  type PluginSetupContext,
  type ProbeChange,
  type ProbeDefinition,
  type ProbeGenerationInput,
  type ProbeProviderDefinition,
  type ProbeSafety,
  type RequestBuildInput,
  type RequestBuilderDefinition,
  type RequestDraft,
  type ValidatorPlugin,
} from './extension/model.js';
export {
  createEvidenceItem,
  createSourceDescriptor,
  declaredContractEvidence,
  subjects,
  type DeclaredContract,
  type EvidenceItemInput,
  type SourceDescriptorInput,
} from './extension/evidence.js';
export {
  plainDataIssues,
  validateProviderResult,
  type ProviderResultExpectations,
} from './extension/validate.js';
export { extractionDiagnosticSchema } from './extension/schemas.js';
export {
  assertConformance,
  checkAcceptanceClassifierConformance,
  checkDocumentationAdapterConformance,
  checkEvidenceProviderConformance,
  checkProbeProviderConformance,
  checkRequestBuilderConformance,
  type ClassifierSample,
  type ConformanceCheck,
  type ConformanceReport,
  type DocumentationAdapterFixture,
  type EvidenceProviderConformanceOptions,
  type ProbeProviderCase,
  type RequestBuilderCase,
} from './run/conformance.js';

export {
  canonicalJson,
  operationId,
  sha256,
  stableId,
} from './evidence/identity.js';
export {
  validateEvidenceItem,
  validateSourceDescriptor,
  type ValidationIssue,
} from './evidence/validate.js';
export {
  validateEndpointContract,
  type ContractValidationIssue,
} from './contracts/validate.js';
export {
  claimGroupSchema,
  endpointContractSchema,
  evidenceItemSchema,
  planningContractSchema,
  resolvedContractSchema,
  sourceDescriptorSchema,
} from './output/artifact-schemas.js';

export {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type EvidenceModality,
  type EvidenceSourceReference,
  type EvidenceState,
  type EvidenceSubject,
  type ExtractionCompleteness,
  type ExtractionDiagnostic,
  type ExtractionDiagnosticSeverity,
  type ExtractionResult,
  type OperationCandidate,
  type SourceDescriptor,
  type SourceLineage,
  type SourceScope,
} from './evidence/model.js';
export type {
  ClaimGroup,
  ClaimGroupStatus,
  ClaimValue,
} from './evidence/claim-groups.js';
export {
  ENDPOINT_CONTRACT_SCHEMA_VERSION,
  type EndpointContractProjection,
} from './contracts/model.js';
export type {
  AdapterContext,
  Confidence,
  EvidenceProviderContext,
  EvidenceProviderResult,
  SourceDocument,
  SourceInput,
} from './sources/contracts.js';
export type { ConfiguredSourceReference } from './sources/configured.js';
export type {
  DocumentationContract,
  Endpoint,
  Evidence,
  ParameterContract,
  ResponseField,
} from './contracts/documentation-contract.js';
export type { JsonValue } from './core/json.js';
export type { DocumentationPage } from './acquisition/model.js';
export type { MaterializedRequest, RequestInput } from './execution/model.js';
