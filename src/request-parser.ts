import type { JsonValue, RequestInput } from './types.js';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];

function shellSplit(input: string): string[] | null {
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

function validAbsoluteHttpUrl(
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
function templateShellVariables(url: string): string {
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

function appendEncodedPair(url: string, pair: string): string {
  const idx = pair.indexOf('=');
  if (idx < 0) return url;
  const name = pair.slice(0, idx);
  const value = pair.slice(idx + 1);
  const parsed = new URL(url);
  parsed.searchParams.append(name, value);
  return parsed.toString();
}

export interface RequestParseOptions {
  /** Configured API root used to admit otherwise ambiguous method-less examples. */
  apiBaseUrl?: string | null;
}

export function parseCurl(code: string): RequestInput | null {
  if (!/^\s*curl\b/i.test(String(code))) return null;
  const args = shellSplit(code);
  if (!args?.length || args[0].toLowerCase() !== 'curl') return null;

  let method: string | null = null;
  let forceGet = false;
  let url: string | null = null;
  const headers: Record<string, string> = {};
  const data: string[] = [];
  const dataUrlEncoded: string[] = [];
  let malformed = false;

  const takeAttachedOrNext = (
    arg: string,
    longName: string,
    shortName: string | null,
    index: number,
  ): { value: string | undefined; next: number } | null => {
    if (arg.startsWith(`${longName}=`))
      return { value: arg.slice(longName.length + 1), next: index };
    if (arg === longName || arg === shortName)
      return { value: args[index + 1], next: index + 1 };
    return null;
  };

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--get' || arg === '-G') {
      forceGet = true;
      continue;
    }

    const request = takeAttachedOrNext(arg, '--request', '-X', i);
    if (request) {
      method = request.value?.toUpperCase();
      i = request.next;
      continue;
    }

    const explicitUrl = takeAttachedOrNext(arg, '--url', null, i);
    if (explicitUrl) {
      url = explicitUrl.value;
      i = explicitUrl.next;
      continue;
    }

    const header = takeAttachedOrNext(arg, '--header', '-H', i);
    if (header) {
      const idx = String(header.value ?? '').indexOf(':');
      if (idx > 0)
        headers[header.value.slice(0, idx).trim()] = header.value
          .slice(idx + 1)
          .trim();
      else malformed = true;
      i = header.next;
      continue;
    }

    const encoded = takeAttachedOrNext(arg, '--data-urlencode', null, i);
    if (encoded) {
      if (encoded.value != null) dataUrlEncoded.push(encoded.value);
      i = encoded.next;
      continue;
    }

    if (
      /^(?:--data(?:-raw|-binary)?|-d)$/.test(arg) ||
      /^(?:--data(?:-raw|-binary)?)=/.test(arg)
    ) {
      const value = arg.includes('=')
        ? arg.slice(arg.indexOf('=') + 1)
        : args[++i];
      if (value != null) data.push(value);
      continue;
    }

    if (!arg.startsWith('-') && /^https?:\/\//i.test(arg) && !url) url = arg;
  }

  if (malformed || !validAbsoluteHttpUrl(url)) return null;
  url = templateShellVariables(url);
  method =
    method ??
    (forceGet ? 'GET' : data.length || dataUrlEncoded.length ? 'POST' : 'GET');
  if (forceGet) method = 'GET';
  if (!METHODS.includes(method)) return null;

  if (method === 'GET' || method === 'HEAD') {
    for (const pair of [...data, ...dataUrlEncoded])
      url = appendEncodedPair(url, pair);
    return { method, url, headers, source: 'curl' };
  }

  const bodyParts = [...data, ...dataUrlEncoded];
  const body = bodyParts.length ? bodyParts.join('&') : undefined;
  return {
    method,
    url,
    headers,
    ...(body === undefined ? {} : { body }),
    source: 'curl',
  };
}

function httpieUrl(command: string, value: string): string | null {
  const scheme = command.toLowerCase() === 'https' ? 'https' : 'http';
  const candidate = /^https?:\/\//i.test(value)
    ? value
    : /^:\d+(?:\/|$)/.test(value)
      ? `${scheme}://localhost${value}`
      : /^[A-Za-z0-9.-]+(?::\d+)?(?:\/[^\s]*)?$/.test(value)
        ? `${scheme}://${value}`
        : null;
  return validAbsoluteHttpUrl(candidate) ? candidate : null;
}

function applyHttpieItem(
  token: string,
  url: URL,
  headers: Record<string, string>,
  body: Record<string, JsonValue>,
): boolean {
  if (
    token.startsWith('-') ||
    token.startsWith('@') ||
    /^[^:=@\s]+@.+/.test(token) ||
    // `=@`, `:=@`, `==@`, and `:@` read the value from a file in HTTPie.
    /^[^:=\s]+(?:==|:=|=|:)@/.test(token) ||
    /\$\(|\$\{|\$[A-Za-z_]|`/.test(token)
  )
    return false;
  const query = token.match(/^([^:=\s]+)==(.*)$/s);
  if (query) {
    url.searchParams.append(query[1], query[2]);
    return true;
  }
  const rawJson = token.match(/^([^:=\s]+):=(.*)$/s);
  if (rawJson) {
    try {
      body[rawJson[1]] = JSON.parse(rawJson[2]) as JsonValue;
      return true;
    } catch {
      return false;
    }
  }
  const field = token.match(/^([^:=\s]+)=(.*)$/s);
  if (field) {
    body[field[1]] = field[2];
    return true;
  }
  const header = token.match(/^([^:=\s]+):(.*)$/s);
  if (!header) return false;
  headers[header[1]] = header[2];
  return true;
}

/** Conservative HTTPie command subset; unknown or shell-sensitive tokens reject the command. */
export function parseHttpie(code: string): RequestInput | null {
  if (!/^\s*https?\b/i.test(String(code))) return null;
  if (/\$\(|\$\{|\$[A-Za-z_]|`/.test(String(code))) return null;
  const args = shellSplit(code);
  if (!args?.length || !['http', 'https'].includes(args[0].toLowerCase()))
    return null;
  let index = 1;
  let method: string | undefined;
  if (METHODS.includes(String(args[index] ?? '').toUpperCase()))
    method = args[index++].toUpperCase();
  const url = httpieUrl(args[0], args[index++]);
  if (!url) return null;
  const parsedUrl = new URL(url);
  const headers: Record<string, string> = {};
  const body: Record<string, JsonValue> = {};
  for (; index < args.length; index++) {
    const token = args[index];
    if (!applyHttpieItem(token, parsedUrl, headers, body)) return null;
  }
  const hasBody = Object.keys(body).length > 0;
  method ??= hasBody ? 'POST' : 'GET';
  return {
    method,
    url: parsedUrl.toString(),
    headers,
    ...(hasBody ? { body } : {}),
    source: 'httpie',
  };
}

function inferredGet(
  code: string,
  apiBaseUrl: string | null | undefined,
): RequestInput | null {
  const value = String(code).trim();
  if (!apiBaseUrl || !/^(?:https?:\/\/[^\s]+|\/[^\s]+)$/.test(value))
    return null;
  let base: URL;
  let resolved: URL;
  try {
    base = new URL(apiBaseUrl);
    resolved = new URL(value, base);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(resolved.protocol)) return null;
  if (resolved.origin !== base.origin) return null;
  if (value.startsWith('/')) {
    const basePath = base.pathname.endsWith('/')
      ? base.pathname
      : `${base.pathname}/`;
    if (
      basePath !== '/' &&
      resolved.pathname !== base.pathname.replace(/\/$/, '') &&
      !resolved.pathname.startsWith(basePath)
    )
      return null;
  }
  return {
    method: 'GET',
    url: resolved.toString(),
    headers: {},
    source: 'inferred-get',
  };
}

export function parseRequestCode(
  code: string,
  options: RequestParseOptions = {},
): RequestInput | null {
  const curl = parseCurl(code);
  if (curl) return curl;

  const httpie = parseHttpie(code);
  if (httpie) return httpie;

  const direct = String(code).match(
    new RegExp(
      `^\\s*(${METHODS.join('|')})\\s+(https?:\\/\\/[^\\s]+|\\/[^\\s]+)`,
      'i',
    ),
  );
  if (direct)
    return {
      method: direct[1].toUpperCase(),
      url: templateShellVariables(direct[2]),
      headers: {},
      source: 'method-url',
    };

  return inferredGet(code, options.apiBaseUrl);
}

/** Stands in for `$(...)` command output inside the command that uses it. */
const COMMAND_OUTPUT = '$COMMAND_OUTPUT';

/** Index of the `)` closing a `$(` whose contents start at `start`, or -1. */
function substitutionEnd(source: string, start: number): number {
  let depth = 1;
  let quote: string | null = null;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '\\') {
      i++;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i;
  }
  return -1;
}

/** Whether the unquoted character at `i` ends a simple command. */
function isCommandSeparator(source: string, i: number): boolean {
  const ch = source[i];
  if (ch === '\n' || ch === '\r' || ch === ';' || ch === '|') return true;
  if (ch !== '&') return false;
  // A lone `&` inside an unquoted URL query is data, not a background operator.
  const next = source[i + 1];
  return next === '&' || source[i - 1] === '&' || !next || /\s/.test(next);
}

/** Index of the last character of the comment starting at `i`. */
function commentEnd(source: string, i: number): number {
  const newline = source.indexOf('\n', i);
  return newline < 0 ? source.length - 1 : newline - 1;
}

/**
 * Splits a shell snippet into its simple commands at newlines, `;`, `&&`, `||`, `|`, and a
 * trailing `&`, outside quotes. The contents of each `$(...)` are split as well and listed before
 * the command that uses them, in execution order. Comments are dropped. Returns null when quotes
 * or substitutions do not balance.
 */
export function splitShellCommands(input: string): string[] | null {
  const source = String(input).replace(/\\\r?\n/g, ' ');
  const commands: string[] = [];
  let current = '';
  let quote: string | null = null;
  const flush = (): void => {
    const command = current.trim();
    if (command) commands.push(command);
    current = '';
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\' && quote !== "'") {
      current += ch + (source[i + 1] ?? '');
      i++;
    } else if (
      quote !== "'" &&
      source.startsWith('$(', i) &&
      source[i + 2] !== '('
    ) {
      const end = substitutionEnd(source, i + 2);
      const inner =
        end < 0 ? null : splitShellCommands(source.slice(i + 2, end));
      if (!inner) return null;
      commands.push(...inner);
      current += COMMAND_OUTPUT;
      i = end;
    } else if (quote) {
      current += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === '#' && /(?:^|\s)$/.test(current)) {
      i = commentEnd(source, i);
    } else if (isCommandSeparator(source, i)) flush();
    else current += ch;
  }
  if (quote) return null;
  flush();
  return commands;
}

const REQUEST_COMMAND_RE = new RegExp(
  `^(?:curl\\b|https?\\s+\\S|(?:${METHODS.join('|')})\\s+(?:https?:\\/\\/|\\/))`,
  'i',
);

/** A command without its leading `NAME=value` assignments. */
function withoutAssignments(command: string): string {
  return command.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, '');
}

export interface RequestBlockParse {
  /** Every request recognized in the block, in order. */
  requests: RequestInput[];
  /**
   * Zero-based positions, among the block's request commands, of commands that could not be
   * parsed although others in the same block were.
   */
  unparsedCommands: number[];
}

/**
 * Parses every request in a code block. A block with one request command parses as before; a
 * block with several (separate lines, `&&` chains, or a shell workflow that captures one
 * response for the next request) yields one request per command it can read.
 */
export function parseRequestBlock(
  code: string,
  options: RequestParseOptions = {},
): RequestBlockParse {
  const commands = (splitShellCommands(code) ?? [])
    .map(withoutAssignments)
    .filter((command) => REQUEST_COMMAND_RE.test(command));
  if (commands.length <= 1) {
    const request =
      parseRequestCode(code, options) ??
      (commands.length ? parseRequestCode(commands[0], options) : null);
    return { requests: request ? [request] : [], unparsedCommands: [] };
  }
  const requests: RequestInput[] = [];
  const unparsedCommands: number[] = [];
  commands.forEach((command, index) => {
    const request = parseRequestCode(command, options);
    if (request) requests.push(request);
    else unparsedCommands.push(index);
  });
  return {
    requests,
    unparsedCommands: requests.length ? unparsedCommands : [],
  };
}
