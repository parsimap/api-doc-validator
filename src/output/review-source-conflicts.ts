import type { JsonValue } from '../types.js';

/** A source conflict as the endpoint review receives it in `openapi-input.json`. */
export interface ReviewSourceConflict {
  parameter?: string;
  id?: string;
  summary?: string;
  documentation?: JsonValue;
  postman?: JsonValue;
  postmanOnly?: JsonValue;
  onlyInDocumentation?: JsonValue;
  onlyInPostman?: JsonValue;
}

/** Inline code for each listed value, or null when there is none to list. */
function codeValues(value: JsonValue | undefined): string | null {
  const values = Array.isArray(value) ? value : value == null ? [] : [value];
  if (!values.length) return null;
  return values
    .map(
      (item) => `\`${typeof item === 'string' ? item : JSON.stringify(item)}\``,
    )
    .join(', ');
}

/** One source conflict with the values that differ, so the summary is never the only detail. */
export function sourceConflictLines(conflict: ReviewSourceConflict): string[] {
  const lines = [
    `- **${conflict.parameter ?? conflict.id}:** ${conflict.summary}`,
  ];
  if (conflict.documentation || conflict.postman) {
    lines.push(
      `  - Documentation: ${JSON.stringify(conflict.documentation ?? [])}`,
    );
    lines.push(`  - Postman: ${JSON.stringify(conflict.postman ?? [])}`);
  }
  const details: Array<[string, JsonValue | undefined]> = [
    ['Values only in Postman', conflict.postmanOnly],
    ['Only in documentation', conflict.onlyInDocumentation],
    ['Only in Postman', conflict.onlyInPostman],
  ];
  for (const [label, value] of details) {
    const listed = codeValues(value);
    if (listed) lines.push(`  - ${label}: ${listed}`);
  }
  return lines;
}
