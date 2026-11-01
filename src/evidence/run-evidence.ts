import { operationId as endpointOperationId, stableId } from './identity.js';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type ExtractionResult,
  type SourceDescriptor,
} from './model.js';
import type {
  Decision,
  DocumentationContract,
  Execution,
  JsonValue,
  ResponseShape,
} from '../types.js';

const RUNTIME_PROVIDER = { name: 'runtime-http', version: '1.0.0' } as const;
const DECISION_PROVIDER = {
  name: 'manual-decision',
  version: '1.0.0',
} as const;

export interface OperationRunEvidence {
  contract: DocumentationContract;
  executions: Execution[];
  observedShape: ResponseShape;
  decisions: Decision[];
}

export interface RunEvidenceContext {
  runId: string;
  capturedAt: string;
  environment?: string | null;
}

function source(
  context: RunEvidenceContext,
  kind: string,
  provider: SourceDescriptor['provider'],
): SourceDescriptor {
  const locator = context.environment ?? 'runtime:unconfigured';
  return {
    schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
    id: stableId('source', { kind, locator, runId: context.runId }),
    kind,
    locator,
    revision: { kind: 'run', value: context.runId },
    capturedAt: context.capturedAt,
    provider,
    scope: { environment: locator },
  };
}

function operationFor(contract: DocumentationContract): string | undefined {
  return contract.endpoint
    ? endpointOperationId(contract.endpoint.method, contract.endpoint.path)
    : undefined;
}

function item(
  sourceDescriptor: SourceDescriptor,
  operation: string,
  subject: EvidenceItem['subject'],
  modality: EvidenceItem['modality'],
  value: JsonValue,
  pointer: string,
  metadata?: EvidenceItem['metadata'],
): EvidenceItem {
  return {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id: stableId('evidence', {
      sourceId: sourceDescriptor.id,
      subjectId: subject.id,
      modality,
      value,
      pointer,
    }),
    subject: { ...subject, operationId: operation },
    modality,
    state: 'supports',
    value,
    source: {
      sourceId: sourceDescriptor.id,
      locator: sourceDescriptor.locator,
      pointer,
    },
    provenance: {
      provider: sourceDescriptor.provider.name,
      capturedAt: sourceDescriptor.capturedAt,
    },
    scope: sourceDescriptor.scope,
    metadata,
  };
}

function result(
  sourceDescriptor: SourceDescriptor,
  evidence: EvidenceItem[],
): ExtractionResult {
  return {
    source: sourceDescriptor,
    operationCandidates: [],
    evidence,
    diagnostics: [],
    completeness: evidence.length ? 'partial' : 'unavailable',
  };
}

export function normalizeRuntimeEvidence(
  context: RunEvidenceContext,
  operations: readonly OperationRunEvidence[],
): ExtractionResult {
  const sourceDescriptor = source(context, 'runtime/http', RUNTIME_PROVIDER);
  const evidence = operations.flatMap(({ contract, observedShape }) => {
    const operation = operationFor(contract);
    if (!operation) return [];
    return observedShape.fields.flatMap((field, fieldIndex) =>
      field.types.map((type, typeIndex) => {
        const fieldPath = field.path;
        return item(
          sourceDescriptor,
          operation,
          {
            id: `${operation}#response-field:${fieldPath}:type`,
            kind: 'operation-response-field',
            property: 'type',
            path: [fieldPath],
          },
          'observed',
          type,
          `operations/${operation}/observedShape/fields/${fieldIndex}/types/${typeIndex}`,
          {
            'runtime:observedIn': field.observedIn ?? 0,
            'runtime:totalExecutions':
              field.totalExecutions ??
              observedShape.successfulJsonExecutions ??
              0,
          },
        );
      }),
    );
  });
  return result(sourceDescriptor, evidence);
}

function decisionParameter(decision: Decision): string | undefined {
  return (
    decision.parameter ?? decision.id.match(/^resolve-postman-enum-(.+)$/)?.[1]
  );
}

export function normalizeDecisionEvidence(
  context: RunEvidenceContext,
  operations: readonly OperationRunEvidence[],
): ExtractionResult {
  const sourceDescriptor = source(
    context,
    'manual/decision',
    DECISION_PROVIDER,
  );
  const evidence = operations.flatMap(({ contract, decisions }) => {
    const operation = operationFor(contract);
    if (!operation) return [];
    return decisions.flatMap((decision, decisionIndex) => {
      const parameterName = decisionParameter(decision);
      const values = decision.resolution?.publicValues;
      if (
        decision.status !== 'resolved' ||
        !parameterName ||
        !Array.isArray(values)
      )
        return [];
      const parameters = (contract.parameters ?? []).filter(
        (parameter) => parameter.name === parameterName,
      );
      if (parameters.length !== 1) return [];
      const location = parameters[0].location ?? 'unknown';
      return [
        item(
          sourceDescriptor,
          operation,
          {
            id: `${operation}#parameter:${location}:${parameterName}:enum`,
            kind: 'operation-parameter',
            property: 'enum',
            path: [location, parameterName],
          },
          'decided',
          structuredClone(values),
          `operations/${operation}/decisions/${decisionIndex}`,
          { 'decision:id': decision.id },
        ),
      ];
    });
  });
  return result(sourceDescriptor, evidence);
}
