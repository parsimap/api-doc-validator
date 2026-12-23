/** Always ends a value: a query separator, whitespace, or the start of an HTML tag. */
const HARD_BOUNDARY = /[&#;]|\s|<(?=(?:\/?[A-Za-z]|!)[^<>]*>)/;
/** Openers that can enclose a URL, with their closers. */
const ENCLOSURES: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  '`': '`',
  '(': ')',
  '[': ']',
  '<': '>',
};
const CLOSING_BRACKETS: Readonly<Record<string, string>> = {
  ')': '(',
  ']': '[',
  '}': '{',
  '>': '<',
};
const TRAILING_PUNCTUATION = /[.,:!?*_~'"`\\]/;

/** The character that directly encloses the URL containing `index`, and whether it is escaped. */
function enclosureAt(
  text: string,
  index: number,
): { closer: string; escaped: boolean; htmlAttribute: boolean } | undefined {
  let i = index - 1;
  while (i >= 0 && !/[\s"'`(<[]/.test(text[i])) i -= 1;
  const closer = i >= 0 ? ENCLOSURES[text[i]] : undefined;
  if (!closer) return undefined;
  const tagStart = text.lastIndexOf('<', i);
  const htmlAttribute =
    (closer === '"' || closer === "'") &&
    tagStart > text.lastIndexOf('>', i) &&
    /^<[A-Za-z][^<>]*\s[\w:-]+\s*=\s*$/.test(text.slice(tagStart, i));
  return { closer, escaped: text[i - 1] === '\\', htmlAttribute };
}

/** Punctuation and outer closers may follow the URL before the next hard boundary. */
const ENCLOSURE_TAIL = /^[.,:!?)\]}>"'`]*$/;
const NEXT_JSON_PROPERTY = /^,\s*\\?"(?:[^"\\]|\\.)*?\\?"\s*:/;

/**
 * The index of the closer that ends an enclosure, counting nested brackets, or -1. A closer
 * counts only when followed by closing syntax or sentence punctuation at a hard boundary.
 */
function enclosureEnd(
  text: string,
  start: number,
  limit: number,
  enclosure: NonNullable<ReturnType<typeof enclosureAt>>,
): number {
  const opener = CLOSING_BRACKETS[enclosure.closer];
  let depth = 0;
  for (let i = start; i < limit; i++) {
    if (opener && text[i] === opener) depth += 1;
    else if (text[i] === enclosure.closer) {
      if (depth > 0) depth -= 1;
      else if (
        ENCLOSURE_TAIL.test(text.slice(i + 1, limit)) ||
        (enclosure.htmlAttribute && /^\/?>/.test(text.slice(i + 1))) ||
        (enclosure.closer === '"' && NEXT_JSON_PROPERTY.test(text.slice(i + 1)))
      )
        return enclosure.escaped && text[i - 1] === '\\' ? i - 1 : i;
    }
  }
  return -1;
}

/** Drops trailing sentence punctuation and closing brackets that the value does not open. */
function trimTrailing(text: string, start: number, end: number): number {
  let trimmed = end;
  while (trimmed > start) {
    const last = text[trimmed - 1];
    const opener = CLOSING_BRACKETS[last];
    const value = text.slice(start, trimmed);
    const unbalanced =
      opener !== undefined &&
      value.split(opener).length < value.split(last).length;
    if (!TRAILING_PUNCTUATION.test(last) && !unbalanced) break;
    trimmed -= 1;
  }
  return trimmed;
}

/**
 * The end of a credential value embedded in prose or markup, by one rule: a value ends where the
 * syntax around it closes. Query separators, whitespace and HTML tags always end it. A URL directly
 * enclosed by a quote, parenthesis, bracket, angle bracket or backtick ends at the matching closer.
 * Otherwise, as autolinkers do, trailing sentence punctuation and closing brackets that the value
 * does not open itself are not part of it. Encoded punctuation is never a boundary, and punctuation
 * followed by more value text stays in the value.
 */
function credentialAssignmentEnd(value: string, start: number): number {
  const hard = value.slice(start).search(HARD_BOUNDARY);
  const limit = hard < 0 ? value.length : start + hard;
  const enclosure = enclosureAt(value, start);
  const closed = enclosure ? enclosureEnd(value, start, limit, enclosure) : -1;
  return closed >= 0 ? closed : trimTrailing(value, start, limit);
}

export function redactCredentialAssignments(
  value: string,
  isSensitiveName: (name: string) => boolean,
): string {
  const text = String(value);
  const assignment = /(^|[?&;])([^=?&;#\s]+)=/gm;
  let output = '';
  let cursor = 0;
  for (
    let match = assignment.exec(text);
    match;
    match = assignment.exec(text)
  ) {
    const start = match.index + match[0].length;
    const end = credentialAssignmentEnd(text, start);
    output += text.slice(cursor, match.index);
    output += isSensitiveName(match[2])
      ? `${match[1]}${match[2]}=%5BREDACTED%5D`
      : text.slice(match.index, end);
    cursor = end;
    assignment.lastIndex = end;
  }
  return output + text.slice(cursor);
}
