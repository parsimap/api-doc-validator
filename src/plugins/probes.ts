import { canonicalJson, operationId } from '../evidence/identity.js';
import type {
  ProbeDefinition,
  ProbeProviderDefinition,
} from '../extension/model.js';
import { plainDataIssues } from '../extension/validate.js';
import type {
  DocumentationContract,
  JsonRecord,
  MaterializedRequest,
  VerificationCase,
} from '../types.js';
import { isLikelyWriteMethod, slugify } from '../util.js';
import {
  PluginExtensionError,
  invalidOutput,
  invokePlugin,
  type PluginDiagnostics,
} from './diagnostics.js';
import type { Registered } from './registry.js';

/** Default per-provider, per-operation probe bound; \`probe.maxProbesPerProvider\` overrides it. */
export const DEFAULT_MAX_PROBES_PER_PROVIDER = 4;

const PROBE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export interface PluginProbes {
  cases: VerificationCase[];
  omitted: Array<{ testCase: VerificationCase; reason: string }>;
}

export type PluginProbeGenerator = (
  contract: DocumentationContract,
  baseline: MaterializedRequest,
) => PluginProbes;

function frozen<T>(value: T): T {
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

/** Checks one probe against its contract and baseline: identity, documented basis, safety, and change. */
export function probeDefinitionIssues(
  probe: ProbeDefinition,
  contract: DocumentationContract,
  baseline: MaterializedRequest,
): string[] {
  if (!probe || typeof probe !== 'object' || Array.isArray(probe))
    return ['each probe must be an object'];
  const plain = plainDataIssues(probe);
  if (plain.length)
    return plain.map((issue) => `${issue.path || '/'}: ${issue.message}`);
  const issues: string[] = [];
  const label = typeof probe.id === 'string' ? probe.id : '?';
  if (typeof probe.id !== 'string' || !PROBE_ID.test(probe.id))
    issues.push(`probe ${label}: id must be a stable lowercase identifier`);
  if (typeof probe.reason !== 'string' || !probe.reason.trim())
    issues.push(`probe ${label}: reason is required`);
  if (!['accepted', 'rejected'].includes(probe.expectedAcceptance))
    issues.push(
      `probe ${label}: expectedAcceptance must be accepted or rejected`,
    );

  const parameters = probe.basis?.parameters ?? [];
  const examples = probe.basis?.examples ?? [];
  if (!parameters.length && !examples.length)
    issues.push(
      `probe ${label}: basis must name documented parameters or request examples`,
    );
  const documented = new Set(
    (contract.parameters ?? []).map((parameter) => parameter.name),
  );
  for (const name of parameters)
    if (!documented.has(name))
      issues.push(
        `probe ${label}: basis parameter "${name}" is not documented`,
      );
  for (const index of examples) {
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= (contract.sampleRequests?.length ?? 0)
    )
      issues.push(`probe ${label}: basis example ${index} does not exist`);
  }

  const write = isLikelyWriteMethod(baseline.method);
  if (probe.safety !== 'read-only' && probe.safety !== 'state-changing')
    issues.push(`probe ${label}: safety must be read-only or state-changing`);
  else if ((probe.safety === 'state-changing') !== write)
    issues.push(
      `probe ${label}: safety "${probe.safety}" does not match the ${baseline.method} baseline`,
    );

  const change = probe.change;
  if (
    !change ||
    typeof change !== 'object' ||
    Array.isArray(change) ||
    !Object.keys(change).length
  ) {
    issues.push(
      `probe ${label}: change must modify the query, headers, or body`,
    );
    return issues;
  }
  const unknown = Object.keys(change).filter(
    (key) => !['query', 'headers', 'body'].includes(key),
  );
  if (unknown.length)
    issues.push(`probe ${label}: unknown change fields: ${unknown.join(', ')}`);
  for (const [name, value] of Object.entries(change.query ?? {})) {
    if (value !== null && typeof value !== 'string')
      issues.push(`probe ${label}: query.${name} must be a string or null`);
  }
  for (const [name, value] of Object.entries(change.headers ?? {})) {
    if (!HEADER_NAME.test(name))
      issues.push(`probe ${label}: invalid header name ${name}`);
    if (value !== null && (typeof value !== 'string' || /[\r\n]/.test(value)))
      issues.push(
        `probe ${label}: headers.${name} must be a single-line string or null`,
      );
  }
  if (
    change.body !== undefined &&
    ['GET', 'HEAD'].includes(baseline.method.toUpperCase())
  )
    issues.push(
      `probe ${label}: a ${baseline.method} probe cannot carry a body`,
    );
  return issues;
}

