import path from 'node:path';
import type { EndpointContractProjection } from '../contracts/model.js';
import { collectRedactionPolicy } from '../redact.js';
import type {
  Execution,
  JsonValue,
  ResolvedValidatorConfig,
} from '../types.js';
import { isHttpSuccess, primitiveType } from '../util.js';
import { writeJson } from './write.js';
import {
  RESPONSE_CATALOG_SCHEMA_PATH,
  RESPONSE_CATALOG_SCHEMA_VERSION,
} from './artifact-schemas.js';
import { assertValidArtifact } from '../core/artifact-validation.js';
import { executionEvidenceArtifact } from './evidence-index.js';

export { RESPONSE_CATALOG_SCHEMA_VERSION } from './artifact-schemas.js';

export type AcceptanceClass =
  'accepted' | 'application-error' | 'rejected' | 'unknown';

const SAMPLE_DEPTH = 4;
const SAMPLE_STRING = 80;
const SAMPLE_KEYS = 20;

export interface DocumentedVariant {
  id: string;
  /** Status code, range (`4XX`), `default`, or `unspecified` when prose documentation names no status. */
  status: string;
  description?: string;
  mediaTypes: string[];
  schema?: JsonValue;
  fields?: Array<{ path: string; type?: string; required?: boolean }>;
  sample?: JsonValue;
  evidenceIds: string[];
}

export interface ObservedVariant {
  id: string;
  httpStatus: number;
  acceptance: AcceptanceClass;
  mediaType?: string;
  applicationStatus?: JsonValue[];
  /** Observed JSON structure: each path with its types and how many executions of the variant contained it. */
  schema: {
    executions: number;
    fields: Array<{ path: string; types: string[]; observedIn: number }>;
  };
  /** Paths present in some but not all executions of the variant. */
  conditionalFields: string[];
  sample?: JsonValue;
  /** Documented variant this observation is consistent with, when status and media type match. */
  matchesDocumented?: string;
  executions: Array<{ executionId: string; artifact: string }>;
}

export interface ResponseCatalogArtifact {
  schemaVersion: typeof RESPONSE_CATALOG_SCHEMA_VERSION;
  operationId: string;
  documented: DocumentedVariant[];
  observed: ObservedVariant[];
  summary: {
    documentedStatuses: string[];
    observedStatuses: number[];
    /** Documented statuses no execution produced. */
    documentedOnly: string[];
    /** Observed statuses no documented variant covers. */
    observedOnly: number[];
  };
}

/** A bounded preview of a payload: arrays keep one item, long strings and deep or wide objects are cut. */
export function compactSample(
  value: JsonValue | undefined,
  depth = 0,
): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string')
    return value.length > SAMPLE_STRING
      ? `${value.slice(0, SAMPLE_STRING)}…`
      : value;
  if (value === null || typeof value !== 'object') return value;
  if (depth >= SAMPLE_DEPTH) return Array.isArray(value) ? ['…'] : { '…': '…' };
  if (Array.isArray(value))
    return value.length ? [compactSample(value[0], depth + 1) ?? null] : [];
  const entries = Object.entries(value);
  const kept = entries
    .slice(0, SAMPLE_KEYS)
    .map(
      ([key, item]) => [key, compactSample(item, depth + 1) ?? null] as const,
    );
  return Object.fromEntries(
    entries.length > SAMPLE_KEYS
      ? [...kept, ['…', `${entries.length - SAMPLE_KEYS} more`]]
      : kept,
  );
}

function acceptanceClass(execution: Execution): AcceptanceClass {
  const result = execution.validation?.acceptance?.result;
  if (result === 'accepted') return 'accepted';
  if (result === 'rejected')
    return isHttpSuccess(execution.response?.status ?? 0) &&
      execution.response?.json !== undefined
      ? 'application-error'
      : 'rejected';
  return 'unknown';
}

function mediaType(execution: Execution): string | undefined {
  const value =
    execution.response?.contentType ??
    execution.response?.headers?.['content-type'];
  return typeof value === 'string' && value.trim()
    ? value.split(';')[0].trim().toLowerCase()
    : undefined;
}

function shapePaths(
  value: JsonValue | undefined,
  at = '$',
  into = new Map<string, Set<string>>(),
): Map<string, Set<string>> {
  if (value === undefined) return into;
  into.set(at, (into.get(at) ?? new Set()).add(primitiveType(value)));
  if (Array.isArray(value))
    for (const item of value)
      shapePaths(item, at === '$' ? '[]' : `${at}[]`, into);
  else if (value && typeof value === 'object')
    for (const [key, item] of Object.entries(value))
      shapePaths(item, at === '$' ? key : `${at}.${key}`, into);
  return into;
}

function statusCovers(documented: string, status: number): boolean {
  return (
    documented === String(status) ||
    documented.toUpperCase() === `${String(status)[0]}XX`
  );
}

