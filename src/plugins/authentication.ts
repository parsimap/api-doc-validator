import type {
  AuthenticationProviderDefinition,
  Credential,
} from '../extension/model.js';
import type { MaterializedRequest } from '../types.js';
import {
  PluginExtensionError,
  invalidOutput,
  invokePluginAsync,
  type PluginDiagnostic,
  type PluginDiagnostics,
} from './diagnostics.js';
import type { CredentialNames } from './requests.js';
import type { Registered } from './registry.js';

/** Credentials are acquired again this long before their declared expiry. */
export const CREDENTIAL_REFRESH_SKEW_MS = 5_000;

export type AuthenticationOutcome =
  | { ok: true; request: MaterializedRequest }
  | { ok: false; reason: string; diagnostic?: PluginDiagnostic };

export interface Authenticator {
  /** Names the provider owns, removed from documented requests at planning time. */
  credentialNames: CredentialNames;
  authenticate(
    request: MaterializedRequest,
    operationId: string,
  ): Promise<AuthenticationOutcome>;
}

function credentialIssue(credential: Credential): string | undefined {
  if (
    !credential ||
    typeof credential !== 'object' ||
    Array.isArray(credential)
  )
    return 'authenticate must return a credential object';
  for (const key of ['headers', 'query'] as const) {
    const values = credential[key];
    if (values === undefined) continue;
    if (!values || typeof values !== 'object' || Array.isArray(values))
      return `${key} must be an object of names to string values`;
    for (const [name, value] of Object.entries(values)) {
      if (!name || typeof value !== 'string' || /[\r\n]/.test(value))
        return `${key}.${name} must be a single-line string`;
    }
  }
  if (!credential.headers && !credential.query)
    return 'a credential must set headers or query parameters';
  if (
    credential.expiresAt !== undefined &&
    !Number.isFinite(Date.parse(credential.expiresAt))
  )
    return 'expiresAt must be an ISO date-time';
  const unknown = Object.keys(credential).filter(
    (key) => !['headers', 'query', 'expiresAt'].includes(key),
  );
  if (unknown.length) return `unknown credential fields: ${unknown.join(', ')}`;
  return undefined;
}

function applyCredential(
  request: MaterializedRequest,
  credential: Credential,
): MaterializedRequest {
  const headers = { ...request.headers };
  for (const [name, value] of Object.entries(credential.headers ?? {})) {
    for (const key of Object.keys(headers))
      if (key.toLowerCase() === name.toLowerCase()) delete headers[key];
    headers[name] = value;
  }
  const url = new URL(request.url);
  for (const [name, value] of Object.entries(credential.query ?? {}))
    url.searchParams.set(name, value);
  return { ...request, url: url.toString(), headers };
}

/**
 * Runs a plugin authentication provider for one run. Acquisition is single-flight: concurrent
 * requests share one pending acquisition, and an expired credential is refreshed once. A failed
 * acquisition is not retried within the run; every affected operation is skipped and reported.
 * Every credential value joins the run's redaction set before any request uses it.
 */
export function createAuthenticator(
  entry: Registered<AuthenticationProviderDefinition>,
  runtimeSecrets: Set<string>,
  diagnostics?: PluginDiagnostics,
  now: () => Date = () => new Date(),
  timeoutMs = 12_000,
): Authenticator {
  const { definition, plugin } = entry;
  const extension = {
    kind: 'authentication-provider' as const,
    name: definition.name,
  };
  let cached: { credential: Credential; expiresAt: number } | undefined;
  let pending: Promise<Credential> | undefined;
  let failure: PluginExtensionError | undefined;
  const reported = new Set<string>();

  async function acquire(
    request: MaterializedRequest,
    reason: 'initial' | 'expired' | 'per-request',
  ): Promise<Credential> {
    let timer: NodeJS.Timeout | undefined;
    const credential = await invokePluginAsync(
      plugin,
      extension,
      'authenticate',
      async () => {
        const acquisition = definition.authenticate({
          request: Object.freeze({ method: request.method, url: request.url }),
          now: now(),
          reason,
        });
        const timeout = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(`authentication timed out after ${timeoutMs}ms`),
              ),
            timeoutMs,
          );
        });
        try {
          return await Promise.race([acquisition, timeout]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      },
    );
    const issue = credentialIssue(credential);
    if (issue) throw invalidOutput(plugin, extension, 'authenticate', issue);
    const copy = structuredClone(credential);
    for (const value of [
      ...Object.values(copy.headers ?? {}),
      ...Object.values(copy.query ?? {}),
    ])
      if (value) runtimeSecrets.add(value);
    return copy;
  }

  async function credentialFor(
    request: MaterializedRequest,
  ): Promise<Credential> {
    if (definition.perRequest) return acquire(request, 'per-request');
    if (failure) throw failure;
    if (
      cached &&
      now().getTime() < cached.expiresAt - CREDENTIAL_REFRESH_SKEW_MS
    )
      return cached.credential;
    if (!pending) {
      const reason = cached ? 'expired' : 'initial';
      pending = acquire(request, reason)
        .then((credential) => {
          cached = {
            credential,
            expiresAt: credential.expiresAt
              ? Date.parse(credential.expiresAt)
              : Number.POSITIVE_INFINITY,
          };
          return credential;
        })
        .catch((error: unknown) => {
          if (error instanceof PluginExtensionError) failure = error;
          throw error;
        })
        .finally(() => {
          pending = undefined;
        });
    }
    return pending;
  }

  return {
    credentialNames: {
      headers: [...(definition.credentialNames?.headers ?? [])],
      query: [...(definition.credentialNames?.query ?? [])],
    },
    async authenticate(request, operationId) {
      try {
        return {
          ok: true,
          request: applyCredential(request, await credentialFor(request)),
        };
      } catch (error) {
        if (!(error instanceof PluginExtensionError)) throw error;
        let diagnostic: PluginDiagnostic | undefined;
        if (!reported.has(operationId)) {
          reported.add(operationId);
          diagnostic = diagnostics?.record(
            error,
            'Requests for this operation were not sent.',
            { operationId },
          );
        }
        return {
          ok: false,
          reason: `authentication failed: ${error.diagnostic.message}`,
          diagnostic,
        };
      }
    },
  };
}
