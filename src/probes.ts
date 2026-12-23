import { deepClone, slugify, unique } from './util.js';
import { materializeRequest } from './http.js';
import { PluginExtensionError } from './extension/diagnostics.js';
import {
  requestSignature,
  type PluginProbeGenerator,
} from './execution/probe-extension.js';
import type { CredentialNames } from './plugins/requests.js';
import {
  negativeSecurityProbe,
  resolveOperationSecurity,
  type OperationSecurityResolution,
  type SecurityProviderInventory,
} from './security-requirements.js';
import {
  hasUnresolvedPlaceholder,
  serverOriginMismatch,
} from './execution-safety.js';
import { synthesizedBaselineBlocker } from './documented-requests.js';
import { isCredentialPlaceholder } from './sensitive-names.js';
import type {
  DocumentationContract,
  JsonRecord,
  JsonValue,
  MaterializedRequest,
  ParameterContract,
  ProbePlan,
  ProbeSettings,
  RequestInput,
  RequestSettings,
  ValidatorConfig,
  VerificationCase,
} from './types.js';
import { REQUEST_LOCATIONS } from './contracts/parameter-locations.js';

type ProbeConfig = Pick<
  ValidatorConfig,
  'docsRoot' | 'apiBaseUrl' | 'auth' | 'redaction'
> & {
  request: Pick<RequestSettings, 'userAgent'>;
  probe: ProbeSettings;
};

/**
 * Turns a documented example (or, with `null`, the documented parameters) into an executable
 * request. Returns null when no reproducible request can be built.
 */
export type RequestMaterializer = (
  contract: DocumentationContract,
  example: RequestInput | null,
) => MaterializedRequest | null;

export interface ProbePlanningOptions {
  /** Request materialization; defaults to the built-in REST builder. */
  materialize?: RequestMaterializer;
  /** Plugin probe providers; their probes join fair selection under the same global cap. */
  pluginProbes?: PluginProbeGenerator;
  /** Names an authentication provider owns; like configured credentials, probes never alter them. */
  credentialNames?: CredentialNames;
  /** Available plugin authentication providers, used by explicit security-scheme mappings. */
  authenticationProviders?: SecurityProviderInventory;
  /** Pre-resolved operation security, when the caller needs operation-specific materialization. */
  security?: OperationSecurityResolution;
}

export const BUILT_IN_PROBE_FAMILIES = [
  'optional-omission',
  'required-omission',
  'boolean-toggle',
  'documented-enum',
  'invalid-enum',
  'documented-boundary',
] as const;

const INVALID_ENUM_SENTINEL = '__DOC_VALIDATOR_INVALID_ENUM__';

function invalidEnumValues(
  parameter: ParameterContract,
): Array<{ value: string | number; label: string }> {
  if (!['integer', 'number'].includes(parameter.type)) {
    return [{ value: INVALID_ENUM_SENTINEL, label: 'sentinel' }];
  }

  const documentedNumbers = (parameter.allowedValues ?? [])
    .map(Number)
    .filter(Number.isFinite);
  const min =
    parameter.min != null && Number.isFinite(Number(parameter.min))
      ? Number(parameter.min)
      : documentedNumbers.length
        ? Math.min(...documentedNumbers)
        : undefined;
  const max =
    parameter.max != null && Number.isFinite(Number(parameter.max))
      ? Number(parameter.max)
      : documentedNumbers.length
        ? Math.max(...documentedNumbers)
        : undefined;
  const step = 1;
  const candidates = [
    ...(min === undefined ? [] : [{ value: min - step, label: 'below-min' }]),
    ...(max === undefined ? [] : [{ value: max + step, label: 'above-max' }]),
  ];
  if (!candidates.length) {
    let value = 0;
    while (documentedNumbers.includes(value)) value += step;
    candidates.push({ value, label: 'numeric' });
  }
  return candidates.filter(
    (candidate, index) =>
      !parameter.allowedValues.map(Number).includes(candidate.value) &&
      candidates.findIndex((other) => other.value === candidate.value) ===
        index,
  );
}

