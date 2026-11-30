import type { TextSpan } from './report-prose.js';
import type { OptionalScalar, ValidatorConfig } from './types.js';
import { CREDENTIAL_FIELDS } from './core/credential-fields.js';

const SENSITIVE_KEY =
  /(authorization|api[-_]?key|token|secret|password|cookie|session|referer)/i;
/**
 * Whole names (query parameters, headers, named parameter records) that carry credential material
 * but are too short or too common to match as substrings of every key: signed-URL signatures and
 * credentials (`sig`, `X-Amz-Signature`, `X-Goog-Credential`), vendor auth headers (`X-Auth-Key`),
 * and private keys. A whole-name match cannot hit validator metadata keys such as `credentialLocations`.
 */
// Stryker disable next-line Regex: separator variants of api-key and access-token are also matched by SENSITIVE_KEY, which sensitiveName always checks first.
const SENSITIVE_PARAMETER_NAME =
  /^(?:key|api[-_]?key|access[-_]?token|token|authorization|auth|sig|signature|credentials?|private[-_]?key|passwd|pwd|x-auth(?:-[\w-]+)?|[\w-]+[-_](?:signature|credential))$/i;
const NON_CREDENTIAL_HEADER =
  /^(?:accept|content-type|content-length|user-agent)$/i;
const JWTISH =
  /\beyJ[a-zA-Z0-9_-]{5,}\.[a-zA-Z0-9_-]{5,}\.[a-zA-Z0-9_-]{5,}\b/g;
const BEARER = /\bBearer\s+[^\s,;]+/gi;
const CREDENTIAL_PLACEHOLDER =
  /^(?:YOUR[_ -]?(?:API[_ -]?)?(?:KEY|TOKEN)|{{[^}]+}}|\$\{[^}]+}|<[^>]*(?:token|key|credential)[^>]*>)$/i;
const REDACTED = '[REDACTED]';
/**
 * A known secret at least this long is replaced wherever it appears: a match that long is never a coincidence.
 * A shorter one is replaced throughout captured content and free text, but not inside validator-generated
 * tokens such as timestamps, identifiers, and artifact references, where a match like `7` is coincidental.
 */
const SHORT_SECRET_LENGTH = 6;
/** Fields that hold captured request, response, or example data rather than validator metadata. */
const CONTENT_KEY =
  /^(?:json|body|bodyText|headers|responseHeaders|query|example|examples|sample|samples|sampleRequests|sampleResponses|requestExamples|responseExamples|default|currentValue|value|values|data|payload|actual|expected)$|(?:Values|Literals|Statuses)$/;
// These artifact arrays wrap captured values alongside validator-owned evidence references.
const EVIDENCE_WRAPPER_KEY =
  /^(?:values|requestExamples|responseExamples|examples)$/;
/**
 * Shapes of validator metadata: timestamps, run IDs, content hashes, hashed IDs, versions, operation IDs,
 * artifact paths, kinds, slugs, enum values, and diagnostic codes. A shape alone proves nothing (an API can
 * return a timestamp), so these apply only outside captured content.
 */
