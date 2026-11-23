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

/** Text on one line: a value with line breaks must not start new Markdown blocks. */
export function singleLine(text: string): string {
  return text.replace(/\r\n?|\n/g, ' ');
}

/**
 * A Markdown code span that holds `text` literally: the fence is longer than any backtick run
 * inside, and padded when the text starts or ends with a backtick.
 */
export function codeSpan(text: string): string {
  const content = singleLine(text);
  const longestRun = Math.max(
    0,
    ...(content.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = '`'.repeat(longestRun + 1);
  const padded = /^`|`$/.test(content) ? ` ${content} ` : content;
  return `${fence}${padded}${fence}`;
}

/** Inline code for each listed value, or null when there is none to list. */
function codeValues(value: JsonValue | undefined): string | null {
  const values = Array.isArray(value)
    ? value
    : value === undefined
      ? []
      : [value];
  if (!values.length) return null;
  return values
    .map((item) =>
      // An empty string has no visible code span, so it is shown as `""`.
      codeSpan(
        typeof item === 'string' && item !== '' ? item : JSON.stringify(item),
      ),
    )
    .join(', ');
}

/** One source conflict with the values that differ, so the summary is never the only detail. */
export function sourceConflictLines(conflict: ReviewSourceConflict): string[] {
  const lines = [
    `- **${singleLine(String(conflict.parameter ?? conflict.id))}:** ${singleLine(String(conflict.summary))}`,
  ];
  // `false`, `0`, and `''` are values a source stated, so only an absent value is skipped.
  if (conflict.documentation !== undefined || conflict.postman !== undefined) {
    lines.push(
      `  - Documentation: ${codeSpan(JSON.stringify(conflict.documentation ?? []))}`,
    );
    lines.push(
      `  - Postman: ${codeSpan(JSON.stringify(conflict.postman ?? []))}`,
    );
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
