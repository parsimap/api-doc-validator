import type { ExtractionDiagnostic } from '../evidence/model.js';
import { operationId } from '../evidence/identity.js';
import { normalizeDocumentedContractValues } from '../value-normalization.js';
import type {
  BodyContent,
  DocumentationContract,
  DocumentedResponse,
  JsonValue,
  ParameterContract,
  ResponseField,
  SecurityRequirement,
} from '../types.js';
import type { OpenApiVersion } from './document.js';
import {
  documentLocator,
  encodePointer,
  ReferenceResolver,
  servedLocation,
} from './references.js';
import type { OpenApiDocumentSet } from '../sources/contracts.js';
import {
  dereference,
  diagnose,
  isObject,
  nullableBranch,
  resolveSchema,
  schemaFields,
  schemaType,
  type SchemaContext,
} from './schema.js';
import { definedOnly } from '../util.js';

export const HTTP_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
] as const;
const PARAMETER_LOCATIONS = new Set(['path', 'query', 'header', 'cookie']);
// Schema constraints that parameter facts cannot express yet; their omission is reported, never silent.
const UNIMPORTED_PARAMETER_CONSTRAINTS = [
  'minLength',
  'maxLength',
  'pattern',
  'multipleOf',
  'exclusiveMinimum',
  'exclusiveMaximum',
] as const;
// Operation keywords this mapper reads; anything else that changes behavior is diagnosed.
const IGNORED_OPERATION_FEATURES = ['callbacks', 'links'] as const;

type JsonObject = { [key: string]: JsonValue };

export interface OpenApiMappingOptions {
  /** Specification locator as reported in artifacts. */
  locator: string;
  sourceId?: string;
  version: OpenApiVersion;
  /** `servers` (default) prefixes each operation path with the base path its effective servers share; `none` keeps spec paths; a string is used as is. */
  pathPrefix?: string;
  /** Maps pointers into the mapped document back to the document the user configured, such as a Swagger 2.0 original. */
  translatePointer?: (pointer: string) => string;
}

export interface MappedOperation {
  id: string;
  pointer: string;
  contract: DocumentationContract;
  /** Pointer of each contract section inside the specification, for evidence provenance. */
  pointers: { operation: string; security: string; servers: string };
  /** References each parameter came through, keyed by contract parameter index. */
  parameterRefs: Map<number, string[]>;
  complete: boolean;
}

export interface OpenApiMapping {
  operations: MappedOperation[];
  diagnostics: ExtractionDiagnostic[];
  servers: string[];
  /** The prefix for operations that use the root servers; path-level and operation-level servers can select another. */
  pathPrefix: string;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Expands server variables with their defaults and resolves relative server URLs against the specification. */
function serverUrls(servers: unknown, base: string): string[] {
  if (!Array.isArray(servers)) return [];
  return servers.flatMap((server) => {
    if (!isObject(server) || typeof server.url !== 'string') return [];
    const variables = isObject(server.variables) ? server.variables : {};
    const expanded = server.url.replace(
      /\{([^}]+)\}/g,
      (match, name: string) => {
        const variable = variables[name];
        return isObject(variable) && variable.default !== undefined
          ? String(variable.default)
          : match;
      },
    );
    if (/^https?:\/\//i.test(base)) {
      try {
        return [new URL(expanded, base).toString().replace(/\/$/, '')];
      } catch {
        return [expanded];
      }
    }
    return [expanded.replace(/\/$/, '') || '/'];
  });
}

