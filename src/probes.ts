import { deepClone, slugify, unique } from './util.js';
import { materializeRequest } from './http.js';
import { PluginExtensionError } from './plugins/diagnostics.js';
import { requestSignature, type PluginProbeGenerator } from './plugins/probes.js';
import type { DocumentationContract, JsonRecord, JsonValue, MaterializedRequest, ParameterContract, ProbePlan, ProbeSettings, RequestInput, RequestSettings, ValidatorConfig, VerificationCase } from './types.js';

type ProbeConfig = Pick<ValidatorConfig, 'docsRoot' | 'apiBaseUrl' | 'auth'> & {
  request: Pick<RequestSettings, 'userAgent'>;
  probe: ProbeSettings;
};

/**
 * Turns a documented example (or, with `null`, the documented parameters) into an executable
 * request. Returns null when no reproducible request can be built.
 */
export type RequestMaterializer = (contract: DocumentationContract, example: RequestInput | null) => MaterializedRequest | null;

export interface ProbePlanningOptions {
  /** Request materialization; defaults to the built-in REST builder. */
  materialize?: RequestMaterializer;
  /** Plugin probe providers; their probes join fair selection under the same global cap. */
  pluginProbes?: PluginProbeGenerator;
}

export const BUILT_IN_PROBE_FAMILIES = ['optional-omission', 'required-omission', 'boolean-toggle', 'documented-enum', 'invalid-enum', 'documented-boundary'] as const;

const INVALID_ENUM_SENTINEL = '__DOC_VALIDATOR_INVALID_ENUM__';

function invalidEnumValues(parameter: ParameterContract): Array<{ value: string | number; label: string }> {
  if (!['integer', 'number'].includes(parameter.type)) {
    return [{ value: INVALID_ENUM_SENTINEL, label: 'sentinel' }];
  }

  const documentedNumbers = (parameter.allowedValues ?? [])
    .map(Number)
    .filter(Number.isFinite);
  const min = parameter.min != null && Number.isFinite(Number(parameter.min)) ? Number(parameter.min)
    : (documentedNumbers.length ? Math.min(...documentedNumbers) : undefined);
  const max = parameter.max != null && Number.isFinite(Number(parameter.max)) ? Number(parameter.max)
    : (documentedNumbers.length ? Math.max(...documentedNumbers) : undefined);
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
  return candidates.filter((candidate, index) =>
    !parameter.allowedValues.map(Number).includes(candidate.value)
    && candidates.findIndex((other) => other.value === candidate.value) === index);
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

function replacePathParam(path: string, name: string, value: JsonValue): string {
  return path
    .replace(new RegExp(`\\{${name}\\}`, 'g'), encodeURIComponent(String(value)))
    .replace(new RegExp(`:${name}(?=\\/|$)`, 'g'), encodeURIComponent(String(value)));
}

/** Values for documented path and query parameters, chosen the way the built-in baseline chooses them. */
export function selectedParameterValues(contract: DocumentationContract): Array<{ name: string; location: string; value: JsonValue }> {
  return (contract.parameters ?? []).flatMap((p) => {
    if (p.location === 'path') {
      const value = p.example ?? p.default;
      return value == null ? [] : [{ name: p.name, location: p.location, value }];
    }
    if (p.location === 'query') {
      const value = p.example ?? p.default ?? p.allowedValues?.[0];
      return value != null && (p.required || p.example != null || p.default != null) ? [{ name: p.name, location: p.location, value }] : [];
    }
    return [];
  });
}

/** The built-in REST request builder. */
export function defaultRequestMaterializer(config: ProbeConfig): RequestMaterializer {
  return (contract, example) => example ? materializeRequest(example, contract.endpoint, config) : synthesizedBaseline(contract, config);
}

function synthesizedBaseline(contract: DocumentationContract, config: ProbeConfig): MaterializedRequest | null {
  if (!contract.endpoint) return null;

  let endpointPath = contract.endpoint.path;
  for (const p of contract.parameters.filter((p) => p.location === 'path')) {
    const value = p.example ?? p.default;
    if (value == null && p.required) return null;
    if (value != null) endpointPath = replacePathParam(endpointPath, p.name, value);
  }

  const base = materializeRequest({ method: contract.endpoint.method, url: endpointPath }, contract.endpoint, config);
  for (const p of contract.parameters.filter((p) => p.location === 'query')) {
    const value = p.example ?? p.default ?? p.allowedValues?.[0];
    if (value != null && (p.required || p.example != null || p.default != null)) {
      base.url = setQuery(base.url, p.name, value);
    }
  }
  return base;
}

/** A bound a boundary probe can send: a finite number, or text that is exactly a decimal number. */
function isNumericBound(value: JsonValue): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'string' && /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value.trim()) && Number.isFinite(Number(value));
}

