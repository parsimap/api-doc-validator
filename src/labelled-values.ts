/**
 * Reads parameter facts that prose states with a label, such as `Default: 20`, `Defaults to 20`,
 * `Allowed values: a, b` or `One of: a, b`. A label counts only at the start of the text or of a
 * clause, so ordinary sentences that happen to contain the words ("Multiple values allowed",
 * "No default value is applied", "Comma separated values: a") state nothing.
 */

export type LabelledFact = 'default' | 'allowedValues';

interface Label {
  /** Words of the label, matched case-insensitively with any whitespace between them. */
  words: string;
  /** Whether `:` or `=` must follow; a phrase such as "defaults to" reads without one. */
  separatorRequired: boolean;
}

const LABELS: Record<LabelledFact, Label[]> = {
  default: [
    { words: 'default value', separatorRequired: true },
    { words: 'default', separatorRequired: true },
    { words: 'defaults to', separatorRequired: false },
    { words: 'default value is', separatorRequired: false },
    { words: 'default is', separatorRequired: false },
  ],
  allowedValues: [
    ...['allowed', 'possible', 'valid', 'accepted', 'supported'].flatMap(
      (adjective) => [
        { words: `${adjective} values`, separatorRequired: true },
        { words: `${adjective} value`, separatorRequired: true },
        { words: `${adjective} values are`, separatorRequired: false },
      ],
    ),
    { words: 'values', separatorRequired: true },
    { words: 'enum', separatorRequired: true },
    { words: 'one of', separatorRequired: false },
    { words: 'must be one of', separatorRequired: false },
  ],
};

/** Start of the text or of a clause, optionally followed by an article. */
const CLAUSE_START = String.raw`(?:^|[.;!?()\n]\s*|\s[-–—]\s*)(?:the\s+)?`;

function labelPattern(fact: LabelledFact): RegExp {
  // Longer labels first, so "default value is" is not read as "default" plus a value.
  const alternatives = [...LABELS[fact]]
    .sort((a, b) => b.words.length - a.words.length)
    .map(
      ({ words, separatorRequired }) =>
        // The label must end on a word boundary: "Defaults today" is not "defaults to" + "day".
        `${words.split(' ').join(String.raw`\s+`)}\\b` +
        (separatorRequired ? String.raw`\s*[:=]` : String.raw`\s*[:=]?`),
    );
  return new RegExp(
    `${CLAUSE_START}(?:${alternatives.join('|')})\\s*([^\\n]*)`,
    'i',
  );
}

const PATTERNS: Record<LabelledFact, RegExp> = {
  default: labelPattern('default'),
  allowedValues: labelPattern('allowedValues'),
};

/** The text after the fact's label, or undefined when the text has no such label. */
export function labelledText(
  text: string | undefined,
  fact: LabelledFact,
): string | undefined {
  return String(text ?? '').match(PATTERNS[fact])?.[1];
}

/** The documented default stated with a label, such as `Default: 20` or `Defaults to "asc"`. */
export function labelledDefault(text: string | undefined): string | undefined {
  const rest = labelledText(text, 'default');
  const value = rest?.match(/^[`"']?([^,;\s`"']+)/)?.[1];
  // Sentence punctuation after the value ("Default: 20.") is not part of it.
  return value?.replace(/(?<=\w)[.)]+$/, '');
}

/** Splits a list of values such as "`a`, `b` or `c`" into simple value tokens. */
export function valueList(text: string | undefined): string[] {
  const out: string[] = [];
  for (const token of String(text ?? '')
    .split(/[;\n]|\.(?:\s|$)/)[0]
    .split(/,|\||\s+or\s+/)) {
    const cleaned = token.trim().replace(/^[`"']|[`"']$/g, '');
    if (/^[\w.-]+$/u.test(cleaned)) out.push(cleaned);
  }
  return out;
}

/** The allowed values stated with a label, such as `Allowed values: a, b` or `One of: a, b`. */
export function labelledAllowedValues(text: string | undefined): string[] {
  const rest = labelledText(text, 'allowedValues');
  return rest === undefined ? [] : valueList(rest);
}
