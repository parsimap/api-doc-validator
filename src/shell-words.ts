/** Splits a shell command into words, honouring quotes and backslash escapes. */
export function shellSplit(input: string): string[] | null {
  const source = String(input).replace(/\\\r?\n/g, ' ');
  const out: string[] = [];
  let token = '';
  let quote: string | null = null;
  let escaped = false;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (escaped) {
      token += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else token += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (token) {
        out.push(token);
        token = '';
      }
      continue;
    }
    token += ch;
  }
  if (quote || escaped) return null;
  if (token) out.push(token);
  return out;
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
