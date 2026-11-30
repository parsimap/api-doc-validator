/**
 * One shell word, as literal text and with the shell's parameter expansion represented. The shell
 * expands `$NAME` and `${NAME}` outside single quotes, so only those become `{NAME}` templates: a
 * single-quoted `'$top'` stays literal, as the shell would send it.
 */
export interface ShellWord {
  text: string;
  templated: string;
}

const SHELL_VARIABLE =
  /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}|^\$([A-Za-z_][A-Za-z0-9_]*)/;

/** Splits a shell command into words, honouring quotes and backslash escapes. */
export function shellWords(input: string): ShellWord[] | null {
  const source = String(input).replace(/\\\r?\n/g, ' ');
  const out: ShellWord[] = [];
  let word: ShellWord = { text: '', templated: '' };
  let quote: string | null = null;
  let escaped = false;
  const append = (text: string, templated = text): void => {
    word.text += text;
    word.templated += templated;
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (escaped) {
      append(ch);
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (ch === '$' && quote !== "'") {
      const variable = SHELL_VARIABLE.exec(source.slice(i));
      if (variable) {
        append(variable[0], `{${variable[1] ?? variable[2]}}`);
        i += variable[0].length - 1;
        continue;
      }
    }
    if (quote) {
      if (ch === quote) quote = null;
      else append(ch);
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (word.text) out.push(word);
      word = { text: '', templated: '' };
      continue;
    }
    append(ch);
  }
  if (quote || escaped) return null;
  if (word.text) out.push(word);
  return out;
}

/** The literal text of each shell word; see `shellWords`. */
export function shellSplit(input: string): string[] | null {
  return shellWords(input)?.map((word) => word.text) ?? null;
}

export function validAbsoluteHttpUrl(
  value: string | null | undefined,
): value is string {
  if (!value) return false;
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/**
 * Shell variables in a URL's path or query (`$JOB_ID`, `${JOB_ID}`) become template segments
 * (`{JOB_ID}`), so the value is reported as unresolved instead of being sent as literal text.
 */
export function templateShellVariables(url: string): string {
  const match = url.match(/^(https?:\/\/[^/?#]*|)([/?#].*)?$/is);
  if (!match) return url;
  return (
    match[1] +
    (match[2] ?? '').replace(
      /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
      (_, braced?: string, bare?: string) => `{${braced ?? bare}}`,
    )
  );
}
