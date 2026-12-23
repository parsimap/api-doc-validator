import { performance } from 'node:perf_hooks';
import { nowIso, safeJsonParse } from './util.js';
import {
  collectRedactionPolicy,
  redactDeep,
  redactHeaders,
  redactUrl,
} from './redact.js';
import type {
  Endpoint,
  Execution,
  ExecutionResponse,
  MaterializeConfig,
  MaterializedRequest,
  RequestInput,
  ResolvedValidatorConfig,
  VerificationCase,
} from './types.js';
import { executionSafety } from './execution-safety.js';

const MAX_RUNTIME_REDIRECTS = 5;
const ORIGIN_TRANSPORT_FAILURE_THRESHOLD = 3;
const RUNTIME_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface HttpExecutorDependencies {
  nowMs?: () => number;
  monotonicNowMs?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  fetch?: typeof fetch;
  /** Optional test-owned fetch dispatcher/connection pool. Its lifecycle remains with the caller. */
  dispatcher?: unknown;
}

/**
 * Judges the response as the API sent it. The original exists only during this call; whatever the
 * evaluator returns is kept, so it must redact every response value it quotes.
 */
export type ResponseEvaluator = (
  original: ExecutionResponse,
  redacted: Execution,
) => Partial<Execution>;

class RuntimeRedirectError extends Error {
  constructor(
    readonly status: number,
    readonly finalUrl: string,
    message: string,
    readonly networkError = false,
  ) {
    super(message);
    // Stryker disable next-line StringLiteral: the executor recognizes these errors by class, never by name.
    this.name = 'RuntimeRedirectError';
  }
}

function withoutBodyHeaders(
  headers: Record<string, string> = {},
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) =>
        !['content-length', 'content-type', 'transfer-encoding'].includes(
          name.toLowerCase(),
        ),
    ),
  );
}

function redirectedRequest(
  request: MaterializedRequest,
  status: number,
  url: string,
): MaterializedRequest {
  // Stryker disable next-line StringLiteral: redirects start from a request whose method is already upper-cased.
  const method = String(request.method ?? 'GET').toUpperCase();
  const becomesGet =
    (status === 303 && method !== 'GET' && method !== 'HEAD') ||
    ((status === 301 || status === 302) && method === 'POST');
  return becomesGet
    ? { method: 'GET', url, headers: withoutBodyHeaders(request.headers) }
    : { ...request, method, url };
}

