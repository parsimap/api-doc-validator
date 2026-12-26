import type { RedactionPolicy } from '../redact.js';
import path from 'node:path';
import { schemaValidator } from '../core/schema-validator.js';
import {
  MANUAL_CONTRACT_SCHEMA_PATH,
  manualContractSchema,
} from '../contracts/manual-contract.js';
import { writeJson } from './write.js';
import {
  CLAIM_GROUP_SCHEMA_PATH,
  CLAIM_GROUPS_SCHEMA_PATH,
  EVIDENCE_ITEM_SCHEMA_PATH,
  EVIDENCE_LEDGER_SCHEMA_PATH,
  SOURCE_CONFLICT_SCHEMA_PATH,
  SOURCE_CONFLICTS_SCHEMA_PATH,
  SOURCE_DESCRIPTOR_SCHEMA_PATH,
  SOURCE_REGISTRY_SCHEMA_PATH,
  claimGroupSchema,
  claimGroupsSchema,
  evidenceItemSchema,
  evidenceLedgerSchema,
  sourceConflictSchema,
  sourceConflictsSchema,
  sourceDescriptorSchema,
  sourceRegistrySchema,
} from './schemas/evidence.js';
import {
  ENDPOINT_CONTRACT_SCHEMA_PATH,
  PLANNING_CONTRACT_SCHEMA_PATH,
  RESOLVED_CONTRACT_SCHEMA_PATH,
  endpointContractSchema,
  planningContractSchema,
  resolvedContractSchema,
} from './schemas/contracts.js';
import {
  DECISIONS_CATALOG_SCHEMA_PATH,
  DISCOVERY_SCHEMA_PATH,
  ENDPOINT_REPORT_SCHEMA_PATH,
  EVIDENCE_INDEX_SCHEMA_PATH,
  EXECUTION_EVIDENCE_SCHEMA_PATH,
  EXTRACTION_COVERAGE_SCHEMA_PATH,
  FINDINGS_CATALOG_SCHEMA_PATH,
  INSPECTION_REPORT_SCHEMA_PATH,
  INVENTORY_SCHEMA_PATH,
  MANIFEST_SCHEMA_PATH,
  PROBE_PLAN_SCHEMA_PATH,
  RELEASE_READINESS_SCHEMA_PATH,
  RESPONSE_CATALOG_SCHEMA_PATH,
  SOURCE_MAP_SCHEMA_PATH,
  decisionsCatalogSchema,
  discoverySchema,
  endpointReportSchema,
  evidenceIndexSchema,
  executionEvidenceSchema,
  extractionCoverageSchema,
  findingsCatalogSchema,
  inspectionReportSchema,
  inventorySchema,
  manifestSchema,
  probePlanSchema,
  releaseReadinessSchema,
  responseCatalogSchema,
  sourceMapSchema,
} from './schemas/run.js';
import {
  OPENAPI_PROVENANCE_SCHEMA_PATH,
  OPENAPI_UNRESOLVED_SCHEMA_PATH,
  openApiProvenanceSchema,
  openApiUnresolvedSchema,
} from './schemas/openapi.js';
import { PLUGINS_SCHEMA_PATH, pluginsSchema } from './schemas/plugins.js';

export { MANUAL_CONTRACT_SCHEMA_PATH } from '../contracts/manual-contract.js';
export * from './schemas/evidence.js';
export * from './schemas/contracts.js';
export * from './schemas/run.js';
export * from './schemas/openapi.js';
export * from './schemas/plugins.js';

export type JsonSchema = Readonly<Record<string, unknown>>;