function setQuery(url: string, name: string, value: JsonValue): string {
  const u = new URL(url);
  u.searchParams.set(name, String(value));
  return u.toString();
}

function deleteQuery(url: string, name: string): string {
  const u = new URL(url);
  u.searchParams.delete(name);
  return u.toString();
}

function replacePathParam(
  path: string,
  name: string,
  value: JsonValue,
): string {
  return path
    .replace(
      new RegExp(`\\{${name}\\}`, 'g'),
      encodeURIComponent(String(value)),
    )
    .replace(
      new RegExp(`:${name}(?=\\/|$)`, 'g'),
      encodeURIComponent(String(value)),
    );
}

/** Values for documented path and query parameters, chosen the way the built-in baseline chooses them. */
export function selectedParameterValues(
  contract: DocumentationContract,
): Array<{ name: string; location: string; value: JsonValue }> {
  return (contract.parameters ?? []).flatMap((p) => {
    if (p.location === 'path') {
      const value = p.example ?? p.default;
      return value == null
        ? []
        : [{ name: p.name, location: p.location, value }];
    }
    if (p.location === 'query') {
      const value = p.example ?? p.default ?? p.allowedValues?.[0];
      return value != null &&
        (p.required || p.example != null || p.default != null)
        ? [{ name: p.name, location: p.location, value }]
        : [];
    }
    return [];
  });
}

/** The built-in REST request builder. */
export function defaultRequestMaterializer(
  config: ProbeConfig,
): RequestMaterializer {
  return (contract, example) => {
    const request = example
      ? materializeRequest(example, contract.endpoint, config)
      : synthesizedBaseline(contract, config);
    if (!request || requestHasBody(request)) return request;
    const body = documentedJsonBody(contract, request.headers);
    if (body) {
      request.body = JSON.stringify(body.example);
      if (!hasHeader(request.headers, 'content-type'))
        request.headers['Content-Type'] = body.mediaType;
    }
    return request;
  };
}

function synthesizedBaseline(
  contract: DocumentationContract,
  config: ProbeConfig,
): MaterializedRequest | null {
  if (!contract.endpoint) return null;
  const parameters = contract.parameters ?? [];

  const selected = synthesizedParameterValues(parameters);
  if (!selected) return null;

  let endpointPath = contract.endpoint.path;
  for (const p of parameters.filter((p) => p.location === 'path')) {
    const value = selected.get(p);
    if (value != null)
      endpointPath = replacePathParam(endpointPath, p.name, value);
  }

  const base = materializeRequest(
    { method: contract.endpoint.method, url: endpointPath },
    contract.endpoint,
    config,
  );
  for (const p of parameters.filter((p) => p.location === 'query')) {
    const value = selected.get(p);
    if (
      value != null &&
      (p.required || p.example != null || p.default != null)
    ) {
      base.url = setQuery(base.url, p.name, value);
    }
  }
  for (const p of parameters.filter((p) => p.location === 'header')) {
    const value = selected.get(p);
    if (
      value != null &&
      (p.required || p.example != null || p.default != null) &&
      !hasHeader(base.headers, p.name)
    )
      base.headers[p.name] = String(value);
  }
  const cookies = parameters
    .filter((p) => p.location === 'cookie')
    .flatMap((p) => {
      const value = selected.get(p);
      return value != null &&
        (p.required || p.example != null || p.default != null)
        ? [`${p.name}=${String(value)}`]
        : [];
    });
  if (cookies.length && !hasHeader(base.headers, 'cookie'))
    base.headers.Cookie = cookies.join('; ');
  return base;
}

const JSON_MEDIA_TYPE = /^application\/(?:[\w.+-]+\+)?json(?:\s*;.*)?$/i;

function mediaTypeEssence(mediaType: string): string {
  return mediaType.split(';', 1)[0].trim().toLowerCase();
}

function requestHasBody(request: MaterializedRequest | null): boolean {
  return (
    request?.body !== undefined && request.body !== null && request.body !== ''
  );
}

/**
 * The documented JSON example of a required request body, with its media type, or undefined when the
 * body is optional or no JSON media type carries an example. Only JSON is serialized; other media
 * types are not synthesized.
 */
