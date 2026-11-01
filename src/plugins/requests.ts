import { operationId } from '../evidence/identity.js';
import type {
  RequestBuilderDefinition,
  RequestDraft,
} from '../extension/model.js';
import { plainDataIssues } from '../extension/validate.js';
import type { ValidationIssue } from '../evidence/validate.js';
import {
  defaultRequestMaterializer,
  selectedParameterValues,
  type RequestMaterializer,
} from '../probes.js';
import { DeterministicHandlerRegistry } from '../sources/registry.js';
import type { Confidence } from '../sources/contracts.js';
import type {
  DocumentationContract,
  MaterializedRequest,
  ResolvedValidatorConfig,
} from '../types.js';
import {
  PluginExtensionError,
  invalidOutput,
  invokePlugin,
  type PluginDiagnostics,
} from './diagnostics.js';
import type { ExtensionRegistry, Registered } from './registry.js';

const METHODS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const TEMPLATE = /\{[A-Za-z_][A-Za-z0-9_.-]*\}|:[A-Za-z_][A-Za-z0-9_]*(?=\/|$)/;

/**
 * Validates a built request before it can be planned or executed: a supported method, an absolute
 * http(s) URL without embedded credentials or unfilled path templates, valid headers, and JSON or
 * text bodies.
 */
export function requestDraftIssues(draft: RequestDraft): ValidationIssue[] {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft))
    return [
      { path: '', message: 'A request builder must return a request object' },
    ];
  const plain = plainDataIssues(draft);
  if (plain.length) return plain;
  const issues: ValidationIssue[] = [];
  if (
    typeof draft.method !== 'string' ||
    !METHODS.has(draft.method.toUpperCase())
  )
    issues.push({
      path: 'method',
      message: `Unsupported method ${JSON.stringify(draft.method)}; use one of ${[...METHODS].join(', ')}`,
    });
  let url: URL | undefined;
  try {
    url = new URL(draft.url);
  } catch {
    issues.push({ path: 'url', message: 'Must be an absolute URL' });
  }
  if (url) {
    if (!/^https?:$/.test(url.protocol))
      issues.push({ path: 'url', message: 'Must use http or https' });
    if (url.username || url.password)
      issues.push({
        path: 'url',
        message: 'Must not embed credentials; use an authentication provider',
      });
    let pathname = url.pathname;
    try {
      pathname = decodeURIComponent(pathname);
    } catch {
      /* keep the encoded path */
    }
    if (TEMPLATE.test(pathname))
      issues.push({
        path: 'url',
        message: `Path template is not filled: ${pathname}`,
      });
  }
  if (draft.headers !== undefined) {
    if (
      !draft.headers ||
      typeof draft.headers !== 'object' ||
      Array.isArray(draft.headers)
    ) {
      issues.push({
        path: 'headers',
        message: 'Must be an object of header names to string values',
      });
    } else {
      for (const [name, value] of Object.entries(draft.headers)) {
        if (!HEADER_NAME.test(name))
          issues.push({
            path: `headers.${name}`,
            message: 'Invalid header name',
          });
        if (typeof value !== 'string' || /[\r\n]/.test(value))
          issues.push({
            path: `headers.${name}`,
            message: 'Header values must be single-line strings',
          });
      }
    }
  }
  if (
    draft.body !== undefined &&
    draft.method &&
    ['GET', 'HEAD'].includes(String(draft.method).toUpperCase())
  ) {
    issues.push({
      path: 'body',
      message: `${String(draft.method).toUpperCase()} requests cannot carry a body`,
    });
  }
  return issues;
}

function deepFrozen<T>(value: T): T {
  const copy = structuredClone(value);
  const freeze = (entry: unknown): void => {
    if (entry && typeof entry === 'object') {
      for (const child of Object.values(entry)) freeze(child);
      Object.freeze(entry);
    }
  };
  freeze(copy);
  return copy;
}

function setHeader(
  headers: Record<string, string>,
  name: string,
  value: string,
): void {
  for (const key of Object.keys(headers))
    if (key.toLowerCase() === name.toLowerCase()) delete headers[key];
  headers[name] = value;
}

/** Names an authentication provider owns; documented values for them are dropped so the provider supplies them. */
export interface CredentialNames {
  headers: string[];
  query: string[];
}

function withoutCredentialPlaceholders(
  request: MaterializedRequest,
  names: CredentialNames,
): MaterializedRequest {
  if (!names.headers.length && !names.query.length) return request;
  const headers = Object.fromEntries(
    Object.entries(request.headers).filter(
      ([key]) =>
        !names.headers.some((name) => name.toLowerCase() === key.toLowerCase()),
    ),
  );
  const url = new URL(request.url);
  for (const name of names.query) url.searchParams.delete(name);
  return { ...request, url: url.toString(), headers };
}

interface GuardedBuilder {
  name: string;
  canHandle(contract: DocumentationContract): boolean | Confidence;
  entry?: Registered<RequestBuilderDefinition>;
}

