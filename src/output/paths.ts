import type { DocumentationContract } from '../types.js';
import type { EndpointContractProjection } from '../contracts/model.js';
import { slugify } from '../util.js';

function isEndpointProjection(
  contract: DocumentationContract | EndpointContractProjection,
): contract is EndpointContractProjection {
  const operation = (contract as EndpointContractProjection).operation;
  return Boolean(
    operation &&
    typeof operation.method === 'string' &&
    typeof operation.path === 'string',
  );
}

export function endpointArtifactSlug(
  contract: DocumentationContract | EndpointContractProjection,
): string {
  const endpoint = isEndpointProjection(contract)
    ? contract.operation
    : contract.endpoint;
  const method = endpoint?.method?.toLowerCase() ?? 'unknown';
  const endpointPath =
    endpoint?.path?.replace(/[{}:]/g, '') ?? contract.service;
  return slugify(`${method}-${endpointPath}`);
}
