import type { ExtractionDiagnostic } from '../evidence/model.js';
import { encodePointer } from './references.js';

/** Schema, server, and security conversions shared by the Swagger 2.0 converter, plus pointer bookkeeping. */

export type JsonObject = Record<string, unknown>;

/** A converted-document pointer prefix and the original Swagger pointer it stands for. */
export interface PointerTranslation {
  converted: string;
  original: string;
  /** Pointers beneath `converted` all map to `original` itself, because the converted subtree has no counterpart. */
  collapse?: boolean;
}

export const DEFAULT_MEDIA_TYPE = 'application/json';
export const FORM_MEDIA_TYPES = [
  'application/x-www-form-urlencoded',
  'multipart/form-data',
];
// Keywords a Swagger non-body parameter shares with a JSON schema; they move into the 3.0 parameter `schema`.
export const SCHEMA_KEYWORDS = [
  'type',
  'format',
  'items',
  'default',
  'maximum',
  'exclusiveMaximum',
  'minimum',
  'exclusiveMinimum',
  'maxLength',
  'minLength',
  'pattern',
  'maxItems',
  'minItems',
  'uniqueItems',
  'enum',
  'multipleOf',
] as const;
const OAUTH2_FLOWS: Record<string, string> = {
  implicit: 'implicit',
  password: 'password',
  application: 'clientCredentials',
  accessCode: 'authorizationCode',
};

export function isObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.length
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : undefined;
}

/** One pointer segment, encoded for appending to a pointer. */
export function segment(value: string): string {
  return encodePointer([value]);
}

/** The definition name a document-local reference such as `#/parameters/limit` names, if it has that form. */
export function localDefinition(
  reference: string,
  section: 'parameters' | 'responses',
): string | undefined {
  const match = reference.match(new RegExp(`^#/${section}/([^/]+)$`));
  return match?.[1].replaceAll('~1', '/').replaceAll('~0', '~');
}

/** Rewrites a document-local Swagger schema reference to where the converted document keeps the definition. */
function convertReference(reference: string): string {
  if (reference.startsWith('#/definitions/'))
    return `#/components/schemas/${reference.slice('#/definitions/'.length)}`;
  return reference;
}

export function convertParameterReference(reference: string): string {
  return reference.startsWith('#/parameters/')
    ? `#/components/parameters/${reference.slice('#/parameters/'.length)}`
    : reference;
}

function convertSchemaEntry(key: string, value: unknown, out: JsonObject) {
  if (key === '$ref' && typeof value === 'string')
    out.$ref = convertReference(value);
  else if (key === 'x-nullable') {
    if (value === true) out.nullable = true;
  } else if (key === 'discriminator' && typeof value === 'string')
    out.discriminator = { propertyName: value };
  else if (key === 'properties' && isObject(value))
    out.properties = Object.fromEntries(
      Object.entries(value).map(([name, schema]) => [
        name,
        convertSchema(schema),
      ]),
    );
  else if (['items', 'allOf', 'additionalProperties'].includes(key))
    out[key] = convertSchema(value);
  else out[key] = value;
}

/** Converts a Swagger schema object; the structure is unchanged, so pointers inside it need no translation. */
export function convertSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(convertSchema);
  if (!isObject(node)) return node;
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(node))
    convertSchemaEntry(key, value, out);
  if (out.type === 'file') {
    out.type = 'string';
    out.format = 'binary';
  }
  return out;
}

/** The JSON schema a Swagger non-body parameter, header, or `items` object describes. */
export function parameterSchema(node: JsonObject): JsonObject {
  const schema: JsonObject = {};
  for (const keyword of SCHEMA_KEYWORDS) {
    if (node[keyword] === undefined) continue;
    schema[keyword] =
      keyword === 'items' && isObject(node.items)
        ? parameterSchema(node.items)
        : node[keyword];
  }
  if (node['x-nullable'] === true) schema.nullable = true;
  return convertSchema(schema) as JsonObject;
}

/** Collects pointer translations, unsupported constructs, and assumptions while a document is converted. */
export class ConversionLog {
  readonly pointers: PointerTranslation[] = [];
  readonly diagnostics: ExtractionDiagnostic[] = [];
  readonly notes: string[] = [];

  map(converted: string, original: string, collapse = false): void {
    if (converted !== original)
      this.pointers.push({
        converted,
        original,
        ...(collapse ? { collapse } : {}),
      });
  }