export const foundationalArtifactSchemas = {
  sourceDescriptor: {
    path: SOURCE_DESCRIPTOR_SCHEMA_PATH,
    schema: sourceDescriptorSchema,
  },
  evidenceItem: { path: EVIDENCE_ITEM_SCHEMA_PATH, schema: evidenceItemSchema },
  sourceRegistry: {
    path: SOURCE_REGISTRY_SCHEMA_PATH,
    schema: sourceRegistrySchema,
  },
  evidenceLedger: {
    path: EVIDENCE_LEDGER_SCHEMA_PATH,
    schema: evidenceLedgerSchema,
  },
  claimGroup: { path: CLAIM_GROUP_SCHEMA_PATH, schema: claimGroupSchema },
  claimGroups: { path: CLAIM_GROUPS_SCHEMA_PATH, schema: claimGroupsSchema },
  sourceConflict: {
    path: SOURCE_CONFLICT_SCHEMA_PATH,
    schema: sourceConflictSchema,
  },
  sourceConflicts: {
    path: SOURCE_CONFLICTS_SCHEMA_PATH,
    schema: sourceConflictsSchema,
  },
  endpointContract: {
    path: ENDPOINT_CONTRACT_SCHEMA_PATH,
    schema: endpointContractSchema,
  },
  planningContract: {
    path: PLANNING_CONTRACT_SCHEMA_PATH,
    schema: planningContractSchema,
  },
  resolvedContract: {
    path: RESOLVED_CONTRACT_SCHEMA_PATH,
    schema: resolvedContractSchema,
  },
  manifest: { path: MANIFEST_SCHEMA_PATH, schema: manifestSchema },
  inventory: { path: INVENTORY_SCHEMA_PATH, schema: inventorySchema },
  findings: {
    path: FINDINGS_CATALOG_SCHEMA_PATH,
    schema: findingsCatalogSchema,
  },
  decisions: {
    path: DECISIONS_CATALOG_SCHEMA_PATH,
    schema: decisionsCatalogSchema,
  },
  releaseReadiness: {
    path: RELEASE_READINESS_SCHEMA_PATH,
    schema: releaseReadinessSchema,
  },
  evidenceIndex: {
    path: EVIDENCE_INDEX_SCHEMA_PATH,
    schema: evidenceIndexSchema,
  },
  endpointReport: {
    path: ENDPOINT_REPORT_SCHEMA_PATH,
    schema: endpointReportSchema,
  },
  executionEvidence: {
    path: EXECUTION_EVIDENCE_SCHEMA_PATH,
    schema: executionEvidenceSchema,
  },
  manualContract: {
    path: MANUAL_CONTRACT_SCHEMA_PATH,
    schema: manualContractSchema,
  },
  probePlan: { path: PROBE_PLAN_SCHEMA_PATH, schema: probePlanSchema },
  extractionCoverage: {
    path: EXTRACTION_COVERAGE_SCHEMA_PATH,
    schema: extractionCoverageSchema,
  },
  sourceMap: { path: SOURCE_MAP_SCHEMA_PATH, schema: sourceMapSchema },
  inspectionReport: {
    path: INSPECTION_REPORT_SCHEMA_PATH,
    schema: inspectionReportSchema,
  },
  responseCatalog: {
    path: RESPONSE_CATALOG_SCHEMA_PATH,
    schema: responseCatalogSchema,
  },
  openapiProvenance: {
    path: OPENAPI_PROVENANCE_SCHEMA_PATH,
    schema: openApiProvenanceSchema,
  },
  openapiUnresolved: {
    path: OPENAPI_UNRESOLVED_SCHEMA_PATH,
    schema: openApiUnresolvedSchema,
  },
  plugins: { path: PLUGINS_SCHEMA_PATH, schema: pluginsSchema },
  discovery: { path: DISCOVERY_SCHEMA_PATH, schema: discoverySchema },
} as const;

for (const { schema } of Object.values(foundationalArtifactSchemas)) {
  const id = String(schema.$id);
  if (!schemaValidator.getSchema(id)) schemaValidator.addSchema(schema);
}

export async function writeFoundationalArtifactSchemas(
  outputDir: string,
  secrets: RedactionPolicy,
): Promise<void> {
  await Promise.all(
    Object.values(foundationalArtifactSchemas).map((entry) =>
      writeJson(
        path.join(outputDir, ...entry.path.split('/')),
        entry.schema,
        secrets,
      ),
    ),
  );
}
