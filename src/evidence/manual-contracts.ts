import type { DocumentationContract, ResponseField } from '../types.js';
import { canonicalJson } from './identity.js';
import type {
  ExtractionDiagnostic,
  ExtractionResult,
  OperationCandidate,
} from './model.js';

export interface ManualContractAssociation {
  candidates: OperationCandidate[];
  /** Documentation pages that produced no operation themselves but were supplied one by a contract file. */
  rescuedLocators: Set<string>;
  diagnostics: ExtractionDiagnostic[];
}

function parameterKey(parameter: { name: string; location?: string }): string {
  return `${parameter.location ?? 'unknown'}:${parameter.name}`;
}

/** A single-valued contract fact that merged sources state differently; it is left unset. */
export interface ContractFactConflict {
  operationId: string;
  fact: string;
  documentationUrls: string[];
}

type Section = 'parameters' | 'responses' | 'semantics';

function list<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/** Concatenates list facts in canonical contract order and drops duplicates by a canonical key. */
function union<T>(
  contracts: readonly DocumentationContract[],
  pick: (contract: DocumentationContract) => readonly T[] | undefined,
  key: (value: T) => string = (value) => canonicalJson(value),
): T[] {
  const seen = new Set<string>();
  const values: T[] = [];
  for (const contract of contracts) {
    for (const value of pick(contract) ?? []) {
      const id = key(value);
      if (seen.has(id)) continue;
      seen.add(id);
      values.push(value);
    }
  }
  return values;
}

function nonEmpty<T>(values: T[]): T[] | undefined {
  return values.length ? values : undefined;
}

function withoutEvidence(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const { evidence: _evidence, ...rest } = value as Record<string, unknown>;
  return rest;
}

/** Keeps a single-valued fact only when every source that states it agrees. */
function agreed<T>(
  contracts: readonly DocumentationContract[],
  pick: (contract: DocumentationContract) => T | undefined,
): { value?: T; conflict: boolean } {
  const stated = contracts
    .map(pick)
    .filter((value): value is T => value !== undefined && value !== null);
  const distinct = new Set(
    stated.map((value) => canonicalJson(withoutEvidence(value))),
  );
  if (distinct.size > 1) return { conflict: true };
  return { value: stated[0], conflict: false };
}

function sectionStatus(
  contract: DocumentationContract,
  section: Section,
): string {
  const entry = contract.sourceCompleteness?.[section];
  return entry && typeof entry === 'object' && 'status' in entry
    ? String(entry.status)
    : 'unavailable';
}

/** Sources that agree keep their status; disagreeing sources yield `partial` when any has content. */
function mergedStatus(
  contracts: readonly DocumentationContract[],
  section: Section,
): string {
  const statuses = new Set(
    contracts.map((contract) => sectionStatus(contract, section)),
  );
  if (statuses.size === 1) return [...statuses][0];
  return [...statuses].some((status) => status !== 'unavailable')
    ? 'partial'
    : 'unavailable';
}

/**
 * Merges contracts that describe the same operation independently of their arrival order. List
 * facts are unioned so every source's claims are kept; single-valued facts survive only when the
 * sources agree and are otherwise left unset and reported. Parameter and field values are later
 * resolved through claim groups, never by which source came first.
 */