function documentedVariants(
  contract: EndpointContractProjection,
): DocumentedVariant[] {
  if (contract.response.variants?.length) {
    return contract.response.variants.map((variant) => {
      const json =
        variant.content.find((entry) => /json/i.test(entry.mediaType)) ??
        variant.content[0];
      return {
        id: `documented:${variant.status}`,
        status: variant.status,
        description: variant.description,
        mediaTypes: variant.content.map((entry) => entry.mediaType),
        schema: json?.schema,
        sample: compactSample(json?.example),
        evidenceIds: [...variant.evidenceIds],
      };
    });
  }
  // Prose documentation rarely names statuses; its response description becomes one unspecified variant.
  if (
    !contract.response.fields.length &&
    !contract.response.examples.length &&
    !contract.response.binary
  )
    return [];
  const fieldEvidence = contract.response.fields.flatMap(
    (field) => field.evidenceIds,
  );
  const exampleEvidence = contract.response.examples.flatMap(
    (example) => example.evidenceIds,
  );
  return [
    {
      id: 'documented:unspecified',
      status: 'unspecified',
      mediaTypes: contract.response.binary?.mediaTypes ?? [],
      fields: contract.response.fields.length
        ? contract.response.fields.map((field) => ({
            path: field.path ?? field.name,
            type: field.type,
            required: field.required,
          }))
        : undefined,
      sample: compactSample(contract.response.examples[0]?.value),
      evidenceIds: [
        ...new Set([
          ...fieldEvidence,
          ...exampleEvidence,
          ...(contract.response.binary?.evidenceIds ?? []),
        ]),
      ].sort(),
    },
  ];
}

/**
 * Builds the per-operation response catalog. Documented variants come from the planning contract
 * and observed variants from executions; the two are kept apart and linked only when an observed
 * status and media type fall within a documented variant.
 */
export function buildResponseCatalog(
  operationId: string,
  contract: EndpointContractProjection,
  executions: readonly Execution[],
): ResponseCatalogArtifact {
  const documented = documentedVariants(contract);
  const groups = new Map<string, { status: number; members: Execution[] }>();
  for (const execution of executions) {
    const status = execution.response?.status;
    if (execution.response?.skipped || !status) continue;
    const applicationStatus =
      execution.validation?.acceptance?.evidence?.observed;
    const key = JSON.stringify([
      status,
      acceptanceClass(execution),
      mediaType(execution) ?? null,
      applicationStatus ?? null,
    ]);
    const group = groups.get(key);
    if (group) group.members.push(execution);
    else groups.set(key, { status, members: [execution] });
  }
  const observed = [...groups.values()]
    .map(({ status, members }): ObservedVariant => {
      const [first] = members;
      const acceptance = acceptanceClass(first);
      const type = mediaType(first);
      const counts = new Map<
        string,
        { types: Set<string>; observedIn: number }
      >();
      for (const execution of members) {
        for (const [field, types] of shapePaths(execution.response.json)) {
          const entry = counts.get(field) ?? {
            types: new Set<string>(),
            observedIn: 0,
          };
          types.forEach((entryType) => entry.types.add(entryType));
          entry.observedIn += 1;
          counts.set(field, entry);
        }
      }
      const fields = [...counts.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([field, entry]) => ({
          path: field,
          types: [...entry.types].sort(),
          observedIn: entry.observedIn,
        }));
      const applicationStatus = first.validation?.acceptance?.evidence
        ?.observed as JsonValue | undefined;
      const match =
        documented.find(
          (variant) =>
            statusCovers(variant.status, status) &&
            (!type ||
              !variant.mediaTypes.length ||
              variant.mediaTypes.includes(type)),
        ) ??
        (isHttpSuccess(status)
          ? documented.find((variant) => variant.status === 'unspecified')
          : undefined) ??
        documented.find(
          (variant) =>
            variant.status === 'default' &&
            !documented.some((other) => statusCovers(other.status, status)),
        );
      return {
        id: `observed:${status}:${acceptance}${type ? `:${type}` : ''}${applicationStatus !== undefined && applicationStatus !== null ? `:${JSON.stringify(applicationStatus)}` : ''}`,
        httpStatus: status,
        acceptance,
        mediaType: type,
        applicationStatus:
          applicationStatus !== undefined && applicationStatus !== null
            ? [applicationStatus]
            : undefined,
        schema: { executions: members.length, fields },
        conditionalFields: fields
          .filter(
            (field) => field.path !== '$' && field.observedIn < members.length,
          )
          .map((field) => field.path),
        sample: compactSample(
          first.response.json ??
            (first.response.bodyText ? first.response.bodyText : undefined),
        ),
        matchesDocumented: match?.id,
        executions: members.map((execution) => ({
          executionId: String(execution.id),
          artifact: executionEvidenceArtifact(String(execution.id)),
        })),
      };
    })
    .sort(
      (left, right) =>
        left.httpStatus - right.httpStatus || left.id.localeCompare(right.id),
    );

  const observedStatuses = [
    ...new Set(observed.map((variant) => variant.httpStatus)),
  ].sort((left, right) => left - right);
  const matched = new Set(
    observed.flatMap((variant) =>
      variant.matchesDocumented ? [variant.matchesDocumented] : [],
    ),
  );
  return {
    schemaVersion: RESPONSE_CATALOG_SCHEMA_VERSION,
    operationId,
    documented,
    observed,
    summary: {
      documentedStatuses: documented.map((variant) => variant.status),
      observedStatuses,
      documentedOnly: documented
        .filter((variant) => !matched.has(variant.id))
        .map((variant) => variant.status),
      observedOnly: [
        ...new Set(
          observed
            .filter((variant) => !variant.matchesDocumented)
            .map((variant) => variant.httpStatus),
        ),
      ],
    },
  };
}

export async function writeResponseCatalog(
  config: ResolvedValidatorConfig,
  slug: string,
  artifact: ResponseCatalogArtifact,
): Promise<string> {
  const reference = `endpoints/${slug}/response-catalog.json`;
  assertValidArtifact(RESPONSE_CATALOG_SCHEMA_PATH, artifact, reference);
  await writeJson(
    path.join(config.outputDir, ...reference.split('/')),
    artifact,
    collectRedactionPolicy(config),
  );
  return reference;
}
