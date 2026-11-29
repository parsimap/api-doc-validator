import { operationId } from '../evidence/identity.js';
import {
  ENDPOINT_CONTRACT_SCHEMA_VERSION,
  type EndpointContractProjection,
} from './model.js';
import { RECORDED_LOCATIONS } from './parameter-locations.js';

export interface ContractValidationIssue {
  path: string;
  message: string;
}

const METHODS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
  'TRACE',
  'CONNECT',
]);
const LOCATIONS: ReadonlySet<string> = RECORDED_LOCATIONS;
const PATH_CONFIDENCE = new Set([
  'explicit',
  'structural-root',
  'structural-parent',
  'synthetic-array-item',
  'unresolved',
]);
const COMPLETENESS = new Set(['complete', 'partial', 'unavailable']);

export function validateEndpointContract(
  contract: EndpointContractProjection,
  knownEvidenceIds?: ReadonlySet<string>,
): ContractValidationIssue[] {
  const issues: ContractValidationIssue[] = [];
  if (contract.schemaVersion !== ENDPOINT_CONTRACT_SCHEMA_VERSION)
    issues.push({
      path: 'schemaVersion',
      message: `Expected ${ENDPOINT_CONTRACT_SCHEMA_VERSION}`,
    });
  if (!['planning', 'resolved'].includes(contract.stage))
    issues.push({
      path: 'stage',
      message: 'Stage must be planning or resolved',
    });
  if (!METHODS.has(contract.operation.method))
    issues.push({
      path: 'operation.method',
      message: `Unsupported HTTP method: ${contract.operation.method}`,
    });
  if (!contract.operation.path.startsWith('/'))
    issues.push({
      path: 'operation.path',
      message: 'Operation path must start with /',
    });
  if (
    contract.operation.id !==
    operationId(contract.operation.method, contract.operation.path)
  )
    issues.push({
      path: 'operation.id',
      message: 'Operation ID must match the normalized method and path',
    });

  const reference = (path: string, ids: readonly string[]) => {
    if (!ids.length)
      issues.push({
        path,
        message: 'At least one supporting evidence reference is required',
      });
    if (knownEvidenceIds)
      for (const id of ids)
        if (!knownEvidenceIds.has(id))
          issues.push({ path, message: `Unknown evidence reference: ${id}` });
  };
  reference('operation.evidenceIds', contract.operation.evidenceIds);
  reference('sourceEvidenceIds', contract.sourceEvidenceIds);
  for (const [index, parameter] of contract.parameters.entries()) {
    if (typeof parameter?.name !== 'string' || !parameter.name.trim())
      issues.push({
        path: `parameters.${index}.name`,
        message: 'Parameter name is required',
      });
    if (!LOCATIONS.has(parameter.location))
      issues.push({
        path: `parameters.${index}.location`,
        message: `Unsupported parameter location: ${parameter.location}`,
      });
    reference(`parameters.${index}.evidenceIds`, parameter.evidenceIds);
  }
  for (const [index, field] of contract.response.fields.entries()) {
    if (!PATH_CONFIDENCE.has(field.pathConfidence))
      issues.push({
        path: `response.fields.${index}.pathConfidence`,
        message: `Unsupported path confidence: ${field.pathConfidence}`,
      });
    if (field.path === null && field.pathConfidence !== 'unresolved')
      issues.push({
        path: `response.fields.${index}.path`,
        message: 'A null response path must be explicitly unresolved',
      });
    reference(`response.fields.${index}.evidenceIds`, field.evidenceIds);
  }
  for (const [key, value] of Object.entries(contract.completeness)) {
    if (!COMPLETENESS.has(value.status))
      issues.push({
        path: `completeness.${key}.status`,
        message: `Unsupported completeness status: ${value.status}`,
      });
    reference(`completeness.${key}.evidenceIds`, value.evidenceIds);
  }
  for (const [index, resolution] of contract.reconciliationBasis.entries()) {
    if (typeof resolution?.ruleId !== 'string' || !resolution.ruleId.trim())
      issues.push({
        path: `reconciliationBasis.${index}.ruleId`,
        message: 'Reconciliation rule ID is required',
      });
    reference(
      `reconciliationBasis.${index}.evidenceIds`,
      resolution.evidenceIds,
    );
  }
  if (contract.stage === 'resolved' && !contract.resolutionStatus)
    issues.push({
      path: 'resolutionStatus',
      message: 'Resolved contracts require a resolution status',
    });
  if (contract.stage === 'planning' && contract.resolutionStatus)
    issues.push({
      path: 'resolutionStatus',
      message: 'Planning contracts cannot declare resolved status',
    });
  return issues;
}

export function assertValidEndpointContract(
  contract: EndpointContractProjection,
  knownEvidenceIds?: ReadonlySet<string>,
): void {
  const issues = validateEndpointContract(contract, knownEvidenceIds);
  if (issues.length)
    throw new Error(
      `Invalid endpoint contract:\n${issues.map((issue) => `- ${issue.path}: ${issue.message}`).join('\n')}`,
    );
}