async function fetchWithRedirectPolicy(
  request: MaterializedRequest,
  config: ResolvedValidatorConfig,
  signal: AbortSignal,
  dependencies: Pick<Required<HttpExecutorDependencies>, 'fetch'> &
    Pick<HttpExecutorDependencies, 'dispatcher'> & {
      beforeRedirect: (url: string) => Promise<void>;
    },
): Promise<{ response: Response; finalUrl: string }> {
  const admittedOrigin = new URL(config.apiBaseUrl ?? request.url).origin;
  if (new URL(request.url).origin !== admittedOrigin) {
    throw new RuntimeRedirectError(
      0,
      request.url,
      'Request boundary refused an initial target outside the configured API origin.',
      true,
    );
  }
  // Stryker disable next-line StringLiteral: execute always passes an upper-cased method, so this default is unreachable.
  let current = {
    ...request,
    method: String(request.method ?? 'GET').toUpperCase(),
    headers: { ...(request.headers ?? {}) },
  };
  for (let hop = 0; hop <= MAX_RUNTIME_REDIRECTS; hop += 1) {
    if (hop > 0) await dependencies.beforeRedirect(current.url);
    const init: RequestInit & { dispatcher?: unknown } = {
      method: current.method,
      headers: current.headers,
      body:
        current.method === 'GET' || current.method === 'HEAD'
          ? undefined
          : (current.body as BodyInit),
      redirect: 'manual',
      signal,
    };
    // Stryker disable next-line ConditionalExpression: an undefined dispatcher property is equivalent to omitting it for fetch.
    if (dependencies.dispatcher !== undefined)
      init.dispatcher = dependencies.dispatcher;
    const response = await dependencies.fetch(current.url, init);
    if (!RUNTIME_REDIRECT_STATUSES.has(response.status))
      return { response, finalUrl: current.url };

    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location)
      throw new RuntimeRedirectError(
        response.status,
        current.url,
        'Redirect boundary failure: response has no Location header.',
      );
    let nextUrl: string;
    try {
      nextUrl = new URL(location, current.url).toString();
    } catch {
      throw new RuntimeRedirectError(
        response.status,
        current.url,
        'Redirect boundary failure: response has an invalid Location header.',
      );
    }
    if (new URL(nextUrl).origin !== admittedOrigin) {
      throw new RuntimeRedirectError(
        response.status,
        nextUrl,
        'Redirect boundary refused a target outside the configured API origin.',
      );
    }
    if (hop === MAX_RUNTIME_REDIRECTS) {
      throw new RuntimeRedirectError(
        response.status,
        nextUrl,
        `Redirect boundary exceeded the ${MAX_RUNTIME_REDIRECTS}-redirect limit.`,
      );
    }
    const next = redirectedRequest(current, response.status, nextUrl);
    const safety = executionSafety(next, config);
    if (!safety.executable) {
      // Stryker disable next-line StringLiteral: executionSafety gives a reason with every refusal, so the fallback is unreachable.
      throw new RuntimeRedirectError(
        response.status,
        nextUrl,
        `Redirect boundary refused the redirected request: ${safety.reason ?? 'execution safety policy'}.`,
      );
    }
    current = next;
  }
  // Stryker disable next-line all: unreachable; the final hop either returns or throws the redirect-limit error.
  throw new RuntimeRedirectError(
    0,
    current.url,
    'Redirect boundary failed unexpectedly.',
  );
}

class HostLimiter {
  private readonly chains = new Map<string, Promise<void>>();
  private readonly lastStart = new Map<string, number>();

  constructor(
    private readonly minIntervalMs: number,
    private readonly nowMs: () => number,
    private readonly sleep: (milliseconds: number) => Promise<void>,
  ) {}

  async wait(url: string): Promise<void> {
    const host = new URL(url).host;
    const previous = this.chains.get(host) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.chains.set(
      host,
      previous.then(() => current),
    );
    try {
      await previous;
      const last = this.lastStart.get(host);
      // Stryker disable next-line ConditionalExpression: without the guard the delay is NaN, which also skips the sleep.
      const delay =
        last === undefined
          ? 0
          : Math.max(0, this.minIntervalMs - (this.nowMs() - last));
      if (delay) await this.sleep(delay);
      this.lastStart.set(host, this.nowMs());
    } finally {
      release();
    }
  }
}

async function readBodyLimited(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean; bytes: number }> {
  if (!response.body) return { text: '', truncated: false, bytes: 0 };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  let truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const remaining = maxBytes - bytes;
    // Stryker disable next-line ConditionalExpression,EqualityOperator,BlockStatement: with no budget left the slice below is empty and the overflow check truncates identically.
    if (remaining <= 0) {
      truncated = true;
      await reader.cancel();
      break;
    }
    // Stryker disable next-line ConditionalExpression,EqualityOperator: slicing a chunk to a budget it already fits returns the whole chunk.
    const slice =
      value.byteLength > remaining ? value.slice(0, remaining) : value;
    bytes += slice.byteLength;
    text += decoder.decode(slice, { stream: true });
    if (value.byteLength > remaining) {
      truncated = true;
      await reader.cancel();
      break;
    }
  }
  // A cut can split a multi-byte character; drop that partial sequence instead of flushing it as U+FFFD.
  if (!truncated) text += decoder.decode();
  return { text, truncated, bytes };
}

function responseHeaders(response: Response): Record<string, string> {
  const keep = [
    'content-type',
    'content-length',
    'cache-control',
    'etag',
    'x-request-id',
    'x-correlation-id',
    'server',
    'cf-ray',
  ];
  return Object.fromEntries(
    keep.map((k) => [k, response.headers.get(k)]).filter(([, v]) => v != null),
  );
}