function selectionRegistry(
  builders: ReadonlyArray<Registered<RequestBuilderDefinition>>,
  diagnostics: PluginDiagnostics | undefined,
): DeterministicHandlerRegistry<DocumentationContract, GuardedBuilder> {
  const registry = new DeterministicHandlerRegistry<
    DocumentationContract,
    GuardedBuilder
  >();
  for (const entry of builders) {
    registry.register(
      {
        name: entry.definition.name,
        entry,
        canHandle(contract) {
          const extension = {
            kind: 'request-builder' as const,
            name: entry.definition.name,
          };
          try {
            const value = invokePlugin(
              entry.plugin,
              extension,
              'canBuild',
              () => entry.definition.canBuild(deepFrozen(contract)),
            );
            if (typeof value === 'boolean') return value;
            if (
              value &&
              typeof value.score === 'number' &&
              value.score >= 0 &&
              value.score <= 1 &&
              typeof value.reason === 'string'
            )
              return value;
            throw invalidOutput(
              entry.plugin,
              extension,
              'canBuild',
              'canBuild must return a boolean or { score: 0..1, reason }',
            );
          } catch (error) {
            if (!(error instanceof PluginExtensionError)) throw error;
            const operation = contract.endpoint
              ? operationId(contract.endpoint.method, contract.endpoint.path)
              : undefined;
            diagnostics?.record(
              error,
              'The built-in request builder was used for this operation.',
              { operationId: operation },
            );
            return false;
          }
        },
      },
      'registered',
    );
  }
  registry.register(
    {
      name: 'rest-default',
      canHandle: () => ({ score: 0.5, reason: 'ordinary REST request' }),
    },
    'fallback',
  );
  return registry;
}

/**
 * Request materialization for a run: a plugin request builder when one claims the operation, the
 * built-in REST builder otherwise. Plugin-built requests are validated, receive the configured
 * static credentials, and lose documented values for names the authentication provider owns.
 */
export function createRequestMaterializer(
  config: Pick<
    ResolvedValidatorConfig,
    'docsRoot' | 'apiBaseUrl' | 'auth' | 'request' | 'probe'
  >,
  extensions: Pick<ExtensionRegistry, 'requestBuilders'>,
  credentialNames: CredentialNames = { headers: [], query: [] },
  diagnostics?: PluginDiagnostics,
): RequestMaterializer {
  const builtIn = defaultRequestMaterializer(config);
  const registry = selectionRegistry(extensions.requestBuilders, diagnostics);
  return (contract, example) => {
    const selection = registry.select(contract, undefined, 'request builder');
    if (!selection.handler) {
      // Builders that claim an operation with equal precedence would serialize it differently;
      // guessing could send the wrong request, so the operation is blocked instead.
      const competing = (
        Array.isArray(selection.diagnostic.details?.candidates)
          ? selection.diagnostic.details.candidates
          : []
      ).map(String);
      const operation = contract.endpoint
        ? operationId(contract.endpoint.method, contract.endpoint.path)
        : undefined;
      const message = `request builders ${competing.join(', ')} claim this operation with equal precedence`;
      const errors = competing.flatMap((name) => {
        const competitor = extensions.requestBuilders.find(
          (candidate) => candidate.definition.name === name,
        );
        return competitor
          ? [
              new PluginExtensionError({
                code: 'PLUGIN_EXTENSION_AMBIGUOUS',
                severity: 'warning',
                plugin: {
                  name: competitor.plugin.name,
                  version: competitor.plugin.version,
                },
                extension: { kind: 'request-builder', name },
                operation: 'canBuild',
                message,
              }),
            ]
          : [];
      });
      for (const error of errors)
        diagnostics?.record(
          error,
          'The operation was not executed; its probe plan is blocked.',
          { operationId: operation },
        );
      if (errors.length) throw errors[0];
      throw new Error(selection.diagnostic.message);
    }
    const entry = selection.handler.entry;
    if (!entry) {
      const request = builtIn(contract, example);
      return request
        ? withoutCredentialPlaceholders(request, credentialNames)
        : null;
    }
    const extension = {
      kind: 'request-builder' as const,
      name: entry.definition.name,
    };
    const operation = contract.endpoint
      ? operationId(contract.endpoint.method, contract.endpoint.path)
      : undefined;
    try {
      const draft = invokePlugin(entry.plugin, extension, 'build', () =>
        entry.definition.build(
          deepFrozen({
            operation: {
              id: operation ?? '',
              method: contract.endpoint?.method ?? '',
              path: contract.endpoint?.path ?? '',
            },
            contract,
            example: example ?? undefined,
            parameters: selectedParameterValues(contract),
            context: {
              apiBaseUrl: config.apiBaseUrl,
              docsRoot: config.docsRoot,
              userAgent: config.request.userAgent,
            },
          }),
        ),
      );
      const issues = requestDraftIssues(draft);
      if (issues.length)
        throw invalidOutput(
          entry.plugin,
          extension,
          'build',
          issues
            .map((issue) => `${issue.path || '/'}: ${issue.message}`)
            .join('; '),
        );
      // A builder shapes requests; it does not choose where they go.
      if (
        config.apiBaseUrl &&
        new URL(draft.url).origin !== new URL(config.apiBaseUrl).origin
      ) {
        throw invalidOutput(
          entry.plugin,
          extension,
          'build',
          `url: must target the configured API origin ${new URL(config.apiBaseUrl).origin}`,
        );
      }
      const headers: Record<string, string> = {
        'user-agent': config.request.userAgent,
      };
      for (const [name, value] of Object.entries(draft.headers ?? {}))
        setHeader(headers, name, value);
      for (const [name, value] of Object.entries(config.auth.headers ?? {}))
        setHeader(headers, name, value);
      const url = new URL(draft.url);
      for (const [name, value] of Object.entries(config.auth.query ?? {}))
        url.searchParams.set(name, value);
      return withoutCredentialPlaceholders(
        {
          method: draft.method.toUpperCase(),
          url: url.toString(),
          headers,
          body: draft.body,
        },
        credentialNames,
      );
    } catch (error) {
      if (error instanceof PluginExtensionError)
        diagnostics?.record(
          error,
          'The operation was not executed; its probe plan is blocked.',
          { operationId: operation },
        );
      throw error;
    }
  };
}
