import type {
  ExtractionResult,
  EvidenceItem,
  SourceDescriptor,
} from './model.js';
import { canonicalJson } from './identity.js';
import {
  assertValidExtractionBoundary,
  validateEvidenceItem,
  validateSourceDescriptor,
} from './validate.js';

export const EVIDENCE_LEDGER_SCHEMA_VERSION = '1.0.0' as const;

export interface EvidenceLedgerSnapshot {
  schemaVersion: typeof EVIDENCE_LEDGER_SCHEMA_VERSION;
  sources: SourceDescriptor[];
  evidence: EvidenceItem[];
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class EvidenceLedger {
  private readonly sources = new Map<string, SourceDescriptor>();
  private readonly items = new Map<string, EvidenceItem>();

  addProviderResult(result: ExtractionResult): void {
    assertValidExtractionBoundary(result.source, result.evidence);
    this.addSource(result.source);
    for (const item of result.evidence) this.addEvidence(item);
  }

  addSource(source: SourceDescriptor): void {
    const issues = validateSourceDescriptor(source);
    if (issues.length)
      throw new Error(
        `Invalid source descriptor: ${issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}`,
      );
    const existing = this.sources.get(source.id);
    if (existing && canonicalJson(existing) !== canonicalJson(source)) {
      throw new Error(
        `Source ID ${source.id} cannot be reused for a different immutable snapshot`,
      );
    }
    if (!existing) this.sources.set(source.id, clone(source));
  }

  addEvidence(item: EvidenceItem): void {
    if (!this.sources.has(item.source.sourceId))
      throw new Error(
        `Evidence ${item.id} references unknown source ${item.source.sourceId}`,
      );
    const issues = validateEvidenceItem(item);
    if (issues.length)
      throw new Error(
        `Invalid evidence item: ${issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}`,
      );
    const existing = this.items.get(item.id);
    if (existing && canonicalJson(existing) !== canonicalJson(item)) {
      throw new Error(
        `Evidence ID ${item.id} cannot be reused for a different item`,
      );
    }
    if (!existing) this.items.set(item.id, clone(item));
  }

  snapshot(): EvidenceLedgerSnapshot {
    const knownEvidenceIds = new Set(this.items.keys());
    for (const item of this.items.values()) {
      const issues = validateEvidenceItem(item, knownEvidenceIds);
      if (issues.length)
        throw new Error(
          `Invalid evidence ledger: ${issues.map((issue) => `${item.id}.${issue.path}: ${issue.message}`).join('; ')}`,
        );
    }
    return {
      schemaVersion: EVIDENCE_LEDGER_SCHEMA_VERSION,
      sources: [...this.sources.values()]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map(clone),
      evidence: [...this.items.values()]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map(clone),
    };
  }
}
