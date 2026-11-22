/**
 * Fixed wording that the validator itself writes into Markdown reports. Only the literal parts of a
 * `prose` template are registered; interpolated values are never trusted.
 */
const vocabulary = new Set<string>();

/**
 * Tags validator-written report text. Its literal parts become report vocabulary, which report
 * redaction keeps when a short secret happens to fall inside one (`test` in `untested`). Values
 * interpolated into the template stay subject to full redaction.
 */
export function prose(
  literals: TemplateStringsArray,
  ...values: Array<string | number | boolean>
): string {
  for (const literal of literals)
    if (/[A-Za-z]{2}/.test(literal)) vocabulary.add(literal);
  return literals.reduce(
    (text, literal, index) => `${text}${String(values[index - 1])}${literal}`,
  );
}

/** Spans of `text` that are exactly a registered piece of report vocabulary. */
export function reportVocabularySpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const literal of vocabulary) {
    for (
      let start = text.indexOf(literal);
      start >= 0;
      start = text.indexOf(literal, start + 1)
    )
      spans.push([start, start + literal.length]);
  }
  return spans;
}
