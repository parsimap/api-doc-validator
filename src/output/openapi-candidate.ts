import path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import type {
  ContractParameter,
  ContractResponseField,
  EndpointContractProjection,
  EvidenceBacked,
} from '../contracts/model.js';
import type { ClaimGroup } from '../evidence/claim-groups.js';
import type { ReconciliationResolution } from '../reconciliation/planning.js';
import type { ResolvedContractProjection } from '../reconciliation/resolved.js';
import { encodePointer } from '../openapi/references.js';
import { CIRCULAR_REF } from '../openapi/schema.js';
import { collectRedactionPolicy, maskOpenApiValues } from '../redact.js';
import type {
  JsonValue,
  ResolvedValidatorConfig,
  SecurityRequirement,
} from '../types.js';
import { definedOnly, ensureDir } from '../util.js';
import { writeJson, writeText } from './write.js';
import {
  OPENAPI_PROVENANCE_SCHEMA_PATH,
  OPENAPI_PROVENANCE_SCHEMA_VERSION,
  OPENAPI_UNRESOLVED_SCHEMA_PATH,
  OPENAPI_UNRESOLVED_SCHEMA_VERSION,
} from './artifact-schemas.js';
import { assertValidArtifact } from '../core/artifact-validation.js';
import type { ResponseCatalogArtifact } from './response-catalog.js';

export {
  OPENAPI_PROVENANCE_SCHEMA_VERSION,
  OPENAPI_UNRESOLVED_SCHEMA_VERSION,
} from './artifact-schemas.js';
import { REQUEST_LOCATIONS } from '../contracts/parameter-locations.js';

type JsonObject = { [key: string]: JsonValue };

export const OPENAPI_PACKAGE = {
  specification: 'openapi/generated.yaml',
  provenance: 'openapi/provenance.json',
  unresolved: 'openapi/unresolved.json',
} as const;

/** Deterministic projection rules for generated facts that no single piece of evidence states. */
export const PROJECTION_RULES = {
  candidateInfo: 'openapi:candidate-info',
  servers: 'openapi:documented-server-origins',
  pathParameterRequired: 'openapi:path-parameters-required',
  undeclaredPathParameter: 'openapi:path-template-parameter',
  unspecifiedSuccess: 'openapi:unspecified-success-status-as-2XX',
  fieldSchema: 'openapi:schema-from-documented-fields',
  noResponse: 'openapi:no-documented-response-placeholder',
  securitySchemes: 'openapi:security-schemes-from-requirements',
  incompatibleEnumOmitted: 'openapi:enum-incompatible-with-type-omitted',
} as const;

export interface ProvenanceEntry {
  /** JSON pointer into the generated specification. */
  pointer: string;
  operationId?: string;
  evidenceIds: string[];
  /** Reconciliation rules that selected the facts at this location. */
  resolutionRules: string[];
  claimGroupIds: string[];
  /** Deterministic projection rules applied at this location. */
  projectionRules: string[];
  /** Human decisions among the resolution rules are listed explicitly for reviewers. */
  humanDecision: boolean;
}

export interface UnresolvedEntry {
  id: string;
  operationId: string;
  kind:
    | 'conflicting-evidence'
    | 'observed-undocumented-status'
    | 'inexpressible-fact'
    | 'undeclared-path-parameter'
    | 'no-documented-response'
    | 'circular-schema'
    | 'unstructured-authentication'
    | 'duplicate-operation-id'
    | 'conflicting-security-scheme'
    | 'body-parameter-not-projected'
    | 'enum-type-mismatch';
  summary: string;
  /** Where the fact would appear in the generated specification. */
  pointer?: string;
  subjectIds: string[];
  claimGroupIds: string[];
  evidenceIds: string[];
  executions: Array<{ executionId: string; artifact: string }>;
}

export interface OpenApiCandidatePackage {
  document: JsonObject;
  provenance: {
    schemaVersion: typeof OPENAPI_PROVENANCE_SCHEMA_VERSION;
    specification: string;
    candidate: true;
    entries: ProvenanceEntry[];
  };
  unresolved: {
    schemaVersion: typeof OPENAPI_UNRESOLVED_SCHEMA_VERSION;
    specification: string;
    entries: UnresolvedEntry[];
  };
}