export function mergeContracts(contracts: readonly DocumentationContract[]): {
  contract: DocumentationContract;
  conflicts: string[];
} {
  const ordered = [...contracts].sort(
    (left, right) =>
      (left.documentationUrl ?? '').localeCompare(
        right.documentationUrl ?? '',
      ) || canonicalJson(left).localeCompare(canonicalJson(right)),
  );
  if (ordered.length === 1) return { contract: ordered[0], conflicts: [] };
  const [base] = ordered;
  const conflicts: string[] = [];
  const binary = agreed(ordered, (contract) => contract.documentedResponse);
  if (binary.conflict) conflicts.push('documentedResponse');
  const applicationStatus = agreed(
    ordered,
    (contract) => contract.successCriteria?.applicationStatus,
  );
  if (applicationStatus.conflict)
    conflicts.push('successCriteria.applicationStatus');
  const singleValued = {
    operationMetadata: agreed(
      ordered,
      (contract) => contract.operationMetadata,
    ),
    requestBody: agreed(ordered, (contract) => contract.requestBody),
    security: agreed(ordered, (contract) => contract.security),
  };
  for (const [fact, result] of Object.entries(singleValued))
    if (result.conflict) conflicts.push(fact);
  const parameters = union(
    ordered,
    (contract) => contract.parameters,
    parameterKey,
  );
  const fields = union<ResponseField>(
    ordered,
    (contract) => contract.documentedResponseFields,
    (field) => field.path ?? field.name,
  );
  const unresolvedPathCount = fields.filter(
    (field) =>
      !field.synthetic &&
      (!field.path || field.pathConfidence === 'unresolved'),
  ).length;
  const semanticAssertions = union(
    ordered,
    (contract) => contract.semanticAssertions,
    (assertion) => canonicalJson(withoutEvidence(assertion)),
  );
  return {
    contract: {
      ...base,
      authentication: union<string>(ordered, (contract) =>
        list<unknown>(contract.authentication).map(String),
      ),
      parameters,
      documentedResponseFields: fields,
      sampleRequests: union(
        ordered,
        (contract) => contract.sampleRequests,
        (request) =>
          canonicalJson({
            method: request.method,
            url: request.url,
            headers: request.headers ?? null,
            body: request.body ?? null,
          }),
      ),
      sampleResponses: union(
        ordered,
        (contract) => contract.sampleResponses,
        (response) => canonicalJson(response.value),
      ),
      semanticAssertions,
      behavioralStatements: union<{ text?: string }>(
        ordered,
        (contract) => list(contract.behavioralStatements),
        (statement) => String(statement?.text ?? canonicalJson(statement)),
      ),
      referencedUrls: union<string>(ordered, (contract) =>
        list<unknown>(contract.referencedUrls).map(String),
      ),
      applicationStatusLiterals: union<string>(ordered, (contract) =>
        list<unknown>(contract.applicationStatusLiterals).map(String),
      ),
      documentedResponse: binary.value,
      operationMetadata: singleValued.operationMetadata.value,
      requestBody: singleValued.requestBody.value,
      // One entry per status; differing schemas for a status surface as claim-group conflicts.
      documentedResponses: nonEmpty(
        union(
          ordered,
          (contract) => contract.documentedResponses,
          (response) => response.status,
        ),
      ),
      security: singleValued.security.value,
      servers: nonEmpty(union<string>(ordered, (contract) => contract.servers)),
      successCriteria: {
        ...(base.successCriteria ?? {}),
        applicationStatus: applicationStatus.value,
      },
      sourceCompleteness: {
        ...(base.sourceCompleteness ?? {}),
        parameters: {
          status: mergedStatus(ordered, 'parameters'),
          parsedCount: parameters.length,
        },
        responses: {
          status: binary.value
            ? 'complete'
            : mergedStatus(ordered, 'responses'),
          parsedCount: fields.length,
          unresolvedPathCount,
          kind: binary.value?.kind,
        },
        semantics: {
          status: mergedStatus(ordered, 'semantics'),
          assertionCount: semanticAssertions.length,
        },
      },
    },
    conflicts,
  };
}

export interface MergedCandidates {
  candidates: OperationCandidate[];
  duplicates: Array<{ key: string; kept?: string; duplicate?: string }>;
  conflicts: ContractFactConflict[];
}

/**
 * Collapses candidates that share an operation identity (for example the same endpoint in two
 * documentation snapshots) into one candidate per operation, with the same result in any input order.
 */
export function mergeDuplicateCandidates(
  candidates: readonly OperationCandidate[],
): MergedCandidates {
  const groups = new Map<string, OperationCandidate[]>();
  for (const candidate of candidates)
    groups.set(candidate.id, [...(groups.get(candidate.id) ?? []), candidate]);
  const duplicates: MergedCandidates['duplicates'] = [];
  const conflicts: ContractFactConflict[] = [];
  const merged = [...groups.entries()].map(([id, group]) => {
    if (group.length === 1) return group[0];
    const { contract, conflicts: factConflicts } = mergeContracts(
      group.map((candidate) => candidate.contract),
    );
    const documentationUrls = [
      ...new Set(
        group.map((candidate) => candidate.contract.documentationUrl ?? ''),
      ),
    ].sort();
    for (const duplicate of documentationUrls.filter(
      (url) => url !== contract.documentationUrl,
    )) {
      duplicates.push({ key: id, kept: contract.documentationUrl, duplicate });
    }
    conflicts.push(
      ...factConflicts.map((fact) => ({
        operationId: id,
        fact,
        documentationUrls,
      })),
    );
    return {
      id,
      contract,
      sourceEvidenceIds: [
        ...new Set(group.flatMap((candidate) => candidate.sourceEvidenceIds)),
      ].sort(),
      confidence: group.every((candidate) => candidate.confidence === 'high')
        ? ('high' as const)
        : ('medium' as const),
    };
  });
  return { candidates: merged, duplicates, conflicts };
}