function documentedJsonBody(
  contract: DocumentationContract,
  headers: Record<string, string>,
): { mediaType: string; example: JsonValue } | undefined {
  if (contract.requestBody?.required !== true) return undefined;
  const requestedTypes = Object.entries(headers)
    .filter(([name]) => name.toLowerCase() === 'content-type')
    .map(([, value]) => mediaTypeEssence(value));
  const content = contract.requestBody.content.find(
    (entry) =>
      JSON_MEDIA_TYPE.test(entry.mediaType) &&
      entry.example !== undefined &&
      requestedTypes.every(
        (type) => type === mediaTypeEssence(entry.mediaType),
      ),
  );
  return content
    ? { mediaType: content.mediaType, example: content.example as JsonValue }
    : undefined;
}

function missingRequiredBody(contract: DocumentationContract): string {
  const mediaTypes = (contract.requestBody?.content ?? []).map(
    (entry) => entry.mediaType,
  );
  const label = contract.endpoint
    ? `${contract.endpoint.method} ${contract.endpoint.path}`
    : 'The operation';
  return `${label} requires a request body${mediaTypes.length ? ` (${mediaTypes.join(', ')})` : ''}, and no request example or compatible documented JSON body supplies one, so no request was planned. Add a compatible JSON example or a request example that includes its body.`;
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const normalized = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === normalized);
}

function synthesizedParameterValues(
  parameters: ParameterContract[],
): Map<ParameterContract, JsonValue> | null {
  const selected = new Map<ParameterContract, JsonValue>();
  for (const parameter of parameters) {
    const value =
      parameter.example ?? parameter.default ?? parameter.allowedValues?.[0];
    if (value == null) {
      if (parameter.required) return null;
      continue;
    }
    if (parameter.required && !REQUEST_LOCATIONS.has(parameter.location ?? ''))
      return null;
    selected.set(parameter, value);
  }
  return selected;
}

/** A bound a boundary probe can send: a finite number, or text that is exactly a decimal number. */
function isNumericBound(value: JsonValue): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  return (
    typeof value === 'string' &&
    /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value.trim()) &&
    Number.isFinite(Number(value))
  );
}

interface ProtectedCredentials {
  /** Query names that carry a credential, with why. */
  query: Map<string, string>;
  /** Header names (lowercase) that carry a credential, with why. */
  headers: Map<string, string>;
}

/**
 * Names that carry a credential: configured authentication (after scheme resolution, so bearer,
 * basic, api-key and cookie credentials are headers or query parameters here), names an
 * authentication provider owns, and documented or baseline values that are credential placeholders.
 */
function protectedCredentials(
  baseline: MaterializedRequest,
  contract: DocumentationContract,
  config: ProbeConfig,
  credentialNames?: CredentialNames,
): ProtectedCredentials {
  const query = new Map<string, string>();
  const headers = new Map<string, string>();
  for (const name of [
    ...Object.keys(config.auth?.query ?? {}),
    ...(credentialNames?.query ?? []),
  ])
    query.set(name, 'it is a configured credential');
  for (const name of [
    ...Object.keys(config.auth?.headers ?? {}),
    ...(credentialNames?.headers ?? []),
  ])
    headers.set(name.toLowerCase(), 'it is a configured credential');
  for (const [name, value] of new URL(baseline.url).searchParams) {
    if (!query.has(name) && isCredentialPlaceholder(value))
      query.set(name, 'its documented value is a credential placeholder');
  }
  for (const [name, value] of Object.entries(baseline.headers ?? {})) {
    if (!headers.has(name.toLowerCase()) && isCredentialPlaceholder(value))
      headers.set(
        name.toLowerCase(),
        'its documented value is a credential placeholder',
      );
  }
  for (const p of contract.parameters ?? []) {
    if (
      ![p.example, p.default].some(
        (value) => typeof value === 'string' && isCredentialPlaceholder(value),
      )
    )
      continue;
    if (p.location === 'query' && !query.has(p.name))
      query.set(p.name, 'its documented value is a credential placeholder');
    if (p.location === 'header' && !headers.has(p.name.toLowerCase()))
      headers.set(
        p.name.toLowerCase(),
        'its documented value is a credential placeholder',
      );
  }
  return { query, headers };
}