function serverPath(url: string): string {
  try {
    return new URL(url, 'http://server.invalid').pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function joinPaths(prefix: string, specPath: string): string {
  return `${prefix}${specPath}`.replace(/\/{2,}/g, '/') || '/';
}

function firstExample(holder: JsonObject | undefined): JsonValue | undefined {
  if (!holder) return undefined;
  if (holder.example !== undefined) return holder.example;
  if (isObject(holder.examples)) {
    for (const example of Object.values(holder.examples))
      if (isObject(example) && example.value !== undefined)
        return example.value as JsonValue;
  }
  if (Array.isArray(holder.examples) && holder.examples.length)
    return holder.examples[0];
  return undefined;
}

function isJsonMediaType(mediaType: string): boolean {
  return (
    /^application\/(?:[\w.+-]*\+)?json\b/i.test(mediaType) ||
    mediaType === '*/*'
  );
}

function statusOrder(status: string): number {
  if (/^\d{3}$/.test(status)) return Number(status);
  if (/^[1-5]XX$/i.test(status)) return Number(status[0]) * 100 + 99;
  return 1000;
}

/**
 * Maps an OpenAPI 3.0 or 3.1 document into one documentation contract per operation. The mapping is
 * conservative: it records what the specification declares, keeps reference provenance, and
 * diagnoses constructs it cannot normalize instead of approximating them.
 */
export function mapOpenApiDocument(
  set: OpenApiDocumentSet,
  options: OpenApiMappingOptions,
): OpenApiMapping {
  const resolver = new ReferenceResolver(set);
  const diagnostics: ExtractionDiagnostic[] = [...set.diagnostics];
  const root = set.refs.get(`${set.rootLocation}#`) as JsonObject;
  const context = (operation?: string): SchemaContext => ({
    resolver,
    version: options.version,
    sourceId: options.sourceId,
    operationId: operation,
    diagnostics,
  });
  const rootContext = context();
  const baseUri = set.rootLocation;
  const rootServers = serverUrls(root.servers, options.locator);

  // In `servers` mode each operation takes the base path of its effective servers (operation, then path item, then
  // root), as OpenAPI defines them. Each server list is diagnosed once, however many operations share it.
  const followServers =
    options.pathPrefix === undefined || options.pathPrefix === 'servers';
  const configuredPrefix =
    followServers || options.pathPrefix === 'none'
      ? ''
      : options.pathPrefix!.replace(/\/+$/, '');
  const serverPrefixes = new Map<string, string>();
  const prefixFor = (servers: string[], pointer: string): string => {
    if (!followServers) return configuredPrefix;
    const known = serverPrefixes.get(pointer);
    if (known !== undefined) return known;
    const declaredPrefixes = new Set(servers.map(serverPath));
    let prefix = '';
    if (declaredPrefixes.size === 1) prefix = [...declaredPrefixes][0];
    else if (declaredPrefixes.size > 1)
      diagnose(
        rootContext,
        'OPENAPI_AMBIGUOUS_SERVER_PATH',
        'warning',
        `Servers declare different base paths (${[...declaredPrefixes].join(', ')}); operation paths were not prefixed.`,
        pointer,
        'Set openapi.pathPrefix on the source to the base path documentation uses.',
      );
    serverPrefixes.set(pointer, prefix);
    return prefix;
  };
  const pathPrefix = prefixFor(rootServers, '/servers');
  if (isObject(root.webhooks) && Object.keys(root.webhooks).length) {
    diagnose(
      rootContext,
      'OPENAPI_UNSUPPORTED_FEATURE',
      'info',
      'Webhooks describe requests the API sends; they are not validated.',
      '/webhooks',
    );
  }

  const schemes =
    isObject(root.components) && isObject(root.components.securitySchemes)
      ? (root.components.securitySchemes as JsonObject)
      : {};
  const securityRequirements = (
    requirements: unknown,
    at: string,
    ctx: SchemaContext,
  ): SecurityRequirement[][] | undefined => {
    if (!Array.isArray(requirements)) return undefined;
    return requirements.flatMap((requirement, index) => {
      if (!isObject(requirement)) return [];
      return [
        Object.entries(requirement).flatMap(([scheme, scopes]) => {
          const definition = dereference(
            schemes[scheme],
            baseUri,
            ctx,
            `/components/securitySchemes/${scheme}`,
          )?.value;
          if (!isObject(definition)) {
            diagnose(
              ctx,
              'OPENAPI_UNKNOWN_SECURITY_SCHEME',
              'warning',
              `Security requirement names undefined scheme ${scheme}.`,
              `${at}/${index}/${scheme}`,
              'Define the scheme under components.securitySchemes.',
            );
            return [
              {
                scheme,
                scopes: Array.isArray(scopes) ? scopes.map(String) : [],
              },
            ];
          }
          return [
            definedOnly({
              scheme,
              type: text(definition.type),
              in: text(definition.in),
              name: text(definition.name),
              httpScheme: text(definition.scheme)?.toLowerCase(),
              scopes: Array.isArray(scopes) ? scopes.map(String) : [],
            }),
          ];
        }),
      ];
    });
  };
  const rootSecurity = securityRequirements(
    root.security,
    '/security',
    rootContext,
  );

  const operations: MappedOperation[] = [];
  const paths = isObject(root.paths) ? root.paths : {};
  for (const [specPath, rawPathItem] of Object.entries(paths)) {
    const pathPointer = encodePointer(['paths', specPath]);
    if (!specPath.startsWith('/')) {
      diagnose(
        rootContext,
        'OPENAPI_INVALID_PATH',
        'warning',
        `Path ${specPath} does not start with "/" and was skipped.`,
        pathPointer,
      );
      continue;
    }
    const pathItem = dereference(
      rawPathItem,
      baseUri,
      rootContext,
      pathPointer,
    );
    if (!pathItem || !isObject(pathItem.value)) continue;
    const item = pathItem.value as JsonObject;
    // Everything inside a referenced path item resolves relative to the document that holds it. Server URLs resolve
    // against where that document was served, since `$ref` lookups stay keyed by the requested location.
    const itemUri = pathItem.uri;
    const itemLocator = documentLocator(
      servedLocation(set, itemUri),
      set.rootLocation,
      options.locator,
    );
    const pathServers = serverUrls(item.servers, itemLocator);
    for (const method of HTTP_METHODS) {
      const rawOperation = item[method];
      if (!isObject(rawOperation)) continue;
      const operationPointer = `${pathPointer}/${method}`;
      const operation = rawOperation as JsonObject;
      const servers = serverUrls(operation.servers, itemLocator);
      const effectiveServers = servers.length
        ? servers
        : pathServers.length
          ? pathServers
          : rootServers;
      const serversPointer = servers.length
        ? `${operationPointer}/servers`
        : pathServers.length
          ? `${pathPointer}/servers`
          : '/servers';
      const endpointPath = joinPaths(
        prefixFor(effectiveServers, serversPointer),
        specPath,
      );
      const id = operationId(method.toUpperCase(), endpointPath);
      const ctx = context(id);
      for (const feature of IGNORED_OPERATION_FEATURES) {
        if (operation[feature] !== undefined)
          diagnose(
            ctx,
            'OPENAPI_UNSUPPORTED_FEATURE',
            'info',
            `Operation ${feature} are not validated.`,
            `${operationPointer}/${feature}`,
          );
      }
      let complete = true;

      // Operation parameters override path-level parameters with the same name and location.
      const parameterEntries = new Map<
        string,
        { value: JsonObject; pointer: string; refs: string[]; uri: string }
      >();
      for (const [source, list] of [
        ['path', item.parameters],
        ['operation', operation.parameters],
      ] as const) {
        if (!Array.isArray(list)) continue;
        list.forEach((entry, index) => {
          const pointer = `${source === 'path' ? pathPointer : operationPointer}/parameters/${index}`;
          const resolved = dereference(entry, itemUri, ctx, pointer);
          if (!resolved || !isObject(resolved.value)) {
            complete = false;
            return;
          }
          const value = resolved.value as JsonObject;
          parameterEntries.set(`${value.in}:${value.name}`, {
            value,
            pointer,
            refs: resolved.refs,
            uri: resolved.uri,
          });
        });
      }
      const parameters: ParameterContract[] = [];
      const parameterRefs = new Map<number, string[]>();
      for (const { value, pointer, refs, uri } of parameterEntries.values()) {
        const location = String(value.in ?? '');
        const name = text(value.name);
        if (!name || !PARAMETER_LOCATIONS.has(location)) {
          diagnose(
            ctx,
            'OPENAPI_INVALID_PARAMETER',
            'warning',
            `Parameter at ${pointer} has no name or an unsupported location "${location}".`,
            pointer,
          );
          complete = false;
          continue;
        }
        let schemaNode: unknown = value.schema;
        let schemaPointer = `${pointer}/schema`;
        if (schemaNode === undefined && isObject(value.content)) {
          const [mediaType, media] = Object.entries(value.content)[0] ?? [];
          if (isObject(media)) schemaNode = media.schema;
          schemaPointer = `${pointer}/content/${String(mediaType).replaceAll('~', '~0').replaceAll('/', '~1')}/schema`;
          diagnose(
            ctx,
            'OPENAPI_PARAMETER_CONTENT',
            'info',
            `Parameter ${name} is serialized as ${mediaType}; only its schema is recorded.`,
            pointer,
          );
        }
        const resolvedSchema = resolveSchema(
          schemaNode,
          uri,
          ctx,
          schemaPointer,
        );
        const schema = isObject(resolvedSchema)
          ? (nullableBranch(resolvedSchema as JsonObject) ??
            (resolvedSchema as JsonObject))
          : {};
        const omittedConstraints = UNIMPORTED_PARAMETER_CONSTRAINTS.filter(
          (keyword) => schema[keyword] !== undefined,
        );
        if (omittedConstraints.length) {
          diagnose(
            ctx,
            'OPENAPI_PARAMETER_CONSTRAINT_NOT_IMPORTED',
            'info',
            `Parameter ${name} declares ${omittedConstraints.join(', ')}; these constraints are kept in the source but not imported as parameter facts.`,
            schemaPointer,
          );
        }
        const { type, nullable } = schemaType(schema);
        const items = isObject(schema.items)
          ? (schema.items as JsonObject)
          : undefined;
        if (refs.length) parameterRefs.set(parameters.length, refs);
        parameters.push(
          definedOnly({
            name,
            location,
            type,
            itemsType: items ? schemaType(items).type : undefined,
            required: location === 'path' ? true : value.required === true,
            description: text(value.description),
            example: firstExample(value) ?? firstExample(schema),
            default: schema.default,
            min:
              typeof schema.minimum === 'number' ? schema.minimum : undefined,
            max:
              typeof schema.maximum === 'number' ? schema.maximum : undefined,
            allowedValues: Array.isArray(schema.enum)
              ? schema.enum
              : schema.const !== undefined
                ? [schema.const]
                : undefined,
            format: text(schema.format),
            nullable: nullable || undefined,
            deprecated: value.deprecated === true || undefined,
            evidence: { class: 'openapi', source: pointer },
          }) as ParameterContract,
        );
      }
      for (const name of [...specPath.matchAll(/\{([^}]+)\}/g)].map(
        (match) => match[1],
      )) {
        if (
          !parameters.some(
            (parameter) =>
              parameter.location === 'path' && parameter.name === name,
          )
        ) {
          diagnose(
            ctx,
            'OPENAPI_UNDECLARED_PATH_PARAMETER',
            'warning',
            `Path template parameter ${name} is not declared.`,
            operationPointer,
            'Declare every path template parameter.',
          );
          complete = false;
        }
      }

      const bodyContent = (
        content: unknown,
        at: string,
        uri: string,
      ): BodyContent[] =>
        isObject(content)
          ? Object.entries(content).map(([mediaType, media]) =>
              definedOnly({
                mediaType,
                schema:
                  isObject(media) && media.schema !== undefined
                    ? resolveSchema(
                        media.schema,
                        uri,
                        ctx,
                        `${at}/${encodePointer([mediaType]).slice(1)}/schema`,
                      )
                    : undefined,
                example: isObject(media)
                  ? firstExample(media as JsonObject)
                  : undefined,
              }),
            )
          : [];

      let requestBody: DocumentationContract['requestBody'];
      if (operation.requestBody !== undefined) {
        const body = dereference(
          operation.requestBody,
          itemUri,
          ctx,
          `${operationPointer}/requestBody`,
        );
        if (body && isObject(body.value)) {
          requestBody = definedOnly({
            required: body.value.required === true,
            description: text(body.value.description),
            content: bodyContent(
              body.value.content,
              `${operationPointer}/requestBody/content`,
              body.uri,
            ),
            evidence: {
              class: 'openapi',
              source: `${operationPointer}/requestBody`,
            },
          });
        } else {
          complete = false;
        }
      }

      const documentedResponses: DocumentedResponse[] = [];
      for (const [status, rawResponse] of Object.entries(
        isObject(operation.responses) ? operation.responses : {},
      )) {
        const responsePointer = `${operationPointer}/responses/${status}`;
        if (!/^(?:[1-5](?:\d\d|XX)|default)$/i.test(status)) {
          diagnose(
            ctx,
            'OPENAPI_INVALID_RESPONSE_STATUS',
            'warning',
            `Response key ${status} is not a status code, range, or "default".`,
            responsePointer,
          );
          continue;
        }
        const response = dereference(
          rawResponse,
          itemUri,
          ctx,
          responsePointer,
        );
        if (!response || !isObject(response.value)) {
          complete = false;
          continue;
        }
        documentedResponses.push(
          definedOnly({
            status:
              status.toLowerCase() === 'default'
                ? 'default'
                : status.toUpperCase(),
            description: text(response.value.description),
            content: bodyContent(
              response.value.content,
              `${responsePointer}/content`,
              response.uri,
            ),
            evidence: { class: 'openapi', source: responsePointer },
          }),
        );
      }
      documentedResponses.sort(
        (left, right) => statusOrder(left.status) - statusOrder(right.status),
      );

      // The lowest documented success response supplies response fields for validation.
      const success = documentedResponses.find((response) =>
        /^2(?:\d\d|XX)$/.test(response.status),
      );
      const jsonContent = success?.content.find((entry) =>
        isJsonMediaType(entry.mediaType),
      );
      let documentedResponseFields: ResponseField[] = [];
      let responsesStatus: 'complete' | 'partial' | 'unavailable' =
        'unavailable';
      let documentedResponse: DocumentationContract['documentedResponse'];
      if (jsonContent?.schema !== undefined) {
        const projection = schemaFields(
          jsonContent.schema,
          ctx,
          `${success.evidence?.source}/content/${encodePointer([jsonContent.mediaType]).slice(1)}/schema`,
        );
        documentedResponseFields = projection.fields;
        responsesStatus = projection.complete ? 'complete' : 'partial';
      } else if (success && success.content.length && !jsonContent) {
        documentedResponse = {
          kind: 'binary',
          mediaTypes: success.content.map((entry) => entry.mediaType),
          evidence: { class: 'openapi', source: success.evidence?.source },
        };
        responsesStatus = 'complete';
      } else if (success) {
        responsesStatus = 'partial';
      }

      const security =
        operation.security !== undefined
          ? securityRequirements(
              operation.security,
              `${operationPointer}/security`,
              ctx,
            )
          : rootSecurity;
      const summary = text(operation.summary);
      const contract = normalizeDocumentedContractValues({
        service: summary ?? text(operation.operationId),
        documentationUrl: `${options.locator}#${operationPointer}`,
        isEndpointPage: true,
        endpoint: {
          method: method.toUpperCase(),
          path: endpointPath,
          evidence: { class: 'openapi', source: operationPointer },
        },
        authentication: (security ?? []).flatMap((set) =>
          set.map((requirement) =>
            [
              requirement.type,
              requirement.httpScheme,
              requirement.in && requirement.name
                ? `${requirement.name} in ${requirement.in}`
                : undefined,
              requirement.scheme,
            ]
              .filter(Boolean)
              .join(' '),
          ),
        ),
        parameters,
        sampleRequests: [],
        sampleResponses:
          jsonContent?.example !== undefined
            ? [
                {
                  value: jsonContent.example,
                  likelyResponse: true,
                  evidence: {
                    class: 'openapi',
                    source: success.evidence?.source,
                  },
                },
              ]
            : [],
        documentedResponseFields,
        documentedResponse,
        semanticAssertions: [],
        sourceCompleteness: {
          parameters: {
            status: complete ? 'complete' : 'partial',
            parsedCount: parameters.length,
          },
          responses: {
            status: responsesStatus,
            parsedCount: documentedResponseFields.length,
            unresolvedPathCount: 0,
            kind: documentedResponse?.kind,
          },
          semantics: { status: 'unavailable', assertionCount: 0 },
        },
        behavioralStatements: [],
        referencedUrls: [],
        successCriteria: { http: '2xx-3xx' },
        operationMetadata: definedOnly({
          operationId: text(operation.operationId),
          summary,
          description: text(operation.description),
          tags:
            Array.isArray(operation.tags) && operation.tags.length
              ? operation.tags.map(String)
              : undefined,
          deprecated: operation.deprecated === true ? true : undefined,
        }),
        requestBody,
        documentedResponses: documentedResponses.length
          ? documentedResponses
          : undefined,
        security,
        servers: effectiveServers.length ? effectiveServers : undefined,
        source: {
          format: 'openapi',
          version: options.version,
          locator: options.locator,
          pointer: operationPointer,
          securitySchemeCount: Object.keys(schemes).length,
        },
      });
      if (!Object.keys(contract.operationMetadata ?? {}).length)
        delete contract.operationMetadata;
      operations.push({
        id,
        pointer: operationPointer,
        contract,
        pointers: {
          operation: operationPointer,
          security:
            operation.security !== undefined
              ? `${operationPointer}/security`
              : '/security',
          servers: serversPointer,
        },
        parameterRefs,
        complete: complete && responsesStatus === 'complete',
      });
    }
  }
  if (!operations.length) {
    diagnose(
      rootContext,
      'OPENAPI_NO_OPERATIONS',
      'warning',
      'The specification declares no operations under "paths".',
      '/paths',
      'Check that the specification URL points at the full document rather than a fragment.',
    );
  }
  const mapping = { operations, diagnostics, servers: rootServers, pathPrefix };
  return options.translatePointer
    ? translateMapping(mapping, options.translatePointer)
    : mapping;
}

const REFERENCE_ANNOTATIONS = new Set(['x-source-ref', 'x-circular-ref']);

/** Rewrites `#pointer` reference targets in the root document; targets in other documents are kept. */
function translateTarget(
  target: string,
  translate: (pointer: string) => string,
): string {
  return target.startsWith('#') ? `#${translate(target.slice(1))}` : target;
}

/** Rewrites OpenAPI evidence pointers and reference annotations anywhere inside a contract value. */
function translateContractValue(
  value: unknown,
  translate: (pointer: string) => string,
): unknown {
  if (Array.isArray(value))
    return value.map((item) => translateContractValue(item, translate));
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (REFERENCE_ANNOTATIONS.has(key) && typeof item === 'string')
        return [key, translateTarget(item, translate)];
      if (
        key === 'evidence' &&
        isObject(item) &&
        item.class === 'openapi' &&
        typeof item.source === 'string'
      )
        return [key, { ...item, source: translate(item.source) }];
      return [key, translateContractValue(item, translate)];
    }),
  );
}

/** Points every pointer a mapping reports into the original document rather than the one that was mapped. */
function translateMapping(
  mapping: OpenApiMapping,
  translate: (pointer: string) => string,
): OpenApiMapping {
  return {
    ...mapping,
    diagnostics: mapping.diagnostics.map((diagnostic) =>
      typeof diagnostic.details?.pointer === 'string'
        ? {
            ...diagnostic,
            details: {
              ...diagnostic.details,
              pointer: translate(diagnostic.details.pointer),
            },
          }
        : diagnostic,
    ),
    operations: mapping.operations.map((operation) => {
      const contract = translateContractValue(
        operation.contract,
        translate,
      ) as DocumentationContract;
      if (contract.source && typeof contract.source.pointer === 'string')
        contract.source.pointer = translate(contract.source.pointer);
      return {
        ...operation,
        pointer: translate(operation.pointer),
        contract,
        pointers: {
          operation: translate(operation.pointers.operation),
          security: translate(operation.pointers.security),
          servers: translate(operation.pointers.servers),
        },
        parameterRefs: new Map(
          [...operation.parameterRefs].map(([index, refs]) => [
            index,
            refs.map((ref) => translateTarget(ref, translate)),
          ]),
        ),
      };
    }),
  };
}