const METADATA_TOKENS = [
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^(?:sha256:)?[0-9a-f]{64}$/,
  /^[a-z][a-z-]*:[0-9a-f]{12,}$/,
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/,
  /^operation:[a-z]+:\/[^\s?#]*$/,
  /^(?![./])(?!.*\.\.)[\p{L}\p{N}._{}/-]+\.(?:json|md|ya?ml|html)$/u,
  /^[a-z][a-z0-9]*(?:[-_/][a-z0-9]+)*$/,
  /^[A-Z][A-Z0-9_]*$/,
];
const POINTER_KEY = /^(?:pointer|source|evidence|documentationUrl)$/;
const POINTER = /^(?![a-z][a-z0-9+.-]*:\/\/)[\w.~{}:/#+-]+$/i;
/** URLs the validator builds or admits from configuration: requests, same-origin redirects, configured and crawled locations. */
const TRUSTED_URL_KEY =
  /^(?:url|finalUrl|locator|environment|apiBaseUrl|docsRoot|documentationUrl|location)$/;
const TRUSTED_URL_PREFIX =
  /^([a-z][a-z0-9+.-]*:\/\/)([^/?#\s@]*@)?([^/?#\s]*)/i;
const MARKERS = /\[REDACTED(?:_JWT)?\]|%5BREDACTED%5D/gi;
const REPORT_LINK_TARGET =
  /(?<=\]\()(?![a-z][a-z0-9+.-]*:)[^)\s?#]+\.(?:json|md)(?=\))/gi;

/**
 * Where text comes from decides which spans a short secret may skip:
 * - `content`: captured or API-controlled text; only earlier redaction markers are kept.
 * - `trusted-url`: a URL the validator built or admitted; its scheme and host are kept, never its user
 *   information, path, query, or fragment.
 * - `report`: validator-written Markdown; relative links to package artifacts are kept, and so is a
 *   short secret that lies wholly inside fixed report wording tagged with `prose`, such as `test` in
 *   `untested`. Trust is positional (see `ReportText`): equal text elsewhere, and values
 *   interpolated into reports, are not report wording and lose every secret.
 */
export type RedactionContext = 'content' | 'trusted-url' | 'report';

/** Whether a value is a documented stand-in for a credential, such as `YOUR_API_KEY` or `{{apiKey}}`. */
export function isCredentialPlaceholder(value: string): boolean {
  return CREDENTIAL_PLACEHOLDER.test(value.trim());
}

function sensitiveName(value: OptionalScalar): boolean {
  // Stryker disable next-line StringLiteral,Regex: a plus or a space never forms a sensitive name on its own, so form-decoding changes no outcome.
  let name = String(value ?? '').replace(/\+/g, ' ');
  try {
    name = decodeURIComponent(name);
  } catch {
    /* keep raw */
  }
  return SENSITIVE_KEY.test(name) || SENSITIVE_PARAMETER_NAME.test(name);
}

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

function redactCredentialAssignments(value: string): string {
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
    output += sensitiveName(match[2])
      ? `${match[1]}${match[2]}=%5BREDACTED%5D`
      : text.slice(match.index, end);
    cursor = end;
    assignment.lastIndex = end;
  }
  return output + text.slice(cursor);
}

/**
 * Secrets known for the run: configured credentials, plugin secrets, and credentials acquired at runtime.
 * Every configured static header and query value is a credential at any length; only headers that never
 * carry one (such as `Accept`) are left out.
 */
export function collectSecrets(
  config: Pick<ValidatorConfig, 'auth'> &
    Partial<Pick<ValidatorConfig, 'plugins' | 'runtimeSecrets'>>,
): string[] {
  const secrets = new Set<string>();
  const addKnown = (value: unknown): void => {
    if (typeof value === 'string' && value && !value.includes('${'))
      secrets.add(value);
  };
  const collectAuthentication = (auth: typeof config.auth): void => {
    for (const [name, value] of Object.entries(auth?.headers ?? {})) {
      if (NON_CREDENTIAL_HEADER.test(name)) continue;
      addKnown(value);
      // Stryker disable next-line Regex: the scheme token is the first match and the greedy tail always reaches the end, so the anchors are redundant.
      if (sensitiveName(name) && typeof value === 'string')
        addKnown(value.match(/^\S+\s+(.+)$/)?.[1]);
    }
    for (const value of Object.values(auth?.query ?? {})) addKnown(value);
    for (const field of CREDENTIAL_FIELDS) addKnown(auth?.[field]);
  };
  collectAuthentication(config.auth);
  for (const source of Object.values(config.auth?.securitySchemes ?? {}))
    if (source !== 'configured' && !('plugin' in source))
      collectAuthentication({
        ...source,
        headers: source.headers ?? {},
        query: source.query ?? {},
      });
  // Declared plugin secrets and acquired credentials are also known credentials. A plugin
  // provider's header value such as `Bearer <token>` is also known by its token alone.
  // Stryker disable next-line ArrayDeclaration: a placeholder plugin entry has no secrets property, so it contributes nothing.
  const known = [
    ...(config.plugins ?? []).flatMap((plugin) =>
      Object.values(plugin.secrets ?? {}),
    ),
    ...(config.runtimeSecrets ?? []),
  ];
  for (const value of known) {
    addKnown(value);
    if (typeof value === 'string') addKnown(value.match(/^\S+\s+(.+)$/)?.[1]);
  }
  return [...secrets].sort((a, b) => b.length - a.length);
}

/** `\uXXXX` escapes for every character outside ASCII, as ASCII-only JSON encoders write them. */
function asciiEscaped(text: string): string {
  return text.replace(
    /[\u007f-￿]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/**
 * The secret as written, as URL serialization writes it (path, component, and form encoding), and as
 * JSON encoders write it inside a string: escaped quotes and backslashes, optionally with `\/` slashes
 * and `\uXXXX` non-ASCII characters. Text that is not parseable JSON, such as a truncated body, keeps
 * those escapes, so each one is matched directly.
 */
function secretForms(secret: string): string[] {
  const json = JSON.stringify(secret).slice(1, -1);
  const forms = new Set([
    secret,
    json,
    json.replaceAll('/', '\\/'),
    asciiEscaped(json),
    asciiEscaped(json).replaceAll('/', '\\/'),
  ]);
  try {
    for (const encoded of [
      encodeURIComponent(secret),
      encodeURI(secret),
      new URLSearchParams({ v: secret }).toString().slice(2),
    ])
      forms.add(encoded);
  } catch {
    /* a lone surrogate has no URL encoding */
  }
  return [...forms];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function anyCaseHex(digits: string): string {
  return [...digits]
    .map((digit) =>
      /[a-f]/i.test(digit)
        ? `[${digit.toLowerCase()}${digit.toUpperCase()}]`
        : digit,
    )
    .join('');
}

/** A form's pattern; percent-escape and `\u` escape hex digits match in any case, so `%2b` and `%2B` mix freely. */
function formPattern(form: string): string {
  return (
    escapeRegExp(form)
      .replace(
        /%([0-9A-F]{2})/gi,
        (_escape, hex: string) => `%${anyCaseHex(hex)}`,
      )
      // Only the hex digits vary in case; the `u` of a JSON escape is always lower case.
      .replace(
        /\\\\u([0-9a-fA-F]{4})/g,
        (_escape, hex: string) => `\\\\u${anyCaseHex(hex)}`,
      )
  );
}

interface SecretMatcher {
  /** A whole value that is one form of a secret. */
  exact?: RegExp;
  all?: RegExp;
  long?: RegExp;
}

const matchers = new WeakMap<readonly string[], SecretMatcher>();

/** One alternation, longest form first, so a single pass never rewrites a marker an earlier secret inserted. */
function alternation(forms: string[]): string | undefined {
  const unique = [...new Set(forms)].sort((a, b) => b.length - a.length);
  return unique.length ? unique.map(formPattern).join('|') : undefined;
}

function secretMatcher(secrets: readonly string[]): SecretMatcher {
  let matcher = matchers.get(secrets);
  // Stryker disable next-line ConditionalExpression: rebuilding the cached matcher yields the same patterns.
  if (!matcher) {
    const known = secrets.filter(Boolean);
    const all = alternation(known.flatMap(secretForms));
    const long = alternation(
      known
        .filter((secret) => secret.length >= SHORT_SECRET_LENGTH)
        .flatMap(secretForms),
    );
    matcher = {
      exact: all ? new RegExp(`^(?:${all})$`) : undefined,
      all: all ? new RegExp(all, 'g') : undefined,
      long: long ? new RegExp(long, 'g') : undefined,
    };
    // Stryker disable next-line CallExpression: skipping the cache only rebuilds identical patterns.
    matchers.set(secrets, matcher);
  }
  return matcher;
}

function protectedSpans(text: string, context: RedactionContext): number[][] {
  const spans = [...text.matchAll(MARKERS)].map((match) => [
    match.index,
    match.index + match[0].length,
  ]);
  if (context === 'trusted-url') {
    const prefix = TRUSTED_URL_PREFIX.exec(text);
    if (prefix) {
      const hostStart = prefix[1].length + (prefix[2]?.length ?? 0);
      spans.push(
        [0, prefix[1].length],
        [hostStart, hostStart + prefix[3].length],
      );
    }
  }
  if (context === 'report')
    spans.push(
      ...[...text.matchAll(REPORT_LINK_TARGET)].map((match) => [
        match.index,
        match.index + match[0].length,
      ]),
    );
  return spans;
}

/**
 * Replaces every match of `pattern` and moves the trusted spans with the text. A trusted span that a
 * replacement touches is dropped, so a change never leaves protection over text it did not vet.
 */
function replaceTracked(
  text: string,
  pattern: RegExp,
  replacement: string,
  trusted: readonly TextSpan[],
): { text: string; trusted: TextSpan[] } {
  let shift = 0;
  let spans = [...trusted];
  const replaced = text.replace(
    pattern,
    (match: string, ...rest: unknown[]) => {
      const offset = rest.find((value) => typeof value === 'number') as number;
      const start = offset + shift;
      const end = start + match.length;
      const delta = replacement.length - match.length;
      spans = spans.flatMap(([from, to]): TextSpan[] =>
        to <= start
          ? [[from, to]]
          : from >= end
            ? [[from + delta, to + delta]]
            : [],
      );
      shift += delta;
      return replacement;
    },
  );
  return { text: replaced, trusted: spans };
}

/** Replaces long secrets everywhere and, unless the text is validator metadata, short secrets outside the context's protected spans. */
function replaceSecrets(
  text: string,
  matcher: SecretMatcher,
  context: RedactionContext | 'metadata',
  trusted: readonly TextSpan[] = [],
): string {
  const long = matcher.long
    ? replaceTracked(text, matcher.long, REDACTED, trusted)
    : { text, trusted: [...trusted] };
  const s = long.text;
  if (context === 'metadata' || !matcher.all) return s;
  const spans = protectedSpans(s, context);
  // Validator wording protects only a match it wholly contains, never one reaching into a value.
  const wording = context === 'report' ? long.trusted : [];
  return s.replace(matcher.all, (match: string, offset: number) =>
    spans.some(
      ([start, end]) => offset < end && offset + match.length > start,
    ) ||
    wording.some(
      ([start, end]) => offset >= start && offset + match.length <= end,
    )
      ? match
      : REDACTED,
  );
}

/** A source revision's `value` is the validator's content hash of a snapshot, not captured data. */
function revisionHash(objectKey: string, key: string): boolean {
  return objectKey === 'revision' && key === 'value';
}

function metadataToken(value: string, key: string): boolean {
  return (
    value.length <= 512 &&
    (METADATA_TOKENS.some((pattern) => pattern.test(value)) ||
      (POINTER_KEY.test(key) && POINTER.test(value)))
  );
}

/** Redacts text. Without a trusted context, every known secret is removed wherever it appears. */
// Stryker disable next-line StringLiteral: any unknown context protects only markers, exactly like content.
export function redactString(
  value: OptionalScalar,
  secrets: string[] = [],
  context: RedactionContext = 'content',
  /** Report spans the validator wrote itself; see {@link ReportText}. Ignored outside `report`. */
  trusted: readonly TextSpan[] = [],
): string {
  const bearer = replaceTracked(
    String(value ?? ''),
    BEARER,
    'Bearer [REDACTED]',
    trusted,
  );
  const jwt = replaceTracked(
    bearer.text,
    JWTISH,
    '[REDACTED_JWT]',
    bearer.trusted,
  );
  return redactCredentialAssignments(
    replaceSecrets(jwt.text, secretMatcher(secrets), context, jwt.trusted),
  );
}

export function redactHeaders(
  headers: Record<string, string> = {},
  secrets: string[] = [],
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [
      k,
      SENSITIVE_KEY.test(k) || SENSITIVE_PARAMETER_NAME.test(k)
        ? '[REDACTED]'
        : redactString(v, secrets),
    ]),
  );
}

export function redactUrl(url: string, secrets: string[] = []): string {
  try {
    const u = new URL(url);
    // Stryker disable next-line all: redactCredentialAssignments applies the same sensitive-name test to every query assignment and writes the same encoded marker.
    for (const key of u.searchParams.keys()) {
      // Stryker disable next-line all: see above.
      if (SENSITIVE_KEY.test(key) || SENSITIVE_PARAMETER_NAME.test(key))
        u.searchParams.set(key, '[REDACTED]');
    }
    return redactString(u.toString(), secrets, 'trusted-url');
  } catch {
    return redactString(url, secrets);
  }
}

/**
 * Redacts a value for persistence. Captured content (bodies, headers, examples, observed values) and free text
 * lose every known secret at any length. Validator metadata outside captured content — timestamps, IDs,
 * versions, hashes, artifact references, pointers, and vocabulary — keeps its form unless it equals a secret
 * or contains a long one.
 */
// Stryker disable next-line StringLiteral: a default parent key that is neither sensitive, content, pointer, nor URL behaves like the empty key.
export function redactDeep<T>(
  value: T,
  secrets: string[] = [],
  parentKey = '',
  inContent = CONTENT_KEY.test(parentKey),
): T {
  if (value == null) return value;
  if (typeof value === 'string') {
    if (SENSITIVE_KEY.test(parentKey)) return REDACTED as T;
    if (!inContent && metadataToken(value, parentKey)) {
      const matcher = secretMatcher(secrets);
      return (
        matcher.exact?.test(value)
          ? REDACTED
          : replaceSecrets(value, matcher, 'metadata')
      ) as T;
    }
    const trustedUrl =
      !inContent &&
      TRUSTED_URL_KEY.test(parentKey) &&
      TRUSTED_URL_PREFIX.test(value);
    // Stryker disable next-line StringLiteral: any non-trusted context protects only markers, like content.
    const redacted = redactString(
      value,
      secrets,
      trustedUrl ? 'trusted-url' : 'content',
    );
    const trimmed = redacted.trim();
    // Stryker disable next-line ConditionalExpression,StringLiteral: parsing a value that is not an object or array returns the already-redacted text.
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        // Serialized JSON is a captured payload.
        // Stryker disable next-line ConditionalExpression,LogicalOperator,StringLiteral,BooleanLiteral: text starting with a brace or bracket parses only to an object or array, and the whole text was already redacted as content before parsing.
        if (parsed && typeof parsed === 'object')
          return JSON.stringify(redactDeep(parsed, secrets, '', true)) as T;
      } catch {
        /* preserve non-JSON text */
      }
    }
    return redacted as T;
  }
  if (Array.isArray(value))
    return value.map((v) => redactDeep(v, secrets, parentKey, inContent)) as T;
  if (typeof value === 'object') {
    const record = value as { name?: OptionalScalar; key?: OptionalScalar };
    const sensitiveNamedParameter = sensitiveName(record.name ?? record.key);
    const matcher = secretMatcher(secrets);
    // Keys are structure: they lose long secrets anywhere, and inside captured content (an API can
    // key a map by a token) also a whole key that is one form of a secret. A short secret that only
    // occurs inside a key, or equals a validator field name, is coincidental and keeps the key intact.
    const outputKey = (k: string): string =>
      inContent && matcher.exact?.test(k)
        ? REDACTED
        : replaceSecrets(k, matcher, 'metadata');
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => {
        const parameterValueField =
          sensitiveNamedParameter &&
          /^(?:value|example|default|currentValue)$/i.test(k) &&
          v != null &&
          !CREDENTIAL_PLACEHOLDER.test(String(v));
        if (!inContent && EVIDENCE_WRAPPER_KEY.test(k) && Array.isArray(v)) {
          return [
            outputKey(k),
            v.map((item) => {
              if (
                !item ||
                typeof item !== 'object' ||
                Array.isArray(item) ||
                !Array.isArray(item.evidenceIds)
              ) {
                return redactDeep(item, secrets, k, true);
              }
              const safe = redactDeep(item, secrets, k, true);
              return {
                ...safe,
                evidenceIds: redactDeep(
                  item.evidenceIds,
                  secrets,
                  'evidenceIds',
                  false,
                ),
              };
            }),
          ];
        }
        return [
          outputKey(k),
          SENSITIVE_KEY.test(k) || parameterValueField
            ? REDACTED
            : redactDeep(
                v,
                secrets,
                k,
                inContent ||
                  (CONTENT_KEY.test(k) && !revisionHash(parentKey, k)),
              ),
        ];
      }),
    ) as T;
  }
  return value;
}