function shouldRetry(method: string, result: ExecutionResponse): boolean {
  const idempotent = [
    'GET',
    'HEAD',
    'PUT',
    'DELETE',
    'OPTIONS',
    'TRACE',
  ].includes(method);
  return (
    idempotent &&
    (result.networkError === true ||
      result.status === 429 ||
      (typeof result.status === 'number' && result.status >= 500))
  );
}

export function createHttpExecutor(
  config: ResolvedValidatorConfig,
  dependencies: HttpExecutorDependencies = {},
): {
  execute: (
    request: MaterializedRequest,
    meta?: Partial<VerificationCase>,
    evaluate?: ResponseEvaluator,
  ) => Promise<Execution>;
  unreachableOrigins: () => string[];
} {
  const nowMs = dependencies.nowMs ?? Date.now;
  const monotonicNowMs =
    dependencies.monotonicNowMs ?? (() => performance.now());
  const sleep =
    dependencies.sleep ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const limiter = new HostLimiter(
    config.request.minIntervalMsPerHost,
    nowMs,
    sleep,
  );
  const fetchDependencies = {
    fetch: dependencies.fetch ?? globalThis.fetch,
    dispatcher: dependencies.dispatcher,
    beforeRedirect: (url: string) => limiter.wait(url),
  };
  const originHealth = new Map<
    string,
    { consecutiveTransportFailures: number; unreachable: boolean }
  >();

  function healthFor(origin: string) {
    const existing = originHealth.get(origin);
    if (existing) return existing;
    const health = { consecutiveTransportFailures: 0, unreachable: false };
    originHealth.set(origin, health);
    return health;
  }

  // eslint-disable-next-line complexity,max-lines-per-function -- one request lifecycle, including retries and fail-fast state
  async function execute(
    request: MaterializedRequest,
    meta: Partial<VerificationCase> = {},
    evaluate?: ResponseEvaluator,
  ): Promise<Execution> {
    // Read per request: credentials acquired during the run join the redaction set as they appear.
    const secrets = collectRedactionPolicy(config);
    const method = String(request.method ?? 'GET').toUpperCase();
    const origin = new URL(request.url).origin;
    const health = healthFor(origin);
    if (health.unreachable) {
      return {
        id: meta.id,
        rule: meta.rule,
        source: meta.source,
        expectation: meta.expectation,
        expectedAcceptance: meta.expectedAcceptance,
        probe: meta.probe,
        request: {
          method,
          url: redactUrl(request.url, secrets),
          headers: redactHeaders(request.headers, secrets),
          body: request.body
            ? redactDeep(request.body, secrets, 'body')
            : undefined,
        },
        attempts: [],
        response: {
          skipped: true,
          reason: 'origin-unreachable',
          status: 0,
          ok: false,
          completedAt: nowIso(),
        },
      };
    }
    const attempts: ExecutionResponse[] = [];
    let finalTransportFailure = false;
    let finalTimedOut = false;

    for (let attempt = 0; attempt <= config.request.retries; attempt++) {
      await limiter.wait(request.url);
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        config.request.timeoutMs,
      );
      const startedAt = nowIso();
      const started = monotonicNowMs();
      let result: ExecutionResponse;
      try {
        const fetched = await fetchWithRedirectPolicy(
          { ...request, method },
          config,
          controller.signal,
          fetchDependencies,
        );
        const response = fetched.response;
        const body = await readBodyLimited(
          response,
          config.request.maxResponseBytes,
        );
        const parsed = safeJsonParse(body.text);
        result = {
          attempt: attempt + 1,
          startedAt,
          completedAt: nowIso(),
          latencyMs: Math.round((monotonicNowMs() - started) * 100) / 100,
          status: response.status,
          ok: response.ok,
          finalUrl: fetched.finalUrl,
          responseHeaders: responseHeaders(response),
          contentType: response.headers.get('content-type') ?? '',
          bodyText: body.text,
          bodyBytes: body.bytes,
          bodyTruncated: body.truncated,
          json: parsed.ok ? parsed.value : undefined,
          networkError: false,
        };
        finalTransportFailure = false;
        finalTimedOut = false;
      } catch (error) {
        const redirectFailure =
          error instanceof RuntimeRedirectError ? error : undefined;
        finalTimedOut = error instanceof Error && error.name === 'AbortError';
        // A timeout points at a slow endpoint, not an unreachable origin.
        finalTransportFailure = redirectFailure === undefined && !finalTimedOut;
        result = {
          attempt: attempt + 1,
          startedAt,
          completedAt: nowIso(),
          latencyMs: Math.round((monotonicNowMs() - started) * 100) / 100,
          status: redirectFailure?.status ?? 0,
          ok: false,
          finalUrl: redirectFailure?.finalUrl,
          networkError: redirectFailure?.networkError ?? true,
          error:
            error instanceof Error && error.name === 'AbortError'
              ? `Timeout after ${config.request.timeoutMs}ms`
              : error instanceof Error
                ? error.message
                : String(error),
        };
      } finally {
        clearTimeout(timeout);
      }
      attempts.push(result);
      // Stryker disable next-line ConditionalExpression: the loop bound ends the final attempt either way.
      if (!shouldRetry(method, result) || attempt === config.request.retries)
        break;
    }

    const final = attempts.at(-1);
    if (finalTransportFailure) {
      health.consecutiveTransportFailures += 1;
      if (
        health.consecutiveTransportFailures >=
        ORIGIN_TRANSPORT_FAILURE_THRESHOLD
      )
        health.unreachable = true;
    } else if (!finalTimedOut) {
      health.consecutiveTransportFailures = 0;
    }
    const execution: Execution = {
      id: meta.id,
      rule: meta.rule,
      source: meta.source,
      expectation: meta.expectation,
      expectedAcceptance: meta.expectedAcceptance,
      probe: meta.probe,
      request: {
        method,
        url: redactUrl(request.url, secrets),
        headers: redactHeaders(request.headers, secrets),
        body: request.body
          ? redactDeep(request.body, secrets, 'body')
          : undefined,
      },
      attempts: attempts.map((a) => redactDeep(a, secrets)),
      response: redactDeep(final, secrets) as Execution['response'],
    };
    return evaluate && final
      ? { ...execution, ...evaluate(final, execution) }
      : execution;
  }

  return {
    execute,
    unreachableOrigins: () =>
      [...originHealth.entries()]
        .filter(([, health]) => health.unreachable)
        .map(([origin]) => origin)
        .sort(),
  };
}

