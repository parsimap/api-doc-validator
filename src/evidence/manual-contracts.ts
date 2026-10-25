import type { DocumentationContract } from '../types.js';
import type { ExtractionDiagnostic, ExtractionResult, OperationCandidate } from './model.js';

export interface ManualContractAssociation {
  candidates: OperationCandidate[];
  /** Documentation pages that produced no operation themselves but were supplied one by a contract file. */
  rescuedLocators: Set<string>;
  diagnostics: ExtractionDiagnostic[];
}

function parameterKey(parameter: { name: string; location?: string }): string {
  return `${parameter.location ?? 'unknown'}:${parameter.name}`;
}

/**
 * Adds contract-file facts that the extracted contract lacks. Values the page already states are
 * kept as they are; competing values remain visible as claim-group conflicts in the ledger.
 */
function attach(base: DocumentationContract, manual: DocumentationContract): DocumentationContract {
  const parameterKeys = new Set((base.parameters ?? []).map(parameterKey));
  const fieldPaths = new Set((base.documentedResponseFields ?? []).map((field) => field.path ?? field.name));
  return {
    ...base,
    service: base.service ?? manual.service,
    authentication: [...new Set([...(Array.isArray(base.authentication) ? base.authentication.map(String) : []), ...(Array.isArray(manual.authentication) ? manual.authentication.map(String) : [])])],
    parameters: [...(base.parameters ?? []), ...(manual.parameters ?? []).filter((parameter) => !parameterKeys.has(parameterKey(parameter)))],
    documentedResponseFields: [...(base.documentedResponseFields ?? []), ...(manual.documentedResponseFields ?? []).filter((field) => !fieldPaths.has(field.path ?? field.name))],
    sampleRequests: base.sampleRequests?.length ? base.sampleRequests : manual.sampleRequests,
    sampleResponses: base.sampleResponses?.length ? base.sampleResponses : manual.sampleResponses,
  };
}

export function associateManualContracts(
  extracted: readonly OperationCandidate[],
  documentationResults: readonly ExtractionResult[],
  manualResults: readonly ExtractionResult[],
): ManualContractAssociation {
  const candidates = [...extracted];
  const rescuedLocators = new Set<string>();
  const diagnostics: ExtractionDiagnostic[] = [];
  const pages = new Map(documentationResults.map((result) => [result.source.locator, result]));

  for (const result of manualResults) {
    for (const manual of result.operationCandidates) {
      const existingIndex = candidates.findIndex((candidate) => candidate.id === manual.id);
      const documentationUrl = manual.contract.documentationUrl ?? '';
      const page = pages.get(documentationUrl);
      if (existingIndex >= 0) {
        const existing = candidates[existingIndex];
        candidates[existingIndex] = {
          ...existing,
          contract: attach(existing.contract, manual.contract),
          sourceEvidenceIds: [...new Set([...existing.sourceEvidenceIds, ...manual.sourceEvidenceIds])].sort(),
        };
        diagnostics.push({
          code: 'MANUAL_CONTRACT_ATTACHED',
          severity: 'info',
          message: 'An explicit contract operation was attached to the operation discovered from documentation.',
          sourceId: result.source.id,
          operationId: manual.id,
          details: { documentationUrl: existing.contract.documentationUrl ?? '' },
        });
        continue;
      }
      candidates.push(manual);
      if (page && page.operationCandidates.length === 0) {
        rescuedLocators.add(documentationUrl);
        diagnostics.push({
          code: 'MANUAL_CONTRACT_RESCUED_PAGE',
          severity: 'info',
          message: 'An explicit contract supplied the operation for a page the documentation adapter could not recognize.',
          sourceId: result.source.id,
          operationId: manual.id,
          details: { documentationUrl },
        });
      } else if (page) {
        diagnostics.push({
          code: 'MANUAL_CONTRACT_ADDED_TO_PAGE',
          severity: 'info',
          message: 'An explicit contract declared an additional operation for an already recognized page.',
          sourceId: result.source.id,
          operationId: manual.id,
          details: { documentationUrl },
        });
      } else if (/^https?:\/\//.test(documentationUrl)) {
        diagnostics.push({
          code: 'MANUAL_CONTRACT_PAGE_NOT_FETCHED',
          severity: 'warning',
          message: 'An explicit contract names a documentation page that was not fetched in this run; the operation stands alone.',
          sourceId: result.source.id,
          operationId: manual.id,
          suggestion: 'Add the page to the documentation source pages or check the documentationUrl.',
          details: { documentationUrl },
        });
      } else {
        diagnostics.push({
          code: 'MANUAL_CONTRACT_STANDALONE',
          severity: 'info',
          message: 'An explicit contract operation is not associated with a documentation page.',
          sourceId: result.source.id,
          operationId: manual.id,
        });
      }
    }
  }
  return { candidates, rescuedLocators, diagnostics };
}
