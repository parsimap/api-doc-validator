import type { SourceConflict } from '../evidence/claim-groups.js';
import { configuredSourceIdFor } from '../evidence/configured-source.js';
import type { EvidenceLedgerSnapshot } from '../evidence/ledger.js';
import type { EvidenceItem, EvidenceSubject } from '../evidence/model.js';
import type { ReconciliationResolution } from '../reconciliation/planning.js';
import type { JsonValue } from '../types.js';
import { codeSpan, singleLine } from './review-source-conflicts.js';

/** One entry of `source-conflicts.json` as the endpoint review shows it. */
export interface ReviewClaimConflict {
  /** The fact the sources disagree about, as Markdown. */
  subject: string;
  values: Array<{ value?: JsonValue; statedBy: string[] }>;
  /** Set when a reconciliation rule or a decision selected a value. */
  selected?: { value?: JsonValue; ruleId: string };
}

function subjectLabel(
  subject: EvidenceSubject | undefined,
  subjectId: string,
): string {
  const path = subject?.path ?? [];
  if (subject?.kind === 'operation-parameter' && path.length === 2)
    return `${codeSpan(String(path[1]))} (${singleLine(String(path[0]))} parameter), ${singleLine(subject.property)}`;
  if (subject?.kind === 'operation-response-field' && path.length === 1)
    return `${codeSpan(String(path[0]))} (response field), ${singleLine(subject.property)}`;
  return codeSpan(subjectId.slice(subjectId.indexOf('#') + 1));
}

/**
 * The conflicts of one operation, each value with the configured sources that state it. Evidence
 * observed at run time or decided by a person is named as such, because it has no configured source.
 */
export function reviewClaimConflicts(
  operationId: string,
  conflicts: readonly SourceConflict[],
  ledger: Pick<EvidenceLedgerSnapshot, 'sources' | 'evidence'>,
  resolutions: readonly ReconciliationResolution[] = [],
): ReviewClaimConflict[] {
  const sources = new Map(ledger.sources.map((source) => [source.id, source]));
  const evidence = new Map(ledger.evidence.map((item) => [item.id, item]));
  const statedBy = (item: EvidenceItem): string => {
    if (item.modality === 'observed') return 'API responses';
    if (item.modality === 'decided') return 'human decision';
    return (
      configuredSourceIdFor(item.source.sourceId, sources) ??
      item.source.sourceId
    );
  };
  return conflicts
    .filter((conflict) => conflict.subjectId.startsWith(`${operationId}#`))
    .map((conflict) => {
      const resolution = resolutions.find(
        (candidate) =>
          candidate.claimGroupId === conflict.claimGroupId &&
          candidate.status === 'selected',
      );
      return {
        subject: subjectLabel(
          evidence.get(conflict.evidenceIds[0])?.subject,
          conflict.subjectId,
        ),
        values: conflict.values.map((entry) => ({
          value: entry.value,
          statedBy: [
            ...new Set(
              entry.evidenceIds.flatMap((id) => {
                const item = evidence.get(id);
                return item ? [statedBy(item)] : [];
              }),
            ),
          ].sort(),
        })),
        ...(resolution
          ? {
              selected: {
                value: resolution.selectedValue,
                ruleId: resolution.ruleId,
              },
            }
          : {}),
      };
    });
}

function codeValue(value: JsonValue | undefined): string {
  return value === undefined ? 'no value' : codeSpan(JSON.stringify(value));
}

export function claimConflictLines(conflict: ReviewClaimConflict): string[] {
  return [
    `- **${conflict.subject}**`,
    ...conflict.values.map(
      (entry) =>
        `  - ${codeValue(entry.value)}: ${entry.statedBy.map(singleLine).join(', ') || 'unknown source'}`,
    ),
    ...(conflict.selected
      ? [
          `  - Selected: ${codeValue(conflict.selected.value)} by ${codeSpan(conflict.selected.ruleId)}`,
        ]
      : []),
  ];
}
