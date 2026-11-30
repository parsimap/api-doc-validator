import type { DocumentationContract, JsonValue } from '../types.js';

export const SOURCE_DESCRIPTOR_SCHEMA_VERSION = '1.2.0' as const;
export const EVIDENCE_ITEM_SCHEMA_VERSION = '1.0.0' as const;

export type EvidenceModality = 'declared' | 'observed' | 'decided' | 'derived';
export type EvidenceState = 'supports' | 'contradicts' | 'unresolved';
export type ExtractionCompleteness = 'complete' | 'partial' | 'unavailable';

export interface SourceScope {
  environment?: string;
  service?: string;
  validFrom?: string;
  validTo?: string;
}

export interface SourceLineage {
  relation: 'derived-from' | 'supersedes' | 'captures' | 'member-of' | string;
  sourceId: string;
}

export interface SourceDescriptor {
  schemaVersion: typeof SOURCE_DESCRIPTOR_SCHEMA_VERSION;
  id: string;
  kind: string;
  locator: string;
  label?: string;
  revision: {
    kind: 'sha256' | 'etag' | 'version' | string;
    value: string;
  };
  capturedAt: string;
  provider: {
    name: string;
    version: string;
  };
  scope?: SourceScope;
  lineage?: SourceLineage[];
  /** The plugin whose provider or adapter produced this snapshot; stamped by the core, never by the plugin. */
  plugin?: {
    name: string;
    version: string;
    apiVersion: string;
  };
}

export interface EvidenceSubject {
  id: string;
  kind: string;
  operationId?: string;
  property: string;
  path?: Array<string | number>;
}

export interface EvidenceSourceReference {
  sourceId: string;
  locator?: string;
  pointer?: string;
}

export interface EvidenceItem {
  schemaVersion: typeof EVIDENCE_ITEM_SCHEMA_VERSION;
  id: string;
  subject: EvidenceSubject;
  modality: EvidenceModality;
  state: EvidenceState;
  value?: JsonValue;
  source: EvidenceSourceReference;
  provenance: {
    provider: string;
    adapter?: string;
    capturedAt: string;
  };
  scope?: SourceScope;
  derivation?: {
    ruleId: string;
    inputEvidenceIds: string[];
  };
  metadata?: Record<string, JsonValue>;
}

export type ExtractionDiagnosticSeverity = 'info' | 'warning' | 'error';

export interface ExtractionDiagnostic {
  code: string;
  severity: ExtractionDiagnosticSeverity;
  message: string;
  sourceId?: string;
  operationId?: string;
  suggestion?: string;
  details?: Record<string, JsonValue>;
}

export interface OperationCandidate {
  id: string;
  contract: DocumentationContract;
  sourceEvidenceIds: string[];
  confidence: 'high' | 'medium' | 'low';
}

export interface ExtractionResult {
  source: SourceDescriptor;
  operationCandidates: OperationCandidate[];
  evidence: EvidenceItem[];
  diagnostics: ExtractionDiagnostic[];
  completeness: ExtractionCompleteness;
  /** Whether every operation was discovered, when that differs from contract completeness. */
  operationSetComplete?: boolean;
}
