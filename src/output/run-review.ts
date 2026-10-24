import type { CrawlResult } from '../types.js';
import { escapeMarkdown } from '../util.js';
import type { InventoryArtifact, InventoryEntry } from './run-artifacts.js';
import type { DecisionsCatalog, FindingsCatalog } from './run-catalogs.js';
import type { ReleaseReadinessArtifact } from './release-readiness.js';

export interface RunReviewInput {
  inventory: InventoryArtifact;
  readiness: ReleaseReadinessArtifact;
  findings: FindingsCatalog;
  decisions: DecisionsCatalog;
  crawl: CrawlResult;
}

function count(operations: readonly InventoryEntry[], predicate: (operation: InventoryEntry) => boolean): number {
  return operations.filter(predicate).length;
}

function operationLabel(operation: InventoryEntry): string {
  return `${operation.method ?? '?'} ${operation.path ?? '?'}`;
}

function table(headers: string[], rows: string[][]): string[] {
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(escapeMarkdown).join(' | ')} |`),
  ];
}

export function buildRunReview(input: RunReviewInput): string {
  const operations = input.inventory.operations;
  const highFindings = input.findings.findings.filter((finding) => finding.severity === 'high');
  const pendingDecisions = input.decisions.decisions.filter((decision) => decision.status === 'pending');
  const extractionGaps = operations.filter((operation) => operation.responseExtractionCompleteness !== 'complete');
  const lines = [
    '# API validation run review',
    '',
    `- Release readiness: **${input.readiness.outcome}**`,
    `- Operations: **${operations.length}**`,
    `- Validation failures: **${count(operations, (operation) => operation.validationResult === 'fail' || operation.validationResult === 'execution-error')}**`,
    `- Indeterminate or untested operations: **${count(operations, (operation) => operation.validationResult === 'indeterminate' || operation.validationResult === 'not-run')}**`,
    `- High-severity findings: **${highFindings.length}**`,
    `- Pending decisions: **${pendingDecisions.length}**`,
    `- Response extraction gaps: **${extractionGaps.length}**`,
    `- Crawl failures: **${input.crawl.failures.length}**${input.crawl.truncated ? ' (crawl truncated)' : ''}`,
    '',
    '## Operations',
    '',
  ];

  if (operations.length) {
    lines.push(...table(
      ['Endpoint', 'Validation', 'Response extraction', 'Findings', 'Pending decisions', 'Readiness', 'Review'],
      operations.map((operation) => [
        operationLabel(operation),
        operation.validationResult,
        operation.responseExtractionCompleteness,
        String(operation.findingCount),
        String(operation.pendingDecisionCount),
        operation.readiness,
        `[open](${operation.artifacts.review})`,
      ]),
    ));
  } else {
    lines.push('_No operations were discovered._');
  }

  lines.push('', '## High-severity findings', '');
  if (highFindings.length) {
    for (const finding of highFindings) lines.push(`- **${escapeMarkdown(finding.operationId)} — ${escapeMarkdown(finding.id)}:** ${escapeMarkdown(finding.summary ?? finding.category)} ([report](${finding.endpointReport}))`);
  } else {
    lines.push('_No high-severity findings._');
  }

  lines.push('', '## Pending decisions', '');
  if (pendingDecisions.length) {
    for (const decision of pendingDecisions) lines.push(`- **${escapeMarkdown(decision.operationId)} — ${escapeMarkdown(decision.id)}:** ${escapeMarkdown(decision.question ?? 'Review required.')} ([report](${decision.endpointReport}))`);
  } else {
    lines.push('_No pending decisions._');
  }

  lines.push('', '## Extraction gaps', '');
  if (extractionGaps.length) {
    for (const operation of extractionGaps) lines.push(`- **${escapeMarkdown(operationLabel(operation))}:** response extraction is ${escapeMarkdown(operation.responseExtractionCompleteness)} ([review](${operation.artifacts.review}))`);
  } else {
    lines.push('_No response extraction gaps._');
  }

  lines.push('', '## Machine-readable artifacts', '', '- [Manifest](manifest.json)', '- [Inventory](inventory.json)', '- [Release readiness](release-readiness.json)', '- [Findings](findings.json)', '- [Decisions](decisions.json)', '- [Discovery](discovery.json)', '');
  return lines.join('\n');
}
