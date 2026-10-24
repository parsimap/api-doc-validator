import type { DocumentationContract } from '../types.js';
import { slugify } from '../util.js';

export function endpointArtifactSlug(contract: DocumentationContract): string {
  const method = contract.endpoint?.method?.toLowerCase() ?? 'unknown';
  const endpointPath = contract.endpoint?.path?.replace(/[{}:]/g, '') ?? contract.service;
  return slugify(`${method}-${endpointPath}`);
}
