import { operationId } from '../evidence/identity.js';
import type { CompactFinding, Decision, ReportEntry } from '../types.js';
import { DECISIONS_CATALOG_SCHEMA_VERSION, FINDINGS_CATALOG_SCHEMA_VERSION } from './artifact-schemas.js';

export { DECISIONS_CATALOG_SCHEMA_VERSION, FINDINGS_CATALOG_SCHEMA_VERSION } from './artifact-schemas.js';

export interface RunFinding extends CompactFinding {
  operationId: string;
  endpointSlug: string;
  endpointReport: string;
}

export interface RunDecision extends Decision {
  operationId: string;
  endpointSlug: string;
  endpointReport: string;
}

export interface FindingsCatalog {
  schemaVersion: typeof FINDINGS_CATALOG_SCHEMA_VERSION;
  findings: RunFinding[];
}

export interface DecisionsCatalog {
  schemaVersion: typeof DECISIONS_CATALOG_SCHEMA_VERSION;
  decisions: RunDecision[];
}

function entryOperationId(entry: ReportEntry): string {
  const method = entry.report.operation?.method;
  const endpointPath = entry.report.operation?.path;
  return method && endpointPath ? operationId(method, endpointPath) : `operation:unknown:${entry.slug}`;
}

export function buildRunCatalogs(entries: readonly ReportEntry[]): { findings: FindingsCatalog; decisions: DecisionsCatalog } {
  const findings: RunFinding[] = [];
  const decisions: RunDecision[] = [];
  for (const entry of entries) {
    const operation = entryOperationId(entry);
    const context = {
      operationId: operation,
      endpointSlug: entry.slug,
      endpointReport: `endpoints/${entry.slug}/report.json`,
    };
    for (const finding of entry.report.findings ?? []) findings.push({ ...structuredClone(finding), ...context });
    for (const decision of entry.report.decisions ?? []) decisions.push({ ...structuredClone(decision), ...context });
  }
  return {
    findings: { schemaVersion: FINDINGS_CATALOG_SCHEMA_VERSION, findings },
    decisions: { schemaVersion: DECISIONS_CATALOG_SCHEMA_VERSION, decisions },
  };
}