export interface CandidateInput {
  contracts: readonly ResolvedContractProjection[];
  catalogs: ReadonlyMap<string, ResponseCatalogArtifact>;
  /** Claim groups the contracts cite, so unresolved entries can name the subjects they concern. */
  claimGroups?: readonly ClaimGroup[];
  title?: string;
  version?: string;
  runId: string;
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

function scalarSchema(
  type: string | undefined,
  nullable: boolean | undefined,
): JsonObject {
  if (!type) return {};
  return { type: nullable ? [type, 'null'] : type };
}

/** Whether a value can satisfy the declared scalar type; the generator does not check other types. */
function matchesType(
  value: JsonValue,
  type: string | undefined,
  nullable: boolean | undefined,
): boolean {
  if (value === null) return nullable === true || !type;
  switch (type) {
    case 'integer':
      return Number.isInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    default:
      return true;
  }
}

/** Documented enum values that no value of the declared type can equal, such as ambiguous numerals kept verbatim. */
function incompatibleEnumValues(parameter: ContractParameter): JsonValue[] {
  return (parameter.enum ?? []).filter(
    (value) => !matchesType(value, parameter.type, parameter.nullable),
  );
}

function parameterSchema(
  parameter: ContractParameter,
  includeEnum: boolean,
): JsonObject {
  return definedOnly({
    ...scalarSchema(parameter.type, parameter.nullable),
    format: parameter.format,
    items:
      parameter.type === 'array' && parameter.itemsType
        ? { type: parameter.itemsType }
        : undefined,
    enum: includeEnum ? parameter.enum : undefined,
    default: parameter.default,
    minimum:
      typeof parameter.minimum === 'number' ? parameter.minimum : undefined,
    maximum:
      typeof parameter.maximum === 'number' ? parameter.maximum : undefined,
  }) as JsonObject;
}

/** Rebuilds a JSON schema from documented response field paths; requiredness comes only from documentation. */
export function schemaFromFields(
  fields: readonly ContractResponseField[],
): JsonObject {
  const root: JsonObject = {};
  const nodeAt = (segments: string[]): JsonObject => {
    let node = root;
    for (const segment of segments) {
      if (segment === '[]') {
        node.type = 'array';
        node.items = (node.items as JsonObject) ?? {};
        node = node.items as JsonObject;
      } else {
        node.type ??= 'object';
        node.properties = (node.properties as JsonObject) ?? {};
        (node.properties as JsonObject)[segment] =
          ((node.properties as JsonObject)[segment] as JsonObject) ?? {};
        node = (node.properties as JsonObject)[segment] as JsonObject;
      }
    }
    return node;
  };
  const segmentsOf = (fieldPath: string): string[] =>
    fieldPath.split('.').flatMap((part) => {
      const match = part.match(/^([^[]*)((?:\[\])*)$/);
      const name = match?.[1] ?? part;
      const arrays = (match?.[2].match(/\[\]/g) ?? []).map(() => '[]');
      return [...(name ? [name] : []), ...arrays];
    });
  for (const field of fields) {
    if (!field.path || field.synthetic || field.pathConfidence === 'unresolved')
      continue;
    const segments = segmentsOf(field.path);
    const node = nodeAt(segments);
    if (field.type) node.type = field.type;
    if (field.type === 'array' && field.itemsType)
      node.items = {
        ...((node.items as JsonObject) ?? {}),
        type: (node.items as JsonObject)?.type ?? field.itemsType,
      };
    if (field.description) node.description = field.description;
    if (field.enum) node.enum = field.enum;
    if (field.required === true && segments.length) {
      const parent = nodeAt(segments.slice(0, -1));
      const name = segments[segments.length - 1];
      if (name !== '[]')
        parent.required = sortedUnique([
          ...((parent.required as string[]) ?? []),
          name,
        ]);
    }
  }
  return root;
}

function hasCircularMarker(value: JsonValue | undefined): boolean {
  if (!value || typeof value !== 'object') return false;
  if (!Array.isArray(value) && CIRCULAR_REF in value) return true;
  return Object.values(value).some((item) => hasCircularMarker(item));
}

/** Server origins only: operation paths already carry any shared base path. */
function serverOrigin(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/**
 * Projects resolved candidate contracts into an OpenAPI 3.1 candidate specification. Only selected
 * facts are emitted; unresolved claims, inexpressible facts, and observed-only behavior are listed
 * in the unresolved catalog instead. Every emitted object has a provenance entry.
 */
export function buildOpenApiCandidate(
  input: CandidateInput,
): OpenApiCandidatePackage {
  const provenance: ProvenanceEntry[] = [];
  const unresolved: UnresolvedEntry[] = [];
  const paths: JsonObject = {};
  const securitySchemes: JsonObject = {};
  const servers = new Set<string>();
  const operationIds = new Map<string, number>();
  for (const projection of input.contracts) {
    const id = projection.contract.metadata?.operationId;
    if (id) operationIds.set(id, (operationIds.get(id) ?? 0) + 1);
  }

  const record = (
    pointer: string,
    contract: EndpointContractProjection,
    facts: readonly EvidenceBacked[],
    projectionRules: string[] = [],
  ): void => {
    const evidenceIds = sortedUnique(facts.flatMap((fact) => fact.evidenceIds));
    const evidence = new Set(evidenceIds);
    const resolutions = contract.reconciliationBasis.filter(
      (resolution) =>
        resolution.status === 'selected' &&
        resolution.evidenceIds.some((id) => evidence.has(id)),
    );
    provenance.push({
      pointer,
      operationId: contract.operation.id,
      evidenceIds,
      resolutionRules: sortedUnique(
        resolutions.map((resolution) => resolution.ruleId),
      ),
      claimGroupIds: sortedUnique(
        resolutions.map((resolution) => resolution.claimGroupId),
      ),
      projectionRules: [...projectionRules],
      humanDecision: resolutions.some(
        (resolution) => resolution.ruleId === 'core:human-decision',
      ),
    });
  };
  const flag = (
    contract: EndpointContractProjection,
    kind: UnresolvedEntry['kind'],
    summary: string,
    extra: Partial<UnresolvedEntry> = {},
  ): void => {
    unresolved.push({
      id: `${contract.operation.id}#${kind}:${unresolved.filter((entry) => entry.operationId === contract.operation.id && entry.kind === kind).length + 1}`,
      operationId: contract.operation.id,
      kind,
      summary,
      subjectIds: [],
      claimGroupIds: [],
      evidenceIds: [],
      executions: [],
      ...extra,
    });
  };

  const subjectByClaimGroup = new Map(
    (input.claimGroups ?? []).map((group) => [group.id, group.subject.id]),
  );
  for (const projection of input.contracts) {
    const contract = projection.contract;
    const method = contract.operation.method.toLowerCase();
    const base = encodePointer(['paths', contract.operation.path, method]);
    const operation: JsonObject = {};
    record(
      base,
      contract,
      contract.metadata
        ? [contract.operation, contract.metadata]
        : [contract.operation],
    );

    const unresolvedById = new Map(
      projection.reconciliationBasis
        .filter((resolution) => resolution.status === 'unresolved')
        .map((resolution) => [resolution.claimGroupId, resolution]),
    );
    for (const claimGroupId of projection.unresolvedClaimGroupIds) {
      const resolution: ReconciliationResolution | undefined =
        unresolvedById.get(claimGroupId);
      const inexpressible = /no place in this contract projection/.test(
        resolution?.reason ?? '',
      );
      const subjectId = subjectByClaimGroup.get(claimGroupId);
      flag(
        contract,
        inexpressible ? 'inexpressible-fact' : 'conflicting-evidence',
        resolution?.reason ?? 'The claim group was not resolved.',
        {
          subjectIds: subjectId ? [subjectId] : [],
          claimGroupIds: [claimGroupId],
          evidenceIds: [...(resolution?.evidenceIds ?? [])],
        },
      );
    }

    const metadata = contract.metadata;
    if (metadata?.operationId) {
      if ((operationIds.get(metadata.operationId) ?? 0) > 1)
        flag(
          contract,
          'duplicate-operation-id',
          `operationId ${metadata.operationId} is declared by more than one operation; it was omitted.`,
          { pointer: `${base}/operationId` },
        );
      else operation.operationId = metadata.operationId;
    }
    const summary = metadata?.summary ?? contract.service;
    if (summary) operation.summary = summary;
    if (metadata?.description) operation.description = metadata.description;
    if (metadata?.tags?.length) operation.tags = [...metadata.tags];
    if (metadata?.deprecated) operation.deprecated = true;
    for (const url of contract.servers?.urls ?? []) {
      const origin = serverOrigin(url);
      if (origin) servers.add(origin);
    }

    const parameters: JsonValue[] = [];
    for (const parameter of contract.parameters) {
      if (!REQUEST_LOCATIONS.has(parameter.location)) {
        flag(
          contract,
          'body-parameter-not-projected',
          `Parameter ${parameter.name} (${parameter.location}) has no OpenAPI parameter location; describe it in a request body.`,
          { evidenceIds: [...parameter.evidenceIds] },
        );
        continue;
      }
      const pointer = `${base}/parameters/${parameters.length}`;
      const isPath = parameter.location === 'path';
      // A partial enum would reject documented values, so an enum with any incompatible value is omitted whole.
      const incompatible = incompatibleEnumValues(parameter);
      parameters.push(
        definedOnly({
          name: parameter.name,
          in: parameter.location,
          required: isPath
            ? true
            : parameter.required === true
              ? true
              : undefined,
          description: parameter.description,
          example: parameter.example,
          schema: parameterSchema(parameter, !incompatible.length),
        }) as JsonObject,
      );
      record(
        pointer,
        contract,
        [parameter],
        [
          ...(isPath ? [PROJECTION_RULES.pathParameterRequired] : []),
          ...(incompatible.length
            ? [PROJECTION_RULES.incompatibleEnumOmitted]
            : []),
        ],
      );
      if (incompatible.length) {
        flag(
          contract,
          'enum-type-mismatch',
          `Parameter ${parameter.name} (${parameter.location}) is typed ${parameter.type} but documents ${JSON.stringify(incompatible)}, kept verbatim; the enum ${JSON.stringify(parameter.enum)} was omitted.`,
          {
            pointer: `${pointer}/schema`,
            evidenceIds: [...parameter.evidenceIds],
          },
        );
      }
    }
    for (const name of [
      ...contract.operation.path.matchAll(/\{([^}]+)\}/g),
    ].map((match) => match[1])) {
      if (
        contract.parameters.some(
          (parameter) =>
            parameter.location === 'path' && parameter.name === name,
        )
      )
        continue;
      const pointer = `${base}/parameters/${parameters.length}`;
      parameters.push({ name, in: 'path', required: true, schema: {} });
      record(
        pointer,
        contract,
        [contract.operation],
        [
          PROJECTION_RULES.undeclaredPathParameter,
          PROJECTION_RULES.pathParameterRequired,
        ],
      );
      flag(
        contract,
        'undeclared-path-parameter',
        `Path parameter ${name} is not described by any evidence; it was added without a schema.`,
        { pointer },
      );
    }
    if (parameters.length) operation.parameters = parameters;

    if (contract.requestBody) {
      const content: JsonObject = {};
      for (const entry of contract.requestBody.content) {
        content[entry.mediaType] = definedOnly({
          schema: entry.schema ?? {},
          example: entry.example,
        }) as JsonObject;
        if (hasCircularMarker(entry.schema))
          flag(
            contract,
            'circular-schema',
            `The ${entry.mediaType} request schema contains a circular reference that was not expanded.`,
            { pointer: `${base}/requestBody` },
          );
      }
      operation.requestBody = definedOnly({
        description: contract.requestBody.description,
        required: contract.requestBody.required === true ? true : undefined,
        content,
      }) as JsonObject;
      record(`${base}/requestBody`, contract, [contract.requestBody]);
    }

    const responses: JsonObject = {};
    for (const variant of contract.response.variants ?? []) {
      const content: JsonObject = {};
      for (const entry of variant.content) {
        content[entry.mediaType] = definedOnly({
          schema: entry.schema ?? {},
          example: entry.example,
        }) as JsonObject;
        if (hasCircularMarker(entry.schema))
          flag(
            contract,
            'circular-schema',
            `The ${variant.status} ${entry.mediaType} response schema contains a circular reference that was not expanded.`,
            {
              pointer: encodePointer([
                'paths',
                contract.operation.path,
                method,
                'responses',
                variant.status,
              ]),
            },
          );
      }
      responses[variant.status] = definedOnly({
        description: variant.description ?? 'Documented response.',
        content: variant.content.length ? content : undefined,
      }) as JsonObject;
      record(`${base}/responses/${variant.status}`, contract, [variant]);
    }
    if (
      !contract.response.variants?.length &&
      (contract.response.fields.length ||
        contract.response.binary ||
        contract.response.examples.length)
    ) {
      // Prose documentation describes a successful response without a status code.
      const mediaTypes = contract.response.binary?.mediaTypes ?? [
        'application/json',
      ];
      const schema = contract.response.binary
        ? { type: 'string', format: 'binary' }
        : schemaFromFields(contract.response.fields);
      responses['2XX'] = {
        description:
          'Successful response described by documentation without a status code.',
        content: Object.fromEntries(
          mediaTypes.map((mediaType) => [
            mediaType,
            definedOnly({
              schema,
              example: contract.response.examples[0]?.value,
            }) as JsonObject,
          ]),
        ),
      };
      record(
        `${base}/responses/2XX`,
        contract,
        [
          ...contract.response.fields,
          ...contract.response.examples,
          ...(contract.response.binary ? [contract.response.binary] : []),
        ],
        [PROJECTION_RULES.unspecifiedSuccess, PROJECTION_RULES.fieldSchema],
      );
    }
    if (!Object.keys(responses).length) {
      responses.default = {
        description: 'No response is documented by the available evidence.',
      };
      record(
        `${base}/responses/default`,
        contract,
        [contract.operation],
        [PROJECTION_RULES.noResponse],
      );
      flag(
        contract,
        'no-documented-response',
        'No response is documented; a placeholder default response keeps the specification valid.',
        { pointer: `${base}/responses/default` },
      );
    }
    operation.responses = responses;

    const catalog = input.catalogs.get(contract.operation.id);
    for (const variant of catalog?.observed.filter(
      (entry) => !entry.matchesDocumented,
    ) ?? []) {
      flag(
        contract,
        'observed-undocumented-status',
        `HTTP ${variant.httpStatus} (${variant.acceptance}) was observed at run time but is not documented; it is not added without a human decision.`,
        {
          executions: variant.executions.map((execution) => ({ ...execution })),
        },
      );
    }

    if (contract.security) {
      const alternatives: JsonValue[] = [];
      for (const set of contract.security.alternatives) {
        const requirement: JsonObject = {};
        let usable = true;
        for (const scheme of set) {
          const definition = securitySchemeDefinition(scheme);
          const existing = securitySchemes[scheme.scheme];
          if (
            !definition ||
            (existing &&
              JSON.stringify(existing) !== JSON.stringify(definition))
          ) {
            usable = false;
            flag(
              contract,
              'conflicting-security-scheme',
              definition
                ? `Security scheme ${scheme.scheme} is described differently by different operations.`
                : `Security scheme ${scheme.scheme} has no usable definition.`,
              { evidenceIds: [...contract.security.evidenceIds] },
            );
            continue;
          }
          securitySchemes[scheme.scheme] = definition;
          requirement[scheme.scheme] = [...scheme.scopes];
        }
        if (usable) alternatives.push(requirement);
      }
      operation.security = alternatives;
      record(
        `${base}/security`,
        contract,
        [contract.security],
        [PROJECTION_RULES.securitySchemes],
      );
    } else if (contract.authentication?.statements.length) {
      flag(
        contract,
        'unstructured-authentication',
        'Authentication is described in prose only; no security requirement was generated.',
        { evidenceIds: [...contract.authentication.evidenceIds] },
      );
    }

    const pathItem = (paths[contract.operation.path] as JsonObject) ?? {};
    pathItem[method] = operation;
    paths[contract.operation.path] = pathItem;
  }

  const document: JsonObject = definedOnly({
    openapi: '3.1.0',
    info: {
      title: input.title ?? 'API candidate specification',
      version: input.version ?? '0.0.0-candidate',
      description:
        'Candidate specification projected by api-doc-validator from the available evidence. It is not authoritative: see provenance.json for the evidence behind each fact and unresolved.json for what could not be projected.',
      'x-api-doc-validator': { candidate: true, runId: input.runId },
    },
    servers: servers.size
      ? [...servers].sort().map((url) => ({ url }))
      : undefined,
    paths,
    components: Object.keys(securitySchemes).length
      ? { securitySchemes }
      : undefined,
  }) as JsonObject;
  provenance.unshift(
    {
      pointer: '/info',
      evidenceIds: [],
      resolutionRules: [],
      claimGroupIds: [],
      projectionRules: [PROJECTION_RULES.candidateInfo],
      humanDecision: false,
    },
    ...(servers.size
      ? [
          {
            pointer: '/servers',
            evidenceIds: [],
            resolutionRules: [],
            claimGroupIds: [],
            projectionRules: [PROJECTION_RULES.servers],
            humanDecision: false,
          },
        ]
      : []),
  );
  return {
    document,
    provenance: {
      schemaVersion: OPENAPI_PROVENANCE_SCHEMA_VERSION,
      specification: path.posix.basename(OPENAPI_PACKAGE.specification),
      candidate: true,
      entries: provenance,
    },
    unresolved: {
      schemaVersion: OPENAPI_UNRESOLVED_SCHEMA_VERSION,
      specification: path.posix.basename(OPENAPI_PACKAGE.specification),
      entries: unresolved,
    },
  };
}

function securitySchemeDefinition(
  requirement: SecurityRequirement,
): JsonObject | undefined {
  if (requirement.type === 'apiKey' && requirement.in && requirement.name)
    return { type: 'apiKey', in: requirement.in, name: requirement.name };
  if (requirement.type === 'http' && requirement.httpScheme)
    return { type: 'http', scheme: requirement.httpScheme };
  return undefined;
}

export async function writeOpenApiCandidate(
  config: ResolvedValidatorConfig,
  candidate: OpenApiCandidatePackage,
): Promise<typeof OPENAPI_PACKAGE> {
  assertValidArtifact(
    OPENAPI_PROVENANCE_SCHEMA_PATH,
    candidate.provenance,
    OPENAPI_PACKAGE.provenance,
  );
  assertValidArtifact(
    OPENAPI_UNRESOLVED_SCHEMA_PATH,
    candidate.unresolved,
    OPENAPI_PACKAGE.unresolved,
  );
  const secrets = collectRedactionPolicy(config);
  await ensureDir(path.join(config.outputDir, 'openapi'));
  // Shared objects are written in full; YAML anchors would make the candidate harder to review.
  const header =
    '# Candidate specification generated by api-doc-validator. Not authoritative.\n# Provenance: provenance.json. Unresolved facts: unresolved.json.\n';
  await writeText(
    path.join(config.outputDir, ...OPENAPI_PACKAGE.specification.split('/')),
    `${header}${stringifyYaml(maskOpenApiValues(candidate.document, secrets), { aliasDuplicateObjects: false, lineWidth: 0 })}`,
    secrets,
  );
  await writeJson(
    path.join(config.outputDir, ...OPENAPI_PACKAGE.provenance.split('/')),
    candidate.provenance,
    secrets,
  );
  await writeJson(
    path.join(config.outputDir, ...OPENAPI_PACKAGE.unresolved.split('/')),
    candidate.unresolved,
    secrets,
  );
  return OPENAPI_PACKAGE;
}
