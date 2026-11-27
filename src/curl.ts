import type { RequestInput } from './types.js';
import {
  type ShellWord,
  shellWords,
  validAbsoluteHttpUrl,
} from './shell-words.js';

/**
 * A conservative model of curl's command line. Options are looked up in one table, so a short
 * option accepts its value attached (`-XDELETE`, `-H'Accept: json'`) or as the next word, and
 * boolean short options may be grouped (`-sSL`). An option missing from the table makes the
 * whole command unparsed rather than being skipped, because skipping it could change the
 * request's method or body.
 */

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];

interface CurlState {
  method?: string;
  forceGet: boolean;
  head: boolean;
  url?: string;
  /** The URL with the shell's own expansion applied; see `ShellWord`. */
  templatedUrl?: string;
  headers: Record<string, string>;
  data: string[];
  json: string[];
  form: boolean;
  malformed: boolean;
}

interface CurlOption {
  long: string[];
  short?: string;
  /** Whether the option consumes a value. */
  value: boolean;
  /** Effect on the request; options without one are accepted and ignored. */
  apply?: (state: CurlState, value: string) => void;
}

function setHeader(state: CurlState, raw: string): void {
  const idx = raw.indexOf(':');
  if (idx <= 0) {
    state.malformed = true;
    return;
  }
  state.headers[raw.slice(0, idx).trim()] = raw.slice(idx + 1).trim();
}

const pushData = (state: CurlState, value: string): void => {
  state.data.push(value);
};

/** `application/x-www-form-urlencoded` encoding, as curl applies it to `--data-urlencode`. */
const formEncode = (value: string): string =>
  new URLSearchParams([['', value]]).toString().slice(1);

/**
 * `--data-urlencode` forms: `content` and `=content` encode the content, `name=content` encodes
 * only the content. `@file` and `name@file` read a local file, which an example cannot supply, so
 * they leave the command unparsed.
 */
function pushUrlEncoded(state: CurlState, value: string): void {
  const separator = value.search(/[=@]/);
  if (separator >= 0 && value[separator] === '@') {
    state.malformed = true;
    return;
  }
  if (separator < 0) {
    state.data.push(formEncode(value));
    return;
  }
  const name = value.slice(0, separator);
  const content = formEncode(value.slice(separator + 1));
  state.data.push(name ? `${name}=${content}` : content);
}

const OPTIONS: CurlOption[] = [
  {
    long: ['request'],
    short: 'X',
    value: true,
    apply: (s, v) => {
      s.method = v.toUpperCase();
    },
  },
  {
    long: ['url'],
    value: true,
    apply: (s, v) => {
      s.url = v;
    },
  },
  { long: ['header'], short: 'H', value: true, apply: setHeader },
  {
    long: ['data', 'data-raw', 'data-binary', 'data-ascii'],
    short: 'd',
    value: true,
    apply: pushData,
  },
  {
    long: ['data-urlencode'],
    value: true,
    apply: pushUrlEncoded,
  },
  {
    long: ['json'],
    value: true,
    apply: (s, v) => {
      s.json.push(v);
    },
  },
  {
    long: ['form', 'form-string'],
    short: 'F',
    value: true,
    apply: (s) => {
      s.form = true;
    },
  },
  {
    long: ['get'],
    short: 'G',
    value: false,
    apply: (s) => {
      s.forceGet = true;
    },
  },
  {
    long: ['head'],
    short: 'I',
    value: false,
    apply: (s) => {
      s.head = true;
    },
  },
  {
    long: ['user-agent'],
    short: 'A',
    value: true,
    apply: (s, v) => setHeader(s, `User-Agent: ${v}`),
  },
  {
    long: ['referer'],
    short: 'e',
    value: true,
    apply: (s, v) => setHeader(s, `Referer: ${v}`),
  },
  {
    long: ['cookie'],
    short: 'b',
    value: true,
    // Without `=` the value names a cookie file, which is not request data.
    apply: (s, v) => {
      if (v.includes('=')) setHeader(s, `Cookie: ${v}`);
    },
  },
  {
    long: ['oauth2-bearer'],
    value: true,
    apply: (s, v) => setHeader(s, `Authorization: Bearer ${v}`),
  },
  // Options that do not change the documented request. Credentials given with `-u` are
  // ignored, as before; the configured authentication supplies them at run time.
  ...[
    ['output', 'o'],
    ['user', 'u'],
    ['cookie-jar', 'c'],
    ['max-time', 'm'],
    ['proxy', 'x'],
    ['proxy-user', 'U'],
    ['write-out', 'w'],
    ['cert', 'E'],
    ['connect-timeout'],
    ['retry'],
    ['retry-delay'],
    ['retry-max-time'],
    ['cacert'],
    ['capath'],
    ['key'],
    ['resolve'],
    ['limit-rate'],
    ['max-redirs'],
    ['stderr'],
    ['trace'],
    ['trace-ascii'],
    ['dump-header', 'D'],
  ].map(([long, short]): CurlOption => ({ long: [long], short, value: true })),
  ...[
    ['silent', 's'],
    ['show-error', 'S'],
    ['location', 'L'],
    ['verbose', 'v'],
    ['insecure', 'k'],
    ['include', 'i'],
    ['fail', 'f'],
    ['no-buffer', 'N'],
    ['globoff', 'g'],
    ['remote-name', 'O'],
    ['remote-header-name', 'J'],
    ['progress-bar', '#'],
    ['http1.0', '0'],
    ['ipv4', '4'],
    ['ipv6', '6'],
    ['fail-with-body'],
    ['compressed'],
    ['location-trusted'],
    ['no-progress-meter'],
    ['http1.1'],
    ['http2'],
    ['http2-prior-knowledge'],
    ['http3'],
    ['raw'],
    ['tr-encoding'],
    ['no-keepalive'],
  ].map(([long, short]): CurlOption => ({ long: [long], short, value: false })),
];