export function materializeRequest(
  input: RequestInput,
  endpoint: Endpoint | null,
  config: MaterializeConfig,
): MaterializedRequest {
  const method = String(
    input.method ?? endpoint?.method ?? 'GET',
  ).toUpperCase();
  let url;
  try {
    url = new URL(input.url);
  } catch {
    url = new URL(input.url ?? endpoint?.path ?? '/', config.apiBaseUrl);
  }
  if (config.apiBaseUrl && input.url != null) {
    url = new URL(`${url.pathname}${url.search}`, config.apiBaseUrl);
  }

  if (config.apiBaseUrl && endpoint?.path && input.url == null) {
    url = new URL(endpoint.path, config.apiBaseUrl);
  }

  for (const [key, value] of Object.entries(config.auth.query ?? {})) {
    const current = url.searchParams.get(key);
    const unresolved =
      current != null &&
      /{{[^}]+}}|\$\{[^}]+}|YOUR[_ -]?(?:API|TOKEN|KEY)|<[^>]*(?:token|key|credential)[^>]*>/i.test(
        current,
      );
    if (!url.searchParams.has(key) || unresolved)
      url.searchParams.set(key, value);
  }

  const headers = {
    accept: 'application/json',
    'user-agent': config.request.userAgent,
    ...(input.headers ?? {}),
    ...(config.auth.headers ?? {}),
  };
  return { method, url: url.toString(), headers, body: input.body };
}
