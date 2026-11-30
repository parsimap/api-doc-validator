import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type ExtractionDiagnostic,
  type ExtractionResult,
  type OperationCandidate,
  type SourceDescriptor,
} from '../../evidence/model.js';
import { operationId, stableId } from '../../evidence/identity.js';
import {
  contractFacts,
  type ContractFact,
} from '../../evidence/manual-overrides.js';
import { assertValidExtractionBoundary } from '../../evidence/validate.js';
import {
  declaresRoute,
  ROUTE_DECLARATION,
  ROUTE_DECLARATION_METADATA,
} from '../../evidence/route-declaration.js';
import {
  manualContractSchema,
  manualOperationContract,
} from '../../contracts/manual-contract.js';
import { validateSchema } from '../../core/artifact-validation.js';
import { applyConfiguredSource } from '../configured.js';
import type { EvidenceProvider, SourceInput } from '../contracts.js';

const PROVIDER = { name: 'manual-contract', version: '1.0.0' } as const;

// Internal contract fields use legacy names; pointers should name the fields authors wrote.
const POINTER_RENAMES: Array<[RegExp, string]> = [
  [/^documentedResponseFields\//, 'responseFields/'],
  [/\/min$/, '/minimum'],
  [/\/max$/, '/maximum'],
  [/\/allowedValues$/, '/enum'],
];

function filePointer(index: number, fact: ContractFact): string {
  const pointer = POINTER_RENAMES.reduce(
    (current, [pattern, replacement]) => current.replace(pattern, replacement),
    fact.pointer,
  );
  return `operations/${index}/${pointer}`;
}

function evidenceItem(
  source: SourceDescriptor,
  fact: ContractFact,
  pointer: string,
): EvidenceItem {
  return {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id: stableId('evidence', {
      sourceId: source.id,
      subjectId: fact.subject.id,
      modality: 'declared',
      value: fact.value,
    }),
    subject: fact.subject,
    modality: 'declared',
    state: 'supports',
    value: structuredClone(fact.value),
    source: { sourceId: source.id, locator: source.locator, pointer },
    provenance: { provider: PROVIDER.name, capturedAt: source.capturedAt },
    ...(declaresRoute(fact)
      ? { metadata: { [ROUTE_DECLARATION_METADATA]: ROUTE_DECLARATION } }
      : {}),
  };
}

export const manualContractProvider: EvidenceProvider = {
  name: PROVIDER.name,
  version: PROVIDER.version,
  canHandle(input: SourceInput) {
    if (!input.manualContract) return false;
    return input.kind === 'manual/contract'
      ? {
          score: 1,
          reason: 'input is explicitly identified as a manual contract file',
        }
      : { score: 0.5, reason: 'input includes a manual contract document' };
  },
  async extract(input, context): Promise<ExtractionResult> {
    const contract = input.manualContract;
    if (!contract)
      throw new Error('Manual contract provider requires a contract document');
    const issues = validateSchema(manualContractSchema, contract.document);
    if (issues.length)
      throw new Error(
        `Manual contract ${contract.locator} is invalid: ${issues.join('; ')}`,
      );
    const configuredSourceId = input.configuredSource?.id;
    const source = applyConfiguredSource(
      {
        schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
        id: stableId('source', {
          kind: 'manual/contract',
          locator: contract.locator,
          revision: contract.revision,
          ...(configuredSourceId ? { configuredSourceId } : {}),
        }),
        kind: 'manual/contract',
        locator: contract.locator,
        revision: { kind: 'sha256', value: contract.revision },
        capturedAt: context.capturedAt,
        provider: PROVIDER,
      },
      input.configuredSource,
    );

    const evidence: EvidenceItem[] = [];
    const candidates: OperationCandidate[] = [];
    const diagnostics: ExtractionDiagnostic[] = [];
    for (const [index, operation] of contract.document.operations.entries()) {
      const id = operationId(
        operation.endpoint.method,
        operation.endpoint.path,
      );
      if (candidates.some((candidate) => candidate.id === id)) {
        diagnostics.push({
          code: 'DUPLICATE_MANUAL_CONTRACT_OPERATION',
          severity: 'warning',
          message: `Contract operation ${index} repeats an operation identity already declared in this file and was skipped.`,
          sourceId: source.id,
          operationId: id,
          suggestion: 'Declare each method and path once per contract file.',
        });
        continue;
      }
      const operationContract = manualOperationContract(
        operation,
        index,
        contract.locator,
      );
      const items = [...contractFacts(operationContract).values()].map((fact) =>
        evidenceItem(source, fact, filePointer(index, fact)),
      );
      evidence.push(...items);
      candidates.push({
        id,
        contract: operationContract,
        sourceEvidenceIds: items.map((item) => item.id).sort(),
        confidence: 'high',
      });
    }
    diagnostics.unshift({
      code: 'MANUAL_CONTRACT_LOADED',
      severity: 'info',
      message: `Loaded ${candidates.length} explicit contract operation(s) as declared manual evidence.`,
      sourceId: source.id,
      details: {
        operationCount: candidates.length,
        evidenceItemCount: evidence.length,
      },
    });
    const result: ExtractionResult = {
      source,
      operationCandidates: candidates,
      evidence,
      diagnostics,
      completeness: 'partial',
      operationSetComplete: true,
    };
    assertValidExtractionBoundary(result.source, result.evidence);
    return result;
  },
};
