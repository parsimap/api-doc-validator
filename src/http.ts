import { performance } from 'node:perf_hooks';
import { nowIso, safeJsonParse } from './util.js';
import { collectSecrets, redactDeep, redactHeaders, redactUrl } from './redact.js';
import type { Endpoint, Execution, ExecutionResponse, MaterializeConfig, MaterializedRequest, RequestInput, ResolvedValidatorConfig, UnknownRecord, VerificationCase } from './types.js';

class HostLimiter {
  minIntervalMs: number;
  chains: Map<string, Promise<void>>;
  lastStart: Map<string, number>;

  constructor(minIntervalMs: number) {
    this.minIntervalMs = minIntervalMs;
    this.chains = new Map();
    this.lastStart = new Map();
  }

  async wait(url: string): Promise<void> {
    const host = new URL(url).host;
    const previous = this.chains.get(host) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    this.chains.set(host, previous.then(() => current));
    await previous;
    const last = this.lastStart.get(host) ?? 0;
    const delay = Math.max(0, this.minIntervalMs - (Date.now() - last));
    if (delay) await new Promise((r) => setTimeout(r, delay));
    this.lastStart.set(host, Date.now());
    release();
  }
}

async function readBodyLimited(response: Response, maxBytes: number): Promise<{ text: string; truncated: boolean; bytes: number }> {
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
    if (remaining <= 0) { truncated = true; await reader.cancel(); break; }
    const slice = value.byteLength > remaining ? value.slice(0, remaining) : value;
    bytes += slice.byteLength;
    text += decoder.decode(slice, { stream: true });
    if (value.byteLength > remaining) { truncated = true; await reader.cancel(); break; }
  }
  // A cut can split a multi-byte character; drop that partial sequence instead of flushing it as U+FFFD.
  if (!truncated) text += decoder.decode();
  return { text, truncated, bytes };
}

function responseHeaders(response: Response): Record<string, string> {
  const keep = ['content-type', 'content-length', 'cache-control', 'etag', 'x-request-id', 'x-correlation-id'];
  return Object.fromEntries(keep.map((k) => [k, response.headers.get(k)]).filter(([, v]) => v != null));
}

function shouldRetry(result: ExecutionResponse): boolean {
  return result.networkError || result.status === 429 || result.status >= 500;
}

export function createHttpExecutor(config: ResolvedValidatorConfig): { execute: (request: MaterializedRequest, meta?: Partial<VerificationCase>) => Promise<Execution> } {
  const limiter = new HostLimiter(config.request.minIntervalMsPerHost);

  async function execute(request: MaterializedRequest, meta: Partial<VerificationCase> = {}): Promise<Execution> {
    // Read per request: credentials acquired during the run join the redaction set as they appear.
    const secrets = collectSecrets(config);
    const method = String(request.method ?? 'GET').toUpperCase();
    const attempts: ExecutionResponse[] = [];

    for (let attempt = 0; attempt <= config.request.retries; attempt++) {
      await limiter.wait(request.url);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), config.request.timeoutMs);
      const startedAt = nowIso();
      const started = performance.now();
      let result: ExecutionResponse;
      try {
        const response = await fetch(request.url, {
          method,
          headers: request.headers,
          body: method === 'GET' || method === 'HEAD' ? undefined : request.body as BodyInit,
          redirect: 'follow',
          signal: controller.signal,
        });
        const body = await readBodyLimited(response, config.request.maxResponseBytes);
        const parsed = safeJsonParse(body.text);
        result = {
          attempt: attempt + 1,
          startedAt,
          completedAt: nowIso(),
          latencyMs: Math.round((performance.now() - started) * 100) / 100,
          status: response.status,
          ok: response.ok,
          finalUrl: response.url,
          responseHeaders: responseHeaders(response),
          contentType: response.headers.get('content-type') ?? '',
          bodyText: body.text,
          bodyBytes: body.bytes,
          bodyTruncated: body.truncated,
          json: parsed.ok ? parsed.value : undefined,
          networkError: false,
        };
      } catch (error) {
        result = {
          attempt: attempt + 1,
          startedAt,
          completedAt: nowIso(),
          latencyMs: Math.round((performance.now() - started) * 100) / 100,
          status: 0,
          ok: false,
          networkError: true,
          error: error.name === 'AbortError' ? `Timeout after ${config.request.timeoutMs}ms` : error.message,
        };
      } finally {
        clearTimeout(timeout);
      }
      attempts.push(result);
      if (!shouldRetry(result) || attempt === config.request.retries) break;
    }

    const final = attempts.at(-1);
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
        body: request.body ? redactDeep(request.body, secrets) : undefined,
      },
      attempts: attempts.map((a) => redactDeep(a, secrets)),
      response: redactDeep(final, secrets) as Execution['response'],
    };
  }

  return { execute };
}

export function materializeRequest(input: RequestInput, endpoint: Endpoint | null, config: MaterializeConfig): MaterializedRequest {
  const method = String(input.method ?? endpoint?.method ?? 'GET').toUpperCase();
  let url;
  try {
    url = new URL(input.url);
    const docsOrigin = config.docsRoot ? new URL(config.docsRoot).origin : undefined;
    if (config.apiBaseUrl && url.origin === docsOrigin) {
      url = new URL(`${url.pathname}${url.search}`, config.apiBaseUrl);
    }
  } catch {
    url = new URL(input.url ?? endpoint?.path ?? '/', config.apiBaseUrl);
  }

  if (config.apiBaseUrl && endpoint?.path && input.url == null) {
    url = new URL(endpoint.path, config.apiBaseUrl);
  }

  for (const [key, value] of Object.entries(config.auth.query ?? {})) {
    const current = url.searchParams.get(key);
    const unresolved = current != null && /{{[^}]+}}|\$\{[^}]+}|YOUR[_ -]?(?:API|TOKEN|KEY)|<[^>]*(?:token|key|credential)[^>]*>/i.test(current);
    if (!url.searchParams.has(key) || unresolved) url.searchParams.set(key, value);
  }

  const headers = {
    accept: 'application/json',
    'user-agent': config.request.userAgent,
    ...(input.headers ?? {}),
    ...(config.auth.headers ?? {}),
  };
  return { method, url: url.toString(), headers, body: input.body };
}