const BY_LONG = new Map(
  OPTIONS.flatMap((option) => option.long.map((name) => [name, option])),
);
const BY_SHORT = new Map(
  OPTIONS.filter((option) => option.short).map((option) => [
    option.short,
    option,
  ]),
);

/**
 * Applies the option word at `args[index]` and returns the index of the last word it used, or
 * null when the option is unknown or lacks its value.
 */
function applyLongOption(
  state: CurlState,
  args: string[],
  index: number,
): number | null {
  const word = args[index].slice(2);
  const eq = word.indexOf('=');
  const option = BY_LONG.get(eq < 0 ? word : word.slice(0, eq));
  if (!option) return null;
  if (!option.value) {
    if (eq >= 0) return null;
    option.apply?.(state, '');
    return index;
  }
  const value = eq < 0 ? args[index + 1] : word.slice(eq + 1);
  if (value == null) return null;
  option.apply?.(state, value);
  return eq < 0 ? index + 1 : index;
}

/** Applies a group of short options such as `-sS`, `-XDELETE` or `-H 'A: b'`. */
function applyShortOptions(
  state: CurlState,
  args: string[],
  index: number,
): number | null {
  const word = args[index];
  for (let j = 1; j < word.length; j++) {
    const option = BY_SHORT.get(word[j]);
    if (!option) return null;
    if (!option.value) {
      option.apply?.(state, '');
      continue;
    }
    const attached = word.slice(j + 1);
    const value = attached || args[index + 1];
    if (value == null) return null;
    option.apply?.(state, value);
    return attached ? index : index + 1;
  }
  return index;
}

function readArguments(words: ShellWord[]): CurlState | null {
  const args = words.map((word) => word.text);
  const state: CurlState = {
    forceGet: false,
    head: false,
    headers: {},
    data: [],
    json: [],
    form: false,
    malformed: false,
  };
  let optionsEnded = false;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (!optionsEnded && arg === '--') {
      optionsEnded = true;
      continue;
    }
    if (!optionsEnded && arg.length > 1 && arg.startsWith('-')) {
      const urlBefore = state.url;
      const next = arg.startsWith('--')
        ? applyLongOption(state, args, i)
        : applyShortOptions(state, args, i);
      if (next == null) return null;
      // `--url value` or `--url=value`: take the templated form of the word that held the value.
      if (state.url !== urlBefore) {
        const templated = words[next].templated;
        state.templatedUrl =
          next === i ? templated.slice(templated.indexOf('=') + 1) : templated;
      }
      i = next;
      continue;
    }
    if (/^https?:\/\//i.test(arg) && !state.url) {
      state.url = arg;
      state.templatedUrl = words[i].templated;
    }
  }
  return state.malformed ? null : state;
}

/** `-X` decides the method; `-G` only moves data into the query, so it implies `GET` otherwise. */
function resolvedMethod(state: CurlState): string {
  if (state.method) return state.method;
  if (state.head) return 'HEAD';
  if (state.forceGet) return 'GET';
  const hasBody = state.data.length || state.json.length || state.form;
  return hasBody ? 'POST' : 'GET';
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  return Object.keys(headers).some(
    (key) => key.toLowerCase() === name.toLowerCase(),
  );
}

/** Appends data parts to the query in command-line order, as curl does with `-G`. */
function withQueryData(url: string, parts: string[]): string {
  if (!parts.length) return url;
  const parsed = new URL(url);
  const existing = parsed.search.slice(1);
  parsed.search = [existing, ...parts].filter(Boolean).join('&');
  return parsed.toString();
}

/**
 * curl selects one request mode per command: `-I` (HEAD), a data body (`-d`, `--data-urlencode`),
 * a JSON body (`--json`) or a multipart form (`-F`). It refuses a command that selects two, so such
 * an example documents no request. `-G` turns data into query parameters, so data with `-G` selects
 * no body mode, but JSON and form bodies cannot be moved into the query.
 */
function conflictingModes(state: CurlState): boolean {
  const modes = [
    state.head,
    state.data.length > 0 && !state.forceGet,
    state.json.length > 0,
    state.form,
  ];
  if (modes.filter(Boolean).length > 1) return true;
  return state.forceGet && (state.json.length > 0 || state.form);
}

export function parseCurl(code: string): RequestInput | null {
  if (!/^\s*curl\b/i.test(String(code))) return null;
  const words = shellWords(code);
  if (!words?.length || words[0].text.toLowerCase() !== 'curl') return null;
  const state = readArguments(words);
  if (!state || conflictingModes(state) || !validAbsoluteHttpUrl(state.url))
    return null;
  let url = state.templatedUrl ?? state.url;
  if (!validAbsoluteHttpUrl(url)) return null;
  const method = resolvedMethod(state);
  if (!METHODS.includes(method)) return null;
  const { headers } = state;

  // With `-G`, or for a method without a body, data goes into the query in its original order.
  if (state.forceGet || method === 'GET' || method === 'HEAD') {
    url = withQueryData(url, state.data);
    return { method, url, headers, source: 'curl' };
  }

  if (state.json.length) {
    if (!hasHeader(headers, 'content-type'))
      headers['Content-Type'] = 'application/json';
    if (!hasHeader(headers, 'accept')) headers.Accept = 'application/json';
  }
  // A multipart `-F` body is not reproduced: it can name local files, and the request model
  // has no multipart representation. The method and URL are still those the example documents.
  const body = state.json.length
    ? state.json.join('')
    : state.data.join('&') || undefined;
  return {
    method,
    url,
    headers,
    ...(body === undefined ? {} : { body }),
    source: 'curl',
  };
}