function applyChange(
  baseline: MaterializedRequest,
  probe: ProbeDefinition,
): MaterializedRequest {
  const url = new URL(baseline.url);
  for (const [name, value] of Object.entries(probe.change.query ?? {})) {
    if (value === null) url.searchParams.delete(name);
    else url.searchParams.set(name, value);
  }
  const headers = { ...baseline.headers };
  for (const [name, value] of Object.entries(probe.change.headers ?? {})) {
    for (const key of Object.keys(headers))
      if (key.toLowerCase() === name.toLowerCase()) delete headers[key];
    if (value !== null) headers[name] = value;
  }
  return {
    ...structuredClone(baseline),
    url: url.toString(),
    headers,
    ...(probe.change.body !== undefined
      ? { body: structuredClone(probe.change.body) }
      : {}),
  };
}

/** A request's identity for deduplication: method, URL with sorted query, headers (names case-insensitive), and body. */
export function requestSignature(request: MaterializedRequest): string {
  const url = new URL(request.url);
  url.searchParams.sort();
  const headers = Object.fromEntries(
    Object.entries(request.headers ?? {}).map(([name, value]) => [
      name.toLowerCase(),
      value,
    ]),
  );
  return canonicalJson({
    method: request.method.toUpperCase(),
    url: url.toString(),
    headers,
    body: request.body ?? null,
  });
}

function probeCase(
  entry: Registered<ProbeProviderDefinition>,
  probe: ProbeDefinition,
  baseline: MaterializedRequest,
): VerificationCase {
  const pluginName = entry.plugin.name;
  const provider = entry.definition.name;
  const origin = {
    plugin: pluginName,
    pluginVersion: entry.plugin.version,
    provider,
    probeId: probe.id,
  };
  const basis = {
    parameters: [...(probe.basis.parameters ?? [])],
    examples: [...(probe.basis.examples ?? [])],
  };
  return {
    id: `plugin-${slugify(pluginName)}-${slugify(provider)}-${probe.id}`,
    rule: `plugin:${provider}`,
    source: {
      class: 'plugin-probe',
      source: `plugin:${pluginName}/${provider}#${probe.id}`,
    },
    parameter: basis.parameters[0],
    probe: {
      ...origin,
      safety: probe.safety,
      basis,
      change: structuredClone(probe.change),
    } as unknown as JsonRecord,
    expectedAcceptance: probe.expectedAcceptance,
    expectation: {
      kind: `plugin:${provider}`,
      expectedAcceptance: probe.expectedAcceptance,
      description: probe.reason,
      ...origin,
      basis,
    } as JsonRecord,
    request: applyChange(baseline, probe),
  };
}

/**
 * Generates plugin probes for one operation. Each provider is bounded, every probe is validated
 * against the documented contract and the baseline, and a failing provider contributes nothing.
 */
export function createPluginProbeGenerator(
  providers: ReadonlyArray<Registered<ProbeProviderDefinition>>,
  maxProbesPerProvider = DEFAULT_MAX_PROBES_PER_PROVIDER,
  diagnostics?: PluginDiagnostics,
): PluginProbeGenerator {
  return (contract, baseline) => {
    const output: PluginProbes = { cases: [], omitted: [] };
    const operation = contract.endpoint
      ? operationId(contract.endpoint.method, contract.endpoint.path)
      : undefined;
    for (const entry of providers) {
      const { definition, plugin } = entry;
      const extension = {
        kind: 'probe-provider' as const,
        name: definition.name,
      };
      try {
        const probes = invokePlugin(plugin, extension, 'generate', () =>
          definition.generate(
            frozen({
              operation: {
                id: operation ?? '',
                method: contract.endpoint?.method ?? '',
                path: contract.endpoint?.path ?? '',
              },
              contract,
              baseline,
            }),
          ),
        );
        if (!Array.isArray(probes))
          throw invalidOutput(
            plugin,
            extension,
            'generate',
            'generate must return an array of probes',
          );
        const issues = probes.flatMap((probe) =>
          probeDefinitionIssues(probe, contract, baseline),
        );
        const ids = probes.map((probe) => probe?.id);
        if (new Set(ids).size !== ids.length)
          issues.push('probe ids must be unique within a provider');
        if (issues.length)
          throw invalidOutput(plugin, extension, 'generate', issues.join('; '));
        const limit = Math.min(
          definition.maxProbes ?? maxProbesPerProvider,
          maxProbesPerProvider,
        );
        probes.forEach((probe, index) => {
          const testCase = probeCase(entry, probe, baseline);
          if (index < limit) output.cases.push(testCase);
          else
            output.omitted.push({
              testCase,
              reason: `Not selected: provider ${definition.name} is limited to ${limit} probes per operation.`,
            });
        });
      } catch (error) {
        if (!(error instanceof PluginExtensionError)) throw error;
        diagnostics?.record(
          error,
          'The provider contributed no probes for this operation.',
          { operationId: operation },
        );
      }
    }
    return output;
  };
}