function headerValue(
  request: MaterializedRequest,
  lowerName: string,
): string | undefined {
  return Object.entries(request.headers ?? {}).find(
    ([name]) => name.toLowerCase() === lowerName,
  )?.[1];
}

/**
 * What a probe's request does to credentials, compared with the baseline it was derived from: a
 * protected query parameter or header that is removed, added, or set to a different value.
 */
function credentialChanges(
  request: MaterializedRequest,
  baseline: MaterializedRequest,
  credentials: ProtectedCredentials,
): string[] {
  const before = new URL(baseline.url).searchParams;
  const after = new URL(request.url).searchParams;
  const changes: string[] = [];
  for (const [name, reason] of credentials.query) {
    if (
      JSON.stringify(before.getAll(name)) !== JSON.stringify(after.getAll(name))
    )
      changes.push(`query parameter ${name} (${reason})`);
  }
  for (const [name, reason] of credentials.headers) {
    if (headerValue(baseline, name) !== headerValue(request, name))
      changes.push(`header ${name} (${reason})`);
  }
  return changes;
}

/**
 * Probes never remove or alter a credential: that would send unauthenticated traffic, which is
 * authentication-bypass testing. The decision compares each probe's actual request with the
 * baseline, so it holds for built-in and plugin probes alike, whatever parameter a probe claims as
 * its basis. A probe that drops an unresolved placeholder the baseline still carries is held back
 * the same way. Such probes stay visible as omissions with their reason.
 */
function protectCredentials(
  cases: VerificationCase[],
  baseline: MaterializedRequest,
  contract: DocumentationContract,
  config: ProbeConfig,
  credentialNames?: CredentialNames,
) {
  const credentials = protectedCredentials(
    baseline,
    contract,
    config,
    credentialNames,
  );
  const baselineUnresolved = hasUnresolvedPlaceholder(baseline);
  const kept: VerificationCase[] = [];
  const protectedCases: VerificationCase[] = [];
  const omissionReasons: Record<string, string> = {};
  for (const testCase of cases) {
    const changes = credentialChanges(testCase.request, baseline, credentials);
    if (changes.length) {
      protectedCases.push(testCase);
      omissionReasons[testCase.id] =
        `Not planned: the probe would remove or alter a credential: ${changes.join('; ')}. Probes never remove or alter credentials.`;
    } else if (
      baselineUnresolved &&
      !hasUnresolvedPlaceholder(testCase.request)
    ) {
      protectedCases.push(testCase);
      omissionReasons[testCase.id] =
        'Not planned: the baseline request has an unresolved credential placeholder that this probe would drop.';
    } else {
      kept.push(testCase);
    }
  }
  return { kept, protectedCases, omissionReasons };
}

function requestHasQuery(url: string, name: string): boolean {
  return new URL(url).searchParams.has(name);
}

function generatedCase({
  id,
  rule,
  p,
  value,
  request,
  expectedAcceptance = 'accepted',
  extraExpectation = {},
}: {
  id: string;
  rule: string;
  p: ParameterContract;
  value?: JsonValue;
  request: MaterializedRequest;
  expectedAcceptance?: string;
  extraExpectation?: JsonRecord;
}): VerificationCase {
  return {
    id,
    rule,
    source: p.evidence,
    parameter: p.name,
    probe: { parameter: p.name, value, location: p.location },
    expectedAcceptance,
    expectation: {
      kind: rule,
      parameter: p.name,
      value,
      expectedAcceptance,
      ...extraExpectation,
    },
    request,
  };
}

/**
 * Round-robin across probe families so no family starves another under the cap. Built-in families
 * come first, then plugin families in the order they appear.
 */