export function associateManualContracts(
  extracted: readonly OperationCandidate[],
  documentationResults: readonly ExtractionResult[],
  manualResults: readonly ExtractionResult[],
): ManualContractAssociation {
  const candidates = [...extracted];
  const rescuedLocators = new Set<string>();
  const diagnostics: ExtractionDiagnostic[] = [];
  const pages = new Map(
    documentationResults.map((result) => [result.source.locator, result]),
  );

  for (const result of manualResults) {
    for (const manual of result.operationCandidates) {
      const existingIndex = candidates.findIndex(
        (candidate) => candidate.id === manual.id,
      );
      const documentationUrl = manual.contract.documentationUrl ?? '';
      const page = pages.get(documentationUrl);
      if (existingIndex >= 0) {
        const existing = candidates[existingIndex];
        const { contract, conflicts } = mergeContracts([
          existing.contract,
          manual.contract,
        ]);
        candidates[existingIndex] = {
          ...existing,
          // The documentation page stays the operation's home even when the contract file sorts first.
          contract: {
            ...contract,
            documentationUrl: existing.contract.documentationUrl,
          },
          sourceEvidenceIds: [
            ...new Set([
              ...existing.sourceEvidenceIds,
              ...manual.sourceEvidenceIds,
            ]),
          ].sort(),
        };
        if (conflicts.length) {
          diagnostics.push({
            code: 'MANUAL_CONTRACT_FACT_CONFLICT',
            severity: 'warning',
            message: `The explicit contract and the documentation disagree on ${conflicts.join(', ')}; those facts were left unset.`,
            sourceId: result.source.id,
            operationId: manual.id,
            suggestion:
              'Align the contract file with the documentation or record a decision.',
            details: { facts: conflicts },
          });
        }
        diagnostics.push({
          code: 'MANUAL_CONTRACT_ATTACHED',
          severity: 'info',
          message:
            'An explicit contract operation was attached to the operation discovered from documentation.',
          sourceId: result.source.id,
          operationId: manual.id,
          details: {
            documentationUrl: existing.contract.documentationUrl ?? '',
          },
        });
        continue;
      }
      candidates.push(manual);
      if (page && page.operationCandidates.length === 0) {
        rescuedLocators.add(documentationUrl);
        diagnostics.push({
          code: 'MANUAL_CONTRACT_RESCUED_PAGE',
          severity: 'info',
          message:
            'An explicit contract supplied the operation for a page the documentation adapter could not recognize.',
          sourceId: result.source.id,
          operationId: manual.id,
          details: { documentationUrl },
        });
      } else if (page) {
        diagnostics.push({
          code: 'MANUAL_CONTRACT_ADDED_TO_PAGE',
          severity: 'info',
          message:
            'An explicit contract declared an additional operation for an already recognized page.',
          sourceId: result.source.id,
          operationId: manual.id,
          details: { documentationUrl },
        });
      } else if (/^https?:\/\//.test(documentationUrl)) {
        diagnostics.push({
          code: 'MANUAL_CONTRACT_PAGE_NOT_FETCHED',
          severity: 'warning',
          message:
            'An explicit contract names a documentation page that was not fetched in this run; the operation stands alone.',
          sourceId: result.source.id,
          operationId: manual.id,
          suggestion:
            'Add the page to the documentation source pages or check the documentationUrl.',
          details: { documentationUrl },
        });
      } else {
        diagnostics.push({
          code: 'MANUAL_CONTRACT_STANDALONE',
          severity: 'info',
          message:
            'An explicit contract operation is not associated with a documentation page.',
          sourceId: result.source.id,
          operationId: manual.id,
        });
      }
    }
  }
  return { candidates, rescuedLocators, diagnostics };
}
