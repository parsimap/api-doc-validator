import type { CrawlResult } from '../types.js';
import { escapeMarkdown } from '../util.js';
import { joinReport, prose, type ReportText } from '../report-prose.js';
import type { InventoryArtifact, InventoryEntry } from './run-artifacts.js';
import type { DecisionsCatalog, FindingsCatalog } from './run-catalogs.js';
import type {
  ReadinessGate,
  ReleaseReadinessArtifact,
} from './release-readiness.js';
import type { ExtractionCoverageArtifact } from './extraction-coverage.js';
import type { OperationSetConflict } from '../evidence/operation-sets.js';
import {
  extractionCoverageSummary,
  runReviewGuide,
} from './run-review-guide.js';

export interface RunReviewInput {
  inventory: InventoryArtifact;
  readiness: ReleaseReadinessArtifact;
  findings: FindingsCatalog;
  decisions: DecisionsCatalog;
  crawl: CrawlResult;
  coverage?: ExtractionCoverageArtifact;
  operationSetConflicts?: OperationSetConflict[];
}

function count(
  operations: readonly InventoryEntry[],
  predicate: (operation: InventoryEntry) => boolean,
): number {
  return operations.filter(predicate).length;
}

function operationLabel(operation: InventoryEntry): string {
  return `${operation.method ?? '?'} ${operation.path ?? '?'}`;
}

/** Gates that keep an operation from candidate readiness, blocked ones first; `—` when none do. */
function blockingGates(gates: readonly ReadinessGate[] | undefined): string {
  const unmet = [
    ...(gates ?? []).filter((gate) => gate.outcome === 'blocked'),
    ...(gates ?? []).filter((gate) => gate.outcome === 'review-required'),
  ];
  return unmet.map((gate) => `${gate.id} (${gate.outcome})`).join(', ') || '—';
}

