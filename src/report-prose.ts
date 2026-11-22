/** A `[start, end)` character range of a report. */
export type TextSpan = readonly [number, number];

/**
 * Report text that remembers which of its characters are fixed wording written by the validator.
 * Trust is carried by position from the moment the text is built, so source-derived text that
 * repeats the same wording elsewhere in a report is never mistaken for it.
 */
export class ReportText {
  constructor(
    readonly text: string,
    readonly trusted: readonly TextSpan[] = [],
  ) {}

  toString(): string {
    return this.text;
  }
}

/**
 * Tags validator-written report wording. The template's literal parts are trusted at their own
 * positions; interpolated values are not, so report redaction still removes every secret in them.
 */
export function prose(
  literals: TemplateStringsArray,
  ...values: Array<string | number | boolean>
): ReportText {
  let text = '';
  const trusted: TextSpan[] = [];
  literals.forEach((literal, index) => {
    if (index > 0) text += String(values[index - 1]);
    if (literal) trusted.push([text.length, text.length + literal.length]);
    text += literal;
  });
  return new ReportText(text, trusted);
}

/** Joins report parts; plain strings are untrusted, and each part keeps its own trusted spans. */
export function joinReport(
  parts: ReadonlyArray<string | ReportText>,
  separator: string,
): ReportText {
  let text = '';
  const trusted: TextSpan[] = [];
  parts.forEach((part, index) => {
    if (index > 0) text += separator;
    if (part instanceof ReportText)
      for (const [start, end] of part.trusted)
        trusted.push([text.length + start, text.length + end]);
    text += String(part);
  });
  return new ReportText(text, trusted);
}