function selectFairly(
  cases: VerificationCase[],
  limit: number,
): VerificationCase[] {
  if (cases.length <= limit) return cases;
  const order: string[] = [...BUILT_IN_PROBE_FAMILIES];
  for (const testCase of cases)
    if (!order.includes(testCase.rule)) order.push(testCase.rule);
  const groups = new Map(
    order.map((rule) => [rule, cases.filter((c) => c.rule === rule)]),
  );
  const selected: VerificationCase[] = [];
  let round = 0;
  while (selected.length < limit) {
    let added = false;
    for (const rule of order) {
      const item = groups.get(rule)?.[round];
      if (item && selected.length < limit) {
        selected.push(item);
        added = true;
      }
    }
    if (!added) break;
    round += 1;
  }
  return selected;
}

export function generateVerificationCases(
  contract: DocumentationContract,
  config: ProbeConfig,
  options: ProbePlanningOptions = {},
): ProbePlan {
  const defaultProviders: SecurityProviderInventory = {
    names: new Set(
      config.auth.type === 'plugin' && config.auth.provider
        ? [config.auth.provider]
        : [],
    ),
    credentialNames: new Map(
      config.auth.type === 'plugin' && config.auth.provider
        ? [
            [
              config.auth.provider,
              options.credentialNames ?? { headers: [], query: [] },
            ],
          ]
        : [],
    ),
  };
  const security =
    options.security ??
    resolveOperationSecurity(
      contract,
      config,
      options.authenticationProviders ?? defaultProviders,
    );
  const effectiveSecurity =
    security.status === 'unsatisfied' && config.probe.unauthenticatedNegatives
      ? negativeSecurityProbe(security)
      : security;
  try {
    return planVerificationCases(
      contract,
      config,
      options.materialize ??
        defaultRequestMaterializer({
          ...config,
          auth: effectiveSecurity.authentication,
        }),
      options.pluginProbes,
      options.credentialNames,
      effectiveSecurity,
    );
  } catch (error) {
    if (error instanceof PluginExtensionError) {
      return {
        baseline: null,
        cases: [],
        blockedReason: `Unable to construct a request: ${error.message}`,
      };
    }
    // A relative endpoint path cannot become a request URL without a configured API base URL.
    if (!(error instanceof TypeError)) throw error;
    return {
      baseline: null,
      cases: [],
      blockedReason: config.apiBaseUrl
        ? `Unable to construct a request URL from documented evidence: ${error.message}`
        : 'Unable to construct a request URL: the documented request has no absolute URL and no apiBaseUrl is configured.',
    };
  }
}