function table(headers: string[], rows: string[][]): string[] {
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(escapeMarkdown).join(' | ')} |`),
  ];
}

export function buildRunReview(input: RunReviewInput): ReportText {
  const operations = input.inventory.operations;
  const operationExistencePolicy = operations.find(
    (operation) => operation.operationExistencePolicy,
  )?.operationExistencePolicy;
  const highFindings = input.findings.findings.filter(
    (finding) => finding.severity === 'high',
  );
  const pendingDecisions = input.decisions.decisions.filter(
    (decision) => decision.status === 'pending',
  );
  const extractionGaps = operations.filter(
    (operation) => operation.responseExtractionCompleteness !== 'complete',
  );
  const lines: Array<string | ReportText> = [
    '# API validation run review',
    '',
    prose`- Release readiness: **${input.readiness.outcome}**`,
    prose`- Gates passing only by approved exception: **${input.readiness.operations.reduce((total, operation) => total + operation.gates.filter((gate) => gate.outcome === 'excepted').length, 0)}**`,
    prose`- Operations: **${operations.length}**`,
    prose`- Validation failures: **${count(operations, (operation) => operation.validationResult === 'fail' || operation.validationResult === 'execution-error')}**`,
    prose`- Indeterminate or untested operations: **${count(operations, (operation) => operation.validationResult === 'indeterminate' || operation.validationResult === 'not-run')}**`,
    prose`- High-severity findings: **${highFindings.length}**`,
    prose`- Pending decisions: **${pendingDecisions.length}**`,
    prose`- Response extraction gaps: **${extractionGaps.length}**`,
    prose`- Crawl failures: **${input.crawl.failures.length}**${input.crawl.truncated ? ' (crawl truncated)' : ''}`,
    ...(operationExistencePolicy
      ? [
          prose`- Operation-existence policy: **${operationExistencePolicy.ruleId}**; reference sources: **${operationExistencePolicy.referenceSourceIds.join(', ')}**; outside disposition: **${operationExistencePolicy.disposition}**`,
        ]
      : []),
    '',
    prose`## Operations`,
    '',
  ];

  if (operations.length) {
    const gatesByOperation = new Map(
      input.readiness.operations.map((operation) => [
        operation.operationId,
        operation.gates,
      ]),
    );
    lines.push(
      ...table(
        [
          'Endpoint',
          'Validation',
          'Response extraction',
          'Corroboration',
          'Sources',
          ...(operationExistencePolicy ? ['Reference policy'] : []),
          'Findings',
          'Pending decisions',
          'Readiness',
          'Blocking gates',
          'Review',
          'Probe plan',
          'Source map',
        ],
        operations.map((operation) => [
          operationLabel(operation),
          operation.validationResult,
          operation.responseExtractionCompleteness,
          operation.corroboration,
          operation.contributingSourceIds.join(', ') || '—',
          ...(operationExistencePolicy
            ? [
                operation.operationExistencePolicy
                  ? `${operation.operationExistencePolicy.membership} (${operation.operationExistencePolicy.disposition})`
                  : '—',
              ]
            : []),
          String(operation.findingCount),
          String(operation.pendingDecisionCount),
          operation.readiness,
          blockingGates(gatesByOperation.get(operation.operationId)),
          `[open](${operation.artifacts.review})`,
          operation.artifacts.probePlan
            ? `[plan](${operation.artifacts.probePlan})`
            : '—',
          operation.artifacts.sourceMap
            ? `[map](${operation.artifacts.sourceMap})`
            : '—',
        ]),
      ),
      '',
      prose`\`Blocking gates\` lists the release-readiness gates that are blocked or need review for each operation. Each gate's summary and references are in [release-readiness.json](release-readiness.json).`,
    );
  } else {
    lines.push(prose`_No operations were discovered._`);
  }

  if (input.operationSetConflicts?.length) {
    const byId = new Map(
      operations.map((operation) => [operation.operationId, operation]),
    );
    lines.push(
      '',
      prose`## Operation-set conflicts`,
      '',
      prose`These operations are present in only part of the configured source set. \`outside-coverage\` means the route is outside what the missing source covers (its declared \`coverage.paths\`, or the routes it documents) and needs no review; \`missing-in-coverage\` means the source declares coverage of the route but lacks the operation; \`method-difference\` and \`spelling-difference\` mean it documents the route with other methods or under another spelling. These three need review.`,
      '',
      ...table(
        ['Endpoint', 'Difference', 'Review', 'Present in', 'Missing from'],
        input.operationSetConflicts.map((conflict) => {
          const operation = byId.get(conflict.operationId);
          return [
            operation ? operationLabel(operation) : conflict.operationId,
            conflict.kind,
            conflict.requiresReview ? 'needed' : 'not needed',
            conflict.supportingSourceIds.join(', '),
            conflict.missingSourceIds.join(', '),
          ];
        }),
      ),
    );
  }

  const unplanned = operations.filter((operation) => operation.planningBlock);
  if (unplanned.length) {
    lines.push(
      '',
      prose`## Operations not planned`,
      '',
      prose`A source identifies these operations, but the evidence is not enough to plan a safe request, so no request was sent. \`Reason\` is the \`planningBlock\` code in [inventory.json](inventory.json), and each operation's probe plan gives the full reason as \`blockedReason\`.`,
      '',
      ...table(
        ['Endpoint', 'Reason', 'Identified by', 'Review'],
        unplanned.map((operation) => [
          operationLabel(operation),
          operation.planningBlock?.code ?? '',
          (operation.planningBlock?.identifiedBy ?? []).join(', '),
          `[open](${operation.artifacts.review})`,
        ]),
      ),
    );
  }

  lines.push('', prose`## High-severity findings`, '');
  if (highFindings.length) {
    for (const finding of highFindings)
      lines.push(
        `- **${escapeMarkdown(finding.operationId)} — ${escapeMarkdown(finding.reportId)}:** ${escapeMarkdown(finding.summary ?? finding.category)} ([report](${finding.endpointReport}))`,
      );
  } else {
    lines.push(prose`_No high-severity findings._`);
  }

  lines.push('', prose`## Pending decisions`, '');
  if (pendingDecisions.length) {
    for (const decision of pendingDecisions)
      lines.push(
        `- **${escapeMarkdown(decision.operationId)} — ${escapeMarkdown(decision.reportId)}:** ${escapeMarkdown(decision.question ?? 'Review required.')} ([report](${decision.endpointReport}))`,
      );
  } else {
    lines.push(prose`_No pending decisions._`);
  }

  lines.push('', prose`## Extraction gaps`, '');
  if (extractionGaps.length) {
    for (const operation of extractionGaps)
      lines.push(
        `- **${escapeMarkdown(operationLabel(operation))}:** response extraction is ${escapeMarkdown(operation.responseExtractionCompleteness)} ([review](${operation.artifacts.review}))`,
      );
  } else {
    lines.push(prose`_No response extraction gaps._`);
  }

  if (input.coverage) {
    const totals = input.coverage.totals;
    lines.push(
      '',
      prose`## Extraction coverage`,
      '',
      ...extractionCoverageSummary(totals),
      '',
    );
    const needing = input.coverage.operations.filter(
      (operation) => operation.needs.length,
    );
    if (needing.length) {
      const byId = new Map(
        operations.map((operation) => [operation.operationId, operation]),
      );
      lines.push(
        ...table(
          ['Endpoint', 'Needs', 'Review'],
          needing.map((coverage) => {
            const operation = byId.get(coverage.operationId);
            return [
              operation ? operationLabel(operation) : coverage.operationId,
              coverage.needs.map((need) => `\`${need.code}\``).join(', '),
              operation ? `[open](${operation.artifacts.review})` : '—',
            ];
          }),
        ),
      );
    } else {
      lines.push(prose`_No operation needs extraction configuration._`);
    }
  }

  lines.push(
    '',
    prose`## Machine-readable artifacts`,
    '',
    '- [Manifest](manifest.json)',
    '- [Inventory](inventory.json)',
    '- [Release readiness](release-readiness.json)',
    '- [Findings](findings.json)',
    '- [Decisions](decisions.json)',
    '- [Discovery](discovery.json)',
    ...(input.coverage
      ? ['- [Extraction coverage](extraction-coverage.json)']
      : []),
    '',
    ...runReviewGuide(Boolean(input.coverage)),
    '',
  );
  return joinReport(lines, '\n');
}
