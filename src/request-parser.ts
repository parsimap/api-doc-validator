import type { JsonValue, RequestInput } from './types.js';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];

/**
 * One shell word, as literal text and with the shell's parameter expansion represented. The shell
 * expands `$NAME` and `${NAME}` outside single quotes, so only those become `{NAME}` templates: a
 * single-quoted `'$top'` stays literal, as the shell would send it.
 */
interface ShellWord {
  text: string;
  templated: string;
}

const SHELL_VARIABLE =
  /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}|^\$([A-Za-z_][A-Za-z0-9_]*)/;

function shellWords(input: string): ShellWord[] | null {
  const source = String(input).replace(/\\\r?\n/g, ' ');
  const out: ShellWord[] = [];
  let word: ShellWord = { text: '', templated: '' };
  let started = false;
  let quote: string | null = null;
  let escaped = false;
  const append = (text: string, templated = text): void => {
    word.text += text;
    word.templated += templated;
    started = true;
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
      started = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started && word.text) out.push(word);
      word = { text: '', templated: '' };
      started = false;
      continue;
    }
    append(ch);
  }
  if (quote || escaped) return null;
  if (word.text) out.push(word);
  return out;
}

function shellSplit(input: string): string[] | null {
  return shellWords(input)?.map((word) => word.text) ?? null;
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
  const words = shellWords(code);
  const args = words?.map((word) => word.text);
  if (!words || !args?.length || args[0].toLowerCase() !== 'curl') return null;

  let method: string | null = null;
  let forceGet = false;
  let url: string | null = null;
  // The URL with the shell's own expansion applied; see `ShellWord`.
  let templatedUrl: string | null = null;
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
      templatedUrl =
        explicitUrl.next === i
          ? words[i].templated.slice('--url='.length)
          : (words[explicitUrl.next]?.templated ?? null);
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

    if (!arg.startsWith('-') && /^https?:\/\//i.test(arg) && !url) {
      url = arg;
      templatedUrl = words[i].templated;
    }
  }

  if (malformed || !validAbsoluteHttpUrl(url)) return null;
  url = templatedUrl ?? url;
  if (!validAbsoluteHttpUrl(url)) return null;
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

/** When a command in a shell sequence runs: always, only after the previous one succeeded, or only after it failed. */
export type CommandCondition = 'always' | 'on-success' | 'on-failure';

export interface ShellCommand {
  command: string;
  condition: CommandCondition;
}

/** The condition the operator at `i` puts on the next command, and how many characters it spans. */
function operatorCondition(
  source: string,
  i: number,
): { condition: CommandCondition; length: number } {
  if (source.startsWith('||', i)) return { condition: 'on-failure', length: 2 };
  if (source.startsWith('&&', i)) return { condition: 'on-success', length: 2 };
  return { condition: 'always', length: 1 };
}

/**
 * Splits a shell snippet into its simple commands at newlines, `;`, `&&`, `||`, `|`, and a trailing
 * `&`, outside quotes, and records when each runs: after `&&` only on success, after `||` only on
 * failure, otherwise always. The contents of each `$(...)` are split as well and listed before the
 * command that uses them, in execution order, under that command's condition. Comments are dropped.
 * Returns null when quotes or substitutions do not balance.
 */
export function shellCommandSequence(input: string): ShellCommand[] | null {
  const source = String(input).replace(/\\\r?\n/g, ' ');
  const commands: ShellCommand[] = [];
  let current = '';
  let condition: CommandCondition = 'always';
  let quote: string | null = null;
  const flush = (): void => {
    const command = current.trim();
    if (command) commands.push({ command, condition });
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
        end < 0 ? null : shellCommandSequence(source.slice(i + 2, end));
      if (!inner) return null;
      commands.push(
        ...inner.map((entry) => ({
          command: entry.command,
          condition: condition === 'always' ? entry.condition : condition,
        })),
      );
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
    } else if (isCommandSeparator(source, i)) {
      const hadCommand = Boolean(current.trim());
      flush();
      const operator = operatorCondition(source, i);
      // A condition applies to the command after the operator; a bare separator resets it.
      if (hadCommand || operator.length === 2) condition = operator.condition;
      i += operator.length - 1;
    } else current += ch;
  }
  if (quote) return null;
  flush();
  return commands;
}

/** The simple commands of a shell snippet, in order; see `shellCommandSequence`. */
export function splitShellCommands(input: string): string[] | null {
  return shellCommandSequence(input)?.map((entry) => entry.command) ?? null;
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
  /**
   * Zero-based positions, among the block's request commands, of commands that run only when an
   * earlier command fails (after `||`). They are a fallback, not a request the documentation
   * expects to succeed, so they are not executable examples until their condition can be
   * represented.
   */
  conditionalCommands: number[];
}

/**
 * Parses every request in a code block. A block with one request command parses as before; a
 * block with several (separate lines, `&&` chains, or a shell workflow that captures one
 * response for the next request) yields one request per command it can read. A command that runs
 * only after another fails is reported in `conditionalCommands` instead.
 */
export function parseRequestBlock(
  code: string,
  options: RequestParseOptions = {},
): RequestBlockParse {
  const commands = (shellCommandSequence(code) ?? [])
    .map((entry) => ({ ...entry, command: withoutAssignments(entry.command) }))
    .filter((entry) => REQUEST_COMMAND_RE.test(entry.command));
  const conditionalCommands = commands.flatMap((entry, index) =>
    entry.condition === 'on-failure' ? [index] : [],
  );
  if (commands.length <= 1) {
    if (conditionalCommands.length)
      return { requests: [], unparsedCommands: [], conditionalCommands };
    const request =
      parseRequestCode(code, options) ??
      (commands.length ? parseRequestCode(commands[0].command, options) : null);
    return {
      requests: request ? [request] : [],
      unparsedCommands: [],
      conditionalCommands,
    };
  }
  const requests: RequestInput[] = [];
  const unparsedCommands: number[] = [];
  commands.forEach((entry, index) => {
    if (entry.condition === 'on-failure') return;
    const request = parseRequestCode(entry.command, options);
    if (request) requests.push(request);
    else unparsedCommands.push(index);
  });
  return {
    requests,
    unparsedCommands: requests.length ? unparsedCommands : [],
    conditionalCommands,
  };
}