function planVerificationCases(
  contract: DocumentationContract,
  config: ProbeConfig,
  materialize: RequestMaterializer,
  pluginProbes?: PluginProbeGenerator,
  credentialNames?: CredentialNames,
  security?: OperationSecurityResolution,
): ProbePlan {
  // No source supplied a contract, so any request would be a guess; list the operation instead.
  if (contract.planningBlock)
    return {
      baseline: null,
      cases: [],
      blockedReason: contract.planningBlock.reason,
    };
  if (security?.status === 'unsatisfied')
    return {
      baseline: null,
      cases: [],
      blockedReason: `Declared security requirements cannot be satisfied by configured credentials: ${security.schemes.join(', ')}.`,
      notRun: {
        reason: 'security-unsatisfied',
        schemes: [...security.schemes],
      },
      security: {
        status: security.status,
        schemes: [...security.schemes],
        mappings: [...security.mappings],
      },
    };
  const synthesisBlocked = synthesizedBaselineBlocker(contract);
  if (synthesisBlocked)
    return { baseline: null, cases: [], blockedReason: synthesisBlocked };
  const requiredBody = contract.requestBody?.required === true;
  const candidates = (
    contract.sampleRequests?.length ? contract.sampleRequests : [null]
  ).map((sample, index) => ({
    id: `documented-example-${index + 1}`,
    rule: 'documented-example',
    source: sample?.evidence ?? contract.endpoint?.evidence,
    expectedAcceptance: 'accepted',
    expectation: {
      kind: 'documented-example',
      expectedAcceptance: 'accepted',
      description:
        'Published example should execute successfully and satisfy the documented generic success contract.',
    },
    request: materialize(contract, sample),
  }));
  const documentedCases = requiredBody
    ? candidates.filter(({ request }) => requestHasBody(request))
    : candidates;
  const baseline = documentedCases[0]?.request;
  if (!baseline)
    return {
      baseline: null,
      cases: [],
      blockedReason: requiredBody
        ? missingRequiredBody(contract)
        : 'Unable to construct a reproducible baseline request from documented evidence.',
    };

  if (security?.status === 'negative-probe') {
    return {
      baseline,
      cases: documentedCases.map((testCase): VerificationCase => ({
        ...testCase,
        rule: 'unauthenticated-security-negative',
        expectedAcceptance: 'rejected',
        expectation: {
          kind: 'unauthenticated-security-negative',
          expectedAcceptance: 'rejected',
          description: `Request without a credential satisfying ${security.schemes.join(', ')} should be rejected.`,
        },
        request: testCase.request ?? baseline,
      })),
      generatedTotal: 0,
      generatedSelected: 0,
      omitted: [],
      omissionReasons: {},
      security: {
        status: security.status,
        schemes: [...security.schemes],
        mappings: [],
      },
    };
  }

  const sensitiveNames = new Set(
    config.redaction?.sensitiveNames?.map((name) => name.toLowerCase()),
  );
  // A case ID names files and links, so a sensitive parameter's value must not be part of it.
  const valueSlug = (name: string, value: JsonValue, index: number): string =>
    sensitiveNames.has(name.toLowerCase())
      ? String(index + 1)
      : slugify(typeof value === 'object' ? JSON.stringify(value) : value);
  const generated: VerificationCase[] = [];
  const queryParams = (contract.parameters ?? []).filter(
    (p) => p.location === 'query',
  );

  if (config.probe.testOptionalOmission) {
    for (const p of queryParams.filter((p) => p.required === false)) {
      if (!requestHasQuery(baseline.url, p.name)) continue;
      generated.push(
        generatedCase({
          id: `omit-${slugify(p.name)}`,
          rule: 'optional-omission',
          p,
          request: {
            ...deepClone(baseline),
            url: deleteQuery(baseline.url, p.name),
          },
          extraExpectation: {
            description: `Parameter ${p.name} is documented optional; omission should remain accepted.`,
          },
        }),
      );
    }
  }

  if (config.probe.testRequiredOmission) {
    for (const p of queryParams.filter((p) => p.required === true)) {
      if (!requestHasQuery(baseline.url, p.name)) continue;
      generated.push(
        generatedCase({
          id: `omit-required-${slugify(p.name)}`,
          rule: 'required-omission',
          p,
          expectedAcceptance: 'rejected',
          request: {
            ...deepClone(baseline),
            url: deleteQuery(baseline.url, p.name),
          },
          extraExpectation: {
            description: `Parameter ${p.name} is documented required; omission should not be accepted normally.`,
          },
        }),
      );
    }
  }

  if (config.probe.testBooleans) {
    for (const p of queryParams.filter((p) => p.type === 'boolean')) {
      const current = new URL(baseline.url).searchParams.get(p.name);
      const values =
        current == null
          ? ['true', 'false']
          : ['true', 'false'].filter(
              (value) => value !== String(current).toLowerCase(),
            );
      for (const value of values) {
        generated.push(
          generatedCase({
            id: `boolean-${slugify(p.name)}-${value}`,
            rule: 'boolean-toggle',
            p,
            value,
            request: {
              ...deepClone(baseline),
              url: setQuery(baseline.url, p.name, value),
            },
            extraExpectation: {
              description: `Documented boolean value ${p.name}=${value} should be accepted.`,
            },
          }),
        );
      }
    }
  }

  if (config.probe.testEnums) {
    for (const p of queryParams.filter((p) => p.allowedValues?.length)) {
      const current = new URL(baseline.url).searchParams.get(p.name);
      for (const [index, value] of unique(p.allowedValues)
        .filter((v) => String(v) !== current)
        .entries()) {
        generated.push(
          generatedCase({
            id: `enum-${slugify(p.name)}-${valueSlug(p.name, value, index)}`,
            rule: 'documented-enum',
            p,
            value,
            request: {
              ...deepClone(baseline),
              url: setQuery(baseline.url, p.name, value),
            },
            extraExpectation: {
              description: `Documented enum value ${p.name}=${value} should be accepted.`,
            },
          }),
        );
      }
    }
  }

  if (config.probe.testInvalidEnums) {
    for (const p of queryParams.filter((p) => p.allowedValues?.length)) {
      for (const { value, label } of invalidEnumValues(p)) {
        generated.push(
          generatedCase({
            id: `invalid-enum-${slugify(p.name)}-${label}`,
            rule: 'invalid-enum',
            p,
            value,
            expectedAcceptance: 'rejected',
            request: {
              ...deepClone(baseline),
              url: setQuery(baseline.url, p.name, value),
            },
            extraExpectation: {
              description: `A deterministic same-type value outside the documented enum for ${p.name} should not be accepted normally.`,
            },
          }),
        );
      }
    }
  }

  const omissionReasons: Record<string, string> = {};
  // Documented bounds that are not finite numbers stay in the contract for review, but are never sent.
  const unplannedBounds: VerificationCase[] = [];
  if (config.probe.testDocumentedBounds) {
    for (const p of queryParams) {
      for (const [bound, value] of [
        ['min', p.min],
        ['max', p.max],
      ]) {
        if (value === undefined || value === null) continue;
        const testCase = generatedCase({
          id: `${bound}-${slugify(p.name)}-${valueSlug(p.name, value, 0)}`,
          rule: 'documented-boundary',
          p,
          value,
          request: {
            ...deepClone(baseline),
            url: setQuery(baseline.url, p.name, value),
          },
          extraExpectation: {
            bound,
            description: `Documented ${bound} value for ${p.name} should be accepted.`,
          },
        });
        if (isNumericBound(value)) {
          generated.push(testCase);
        } else {
          unplannedBounds.push(testCase);
          omissionReasons[testCase.id] =
            `Not planned: the documented ${bound} for ${p.name} (${JSON.stringify(value)}) is not a finite number, so it is kept for review rather than sent.`;
        }
      }
    }
  }

  // Plugin probes that repeat a documented or built-in request are dropped, never sent twice.
  const pluginOmitted: VerificationCase[] = [];
  if (pluginProbes) {
    const contributed = pluginProbes(contract, baseline);
    const seen = new Map(
      [...documentedCases, ...generated].map((testCase) => [
        requestSignature(testCase.request),
        testCase.id,
      ]),
    );
    for (const testCase of contributed.cases) {
      const signature = requestSignature(testCase.request);
      const duplicate = seen.get(signature);
      if (duplicate) {
        pluginOmitted.push(testCase);
        omissionReasons[testCase.id] =
          `Not selected: the request duplicates ${duplicate}.`;
        continue;
      }
      seen.set(signature, testCase.id);
      generated.push(testCase);
    }
    for (const { testCase, reason } of contributed.omitted) {
      pluginOmitted.push(testCase);
      omissionReasons[testCase.id] = reason;
    }
  }

  const credentials = protectCredentials(
    generated,
    baseline,
    contract,
    config,
    credentialNames,
  );
  Object.assign(omissionReasons, credentials.omissionReasons);
  const limited = selectFairly(
    credentials.kept,
    config.probe.maxGeneratedPerEndpoint,
  );
  const originMismatch = serverOriginMismatch(
    contract.servers,
    config.apiBaseUrl,
  );
  const executionBlock = originMismatch
    ? {
        code: originMismatch.code,
        reason: originMismatch.reason,
      }
    : undefined;
  return {
    baseline,
    cases: [...documentedCases, ...limited].map((testCase) =>
      executionBlock ? { ...testCase, executionBlock } : testCase,
    ),
    blockedReason: null,
    generatedTotal:
      generated.length + pluginOmitted.length + unplannedBounds.length,
    generatedSelected: limited.length,
    omitted: [
      ...unplannedBounds,
      ...credentials.protectedCases,
      ...credentials.kept.filter((testCase) => !limited.includes(testCase)),
      ...pluginOmitted,
    ],
    omissionReasons,
    security: security
      ? {
          status: security.status,
          schemes: [...security.schemes],
          mappings: [...security.mappings],
        }
      : undefined,
  };
}