  unsupported(message: string, pointer: string): void {
    this.diagnostics.push({
      code: 'OPENAPI_SWAGGER2_UNSUPPORTED',
      severity: 'warning',
      message,
      suggestion:
        'Convert the document to OpenAPI 3.x with a dedicated converter if this construct matters for validation.',
      details: { pointer },
    });
  }
}

/** `host`, `basePath`, and `schemes` as 3.0 servers; `locator` supplies the scheme when none is declared. */
export function convertServers(
  root: JsonObject,
  locator: string,
  log: ConversionLog,
): JsonObject[] | undefined {
  const host = typeof root.host === 'string' ? root.host : '';
  const basePath = typeof root.basePath === 'string' ? root.basePath : '';
  if (!host && !basePath) return undefined;
  log.map('/servers', host ? '/host' : '/basePath', true);
  if (!host) return [{ url: basePath }];
  const declared = stringList(root.schemes) ?? [];
  let schemes = declared.filter((scheme) =>
    ['http', 'https'].includes(scheme.toLowerCase()),
  );
  if (schemes.length < declared.length)
    log.unsupported(
      `Schemes ${declared.filter((scheme) => !schemes.includes(scheme)).join(', ')} are not HTTP and were not converted to servers.`,
      '/schemes',
    );
  if (!schemes.length) {
    const fromLocator = locator.match(/^(https?):\/\//i)?.[1];
    schemes = [fromLocator ?? 'https'];
    if (!fromLocator)
      log.notes.push(
        'The document declares no HTTP scheme, so https was assumed for its host.',
      );
  }
  return schemes.map((scheme) => ({
    url: `${scheme.toLowerCase()}://${host}${basePath}`,
  }));
}

function oauth2Scheme(
  name: string,
  definition: JsonObject,
  log: ConversionLog,
): JsonObject {
  const pointer = `/securityDefinitions${segment(name)}`;
  const flow = OAUTH2_FLOWS[String(definition.flow)];
  if (!flow)
    log.unsupported(
      `OAuth2 scheme ${name} declares unknown flow "${String(definition.flow)}".`,
      `${pointer}/flow`,
    );
  log.map(`/components/securitySchemes${segment(name)}/flows`, pointer, true);
  const settings: JsonObject = {};
  for (const key of ['authorizationUrl', 'tokenUrl'])
    if (definition[key] !== undefined) settings[key] = definition[key];
  settings.scopes = isObject(definition.scopes) ? definition.scopes : {};
  return {
    type: 'oauth2',
    ...(typeof definition.description === 'string'
      ? { description: definition.description }
      : {}),
    flows: flow ? { [flow]: settings } : {},
  };
}

/** `securityDefinitions` as 3.0 security schemes. */
export function convertSecuritySchemes(
  root: JsonObject,
  log: ConversionLog,
): JsonObject | undefined {
  if (!isObject(root.securityDefinitions)) return undefined;
  log.map('/components/securitySchemes', '/securityDefinitions');
  const out: JsonObject = {};
  for (const [name, definition] of Object.entries(root.securityDefinitions)) {
    if (!isObject(definition)) continue;
    const description =
      typeof definition.description === 'string'
        ? { description: definition.description }
        : {};
    if (definition.type === 'basic')
      out[name] = { type: 'http', scheme: 'basic', ...description };
    else if (definition.type === 'apiKey')
      out[name] = {
        type: 'apiKey',
        name: definition.name,
        in: definition.in,
        ...description,
      };
    else if (definition.type === 'oauth2')
      out[name] = oauth2Scheme(name, definition, log);
    else {
      log.unsupported(
        `Security definition ${name} has unknown type "${String(definition.type)}"; it is kept as declared.`,
        `/securityDefinitions${segment(name)}/type`,
      );
      out[name] = definition;
    }
  }
  return out;
}

/** Maps a pointer into the converted document back to the original Swagger document, using the longest prefix. */
export function pointerTranslator(
  translations: readonly PointerTranslation[],
): (pointer: string) => string {
  const ordered = [...translations].sort(
    (left, right) => right.converted.length - left.converted.length,
  );
  return (pointer) => {
    for (const entry of ordered) {
      if (pointer === entry.converted) return entry.original;
      if (pointer.startsWith(`${entry.converted}/`))
        return entry.collapse
          ? entry.original
          : `${entry.original}${pointer.slice(entry.converted.length)}`;
    }
    return pointer;
  };
}