function requestHasQuery(url: string, name: string): boolean {
  return new URL(url).searchParams.has(name);
}

function generatedCase({ id, rule, p, value, request, expectedAcceptance = 'accepted', extraExpectation = {} }: {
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
function selectFairly(cases: VerificationCase[], limit: number): VerificationCase[] {
  if (cases.length <= limit) return cases;
  const order: string[] = [...BUILT_IN_PROBE_FAMILIES];
  for (const testCase of cases) if (!order.includes(testCase.rule)) order.push(testCase.rule);
  const groups = new Map(order.map((rule) => [rule, cases.filter((c) => c.rule === rule)]));
  const selected: VerificationCase[] = [];
  let round = 0;
  while (selected.length < limit) {
    let added = false;
    for (const rule of order) {
      const item = groups.get(rule)?.[round];
      if (item && selected.length < limit) { selected.push(item); added = true; }
    }
    if (!added) break;
    round += 1;
  }
  return selected;
}

export function generateVerificationCases(contract: DocumentationContract, config: ProbeConfig, options: ProbePlanningOptions = {}): ProbePlan {
  try {
    return planVerificationCases(contract, config, options.materialize ?? defaultRequestMaterializer(config), options.pluginProbes);
  } catch (error) {
    if (error instanceof PluginExtensionError) {
      return { baseline: null, cases: [], blockedReason: `Unable to construct a request: ${error.message}` };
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

function planVerificationCases(contract: DocumentationContract, config: ProbeConfig, materialize: RequestMaterializer, pluginProbes?: PluginProbeGenerator): ProbePlan {
  const baseline = materialize(contract, contract.sampleRequests?.[0] ?? null);
  if (!baseline) return { baseline: null, cases: [], blockedReason: 'Unable to construct a reproducible baseline request from documented evidence.' };

  const documentedCases = (contract.sampleRequests?.length ? contract.sampleRequests : [null]).map((sample, index) => ({
    id: `documented-example-${index + 1}`,
    rule: 'documented-example',
    source: sample?.evidence ?? contract.endpoint?.evidence,
    expectedAcceptance: 'accepted',
    expectation: {
      kind: 'documented-example',
      expectedAcceptance: 'accepted',
      description: 'Published example should execute successfully and satisfy the documented generic success contract.',
    },
    request: sample ? materialize(contract, sample) : baseline,
  }));

  const generated: VerificationCase[] = [];
  const queryParams = contract.parameters.filter((p) => p.location === 'query');

  if (config.probe.testOptionalOmission) {
    for (const p of queryParams.filter((p) => p.required === false)) {
      if (!requestHasQuery(baseline.url, p.name)) continue;
      generated.push(generatedCase({
        id: `omit-${slugify(p.name)}`,
        rule: 'optional-omission',
        p,
        request: { ...deepClone(baseline), url: deleteQuery(baseline.url, p.name) },
        extraExpectation: { description: `Parameter ${p.name} is documented optional; omission should remain accepted.` },
      }));
    }
  }

  if (config.probe.testRequiredOmission) {
    for (const p of queryParams.filter((p) => p.required === true)) {
      if (!requestHasQuery(baseline.url, p.name)) continue;
      generated.push(generatedCase({
        id: `omit-required-${slugify(p.name)}`,
        rule: 'required-omission',
        p,
        expectedAcceptance: 'rejected',
        request: { ...deepClone(baseline), url: deleteQuery(baseline.url, p.name) },
        extraExpectation: { description: `Parameter ${p.name} is documented required; omission should not be accepted normally.` },
      }));
    }
  }

  if (config.probe.testBooleans) {
    for (const p of queryParams.filter((p) => p.type === 'boolean')) {
      const current = new URL(baseline.url).searchParams.get(p.name);
      const values = current == null ? ['true', 'false'] : ['true', 'false'].filter((value) => value !== String(current).toLowerCase());
      for (const value of values) {
        generated.push(generatedCase({
          id: `boolean-${slugify(p.name)}-${value}`,
          rule: 'boolean-toggle',
          p,
          value,
          request: { ...deepClone(baseline), url: setQuery(baseline.url, p.name, value) },
          extraExpectation: { description: `Documented boolean value ${p.name}=${value} should be accepted.` },
        }));
      }
    }
  }

  if (config.probe.testEnums) {
    for (const p of queryParams.filter((p) => p.allowedValues?.length)) {
      const current = new URL(baseline.url).searchParams.get(p.name);
      for (const value of unique(p.allowedValues).filter((v) => String(v) !== current)) {
        generated.push(generatedCase({
          id: `enum-${slugify(p.name)}-${slugify(typeof value === 'object' ? JSON.stringify(value) : value)}`,
          rule: 'documented-enum',
          p,
          value,
          request: { ...deepClone(baseline), url: setQuery(baseline.url, p.name, value) },
          extraExpectation: { description: `Documented enum value ${p.name}=${value} should be accepted.` },
        }));
      }
    }
  }

  if (config.probe.testInvalidEnums) {
    for (const p of queryParams.filter((p) => p.allowedValues?.length)) {
      for (const { value, label } of invalidEnumValues(p)) {
        generated.push(generatedCase({
          id: `invalid-enum-${slugify(p.name)}-${label}`,
          rule: 'invalid-enum',
          p,
          value,
          expectedAcceptance: 'rejected',
          request: { ...deepClone(baseline), url: setQuery(baseline.url, p.name, value) },
          extraExpectation: { description: `A deterministic same-type value outside the documented enum for ${p.name} should not be accepted normally.` },
        }));
      }
    }
  }

  const omissionReasons: Record<string, string> = {};
  // Documented bounds that are not finite numbers stay in the contract for review, but are never sent.
  const unplannedBounds: VerificationCase[] = [];
  if (config.probe.testDocumentedBounds) {
    for (const p of queryParams) {
      for (const [bound, value] of [['min', p.min], ['max', p.max]]) {
        if (value === undefined || value === null) continue;
        const testCase = generatedCase({
          id: `${bound}-${slugify(p.name)}-${slugify(typeof value === 'object' ? JSON.stringify(value) : value)}`,
          rule: 'documented-boundary',
          p,
          value,
          request: { ...deepClone(baseline), url: setQuery(baseline.url, p.name, value) },
          extraExpectation: { bound, description: `Documented ${bound} value for ${p.name} should be accepted.` },
        });
        if (isNumericBound(value)) {
          generated.push(testCase);
        } else {
          unplannedBounds.push(testCase);
          omissionReasons[testCase.id] = `Not planned: the documented ${bound} for ${p.name} (${JSON.stringify(value)}) is not a finite number, so it is kept for review rather than sent.`;
        }
      }
    }
  }

  // Plugin probes that repeat a documented or built-in request are dropped, never sent twice.
  const pluginOmitted: VerificationCase[] = [];
  if (pluginProbes) {
    const contributed = pluginProbes(contract, baseline);
    const seen = new Map([...documentedCases, ...generated].map((testCase) => [requestSignature(testCase.request), testCase.id]));
    for (const testCase of contributed.cases) {
      const signature = requestSignature(testCase.request);
      const duplicate = seen.get(signature);
      if (duplicate) {
        pluginOmitted.push(testCase);
        omissionReasons[testCase.id] = `Not selected: the request duplicates ${duplicate}.`;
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

  const limited = selectFairly(generated, config.probe.maxGeneratedPerEndpoint);
  return {
    baseline,
    cases: [...documentedCases, ...limited],
    blockedReason: null,
    generatedTotal: generated.length + pluginOmitted.length + unplannedBounds.length,
    generatedSelected: limited.length,
    omitted: [...unplannedBounds, ...generated.filter((testCase) => !limited.includes(testCase)), ...pluginOmitted],
    omissionReasons,
  };
}
