import type { ExtractionDiagnostic } from '../evidence/model.js';
import {
  ConversionLog,
  convertParameterReference,
  convertSchema,
  convertSecuritySchemes,
  convertServers,
  DEFAULT_MEDIA_TYPE,
  FORM_MEDIA_TYPES,
  isObject,
  localDefinition,
  parameterSchema,
  SCHEMA_KEYWORDS,
  segment,
  stringList,
  type JsonObject,
  type PointerTranslation,
} from './swagger2-support.js';

export {
  pointerTranslator,
  type PointerTranslation,
} from './swagger2-support.js';

/**
 * Swagger 2.0 import. A Swagger document is converted into the OpenAPI 3.0 shape the mapper reads, and every
 * place the conversion moves a construct is recorded as a pointer translation, so evidence and diagnostics
 * point into the original Swagger document rather than into the converted object.
 */

export const SWAGGER2 = 'swagger-2.0' as const;

export interface Swagger2Conversion {
  /** OpenAPI 3.0.3 equivalent of the Swagger document. */
  document: Record<string, unknown>;
  pointers: PointerTranslation[];
  /** Constructs the conversion could not represent; pointers are into the original document. */
  diagnostics: ExtractionDiagnostic[];
  /** Notes on assumptions made while converting, such as a defaulted URL scheme. */
  notes: string[];
}

const HTTP_METHODS = new Set([
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
]);
const PARAMETER_LOCATIONS = new Set(['path', 'query', 'header']);
// `collectionFormat` values OpenAPI 3.0 can express for query parameters.
const QUERY_STYLES: Record<string, JsonObject> = {
  csv: { style: 'form', explode: false },
  multi: { style: 'form', explode: true },
  ssv: { style: 'spaceDelimited' },
  pipes: { style: 'pipeDelimited' },
};

interface ParameterEntry {
  /** The parameter as written, possibly a `$ref`. */
  raw: unknown;
  /** The parameter after following a local `#/parameters/` reference. */
  value?: JsonObject;
  /** Original pointer of the entry in its `parameters` list. */
  pointer: string;
  /** Original pointer of the definition, which differs from `pointer` when the entry is a reference. */
  definition: string;
}

interface ParameterGroups {
  parameters: unknown[];
  body: ParameterEntry[];
  form: ParameterEntry[];
}

/** Operation body and form parameters override path-level ones with the same name and location. */
function effective(
  inherited: ParameterEntry[],
  declared: ParameterEntry[],
): ParameterEntry[] {
  return [
    ...declared,
    ...inherited.filter(
      (entry) =>
        !declared.some(
          (local) =>
            local.value?.name === entry.value?.name &&
            local.value?.in === entry.value?.in,
        ),
    ),
  ];
}

class Converter {
  readonly log = new ConversionLog();

  constructor(
    private readonly root: JsonObject,
    private readonly locator: string,
  ) {}

  private mediaTypes(key: 'consumes' | 'produces', operation: JsonObject) {
    return (
      stringList(operation[key]) ??
      stringList(this.root[key]) ?? [DEFAULT_MEDIA_TYPE]
    );
  }

  /** Follows a document-local parameter reference; external ones cannot be classified without loading them. */
  private parameterEntry(raw: unknown, pointer: string): ParameterEntry {
    if (!isObject(raw)) return { raw, pointer, definition: pointer };
    if (typeof raw.$ref !== 'string')
      return { raw, value: raw, pointer, definition: pointer };
    const name = localDefinition(raw.$ref, 'parameters');
    const definitions = isObject(this.root.parameters)
      ? this.root.parameters
      : {};
    const value = name === undefined ? undefined : definitions[name];
    return name !== undefined && isObject(value)
      ? { raw, value, pointer, definition: `/parameters${segment(name)}` }
      : { raw, pointer, definition: pointer };
  }

  /** Converts a non-body parameter definition; `converted` and `original` are where it sits in each document. */
  private convertParameter(
    value: JsonObject,
    converted: string,
    original: string,
  ): JsonObject {
    const out: JsonObject = {};
    for (const [key, item] of Object.entries(value)) {
      if ((SCHEMA_KEYWORDS as readonly string[]).includes(key)) continue;
      if (key === 'collectionFormat' || key === 'x-nullable') continue;
      out[key === 'x-example' ? 'example' : key] = item;
    }
    out.schema = parameterSchema(value);
    this.log.map(converted, original);
    this.log.map(`${converted}/schema`, original);
    const format = value.collectionFormat;
    if (value.type !== 'array' || typeof format !== 'string') return out;
    const location = String(value.in);
    if (location === 'query' && QUERY_STYLES[format])
      Object.assign(out, QUERY_STYLES[format]);
    else if (format !== 'csv')
      this.log.unsupported(
        `Parameter ${String(value.name)} uses collectionFormat "${format}" in ${location}, which OpenAPI 3.0 cannot express; its serialization is not recorded.`,
        `${original}/collectionFormat`,
      );
    return out;
  }

  /** Converts one list entry that stays a parameter, appending it to `parameters`. */
  private keepParameter(entry: ParameterEntry, parameters: unknown[]): void {
    const at = `${entry.pointer.replace(/\/\d+$/, '')}/${parameters.length}`;
    const { raw, value } = entry;
    if (isObject(raw) && typeof raw.$ref === 'string') {
      if (!value)
        this.log.unsupported(
          `Parameter reference ${raw.$ref} is not a local #/parameters/ definition; it is kept unconverted and must already be OpenAPI 3.0 shaped to be read.`,
          entry.pointer,
        );
      parameters.push({ $ref: convertParameterReference(raw.$ref) });
      this.log.map(at, entry.pointer);
    } else if (!value || !PARAMETER_LOCATIONS.has(String(value.in))) {
      // Left as is so the mapper reports the invalid parameter against the original pointer.
      parameters.push(raw);
      this.log.map(at, entry.pointer);
    } else parameters.push(this.convertParameter(value, at, entry.pointer));
  }

  /**
   * Converts one `parameters` list, keeping non-body parameters in place (renumbered) and returning body and
   * form parameters separately so they can become a request body.
   */
  private convertParameterList(
    list: unknown,
    pointer: string,
  ): ParameterGroups {
    const groups: ParameterGroups = { parameters: [], body: [], form: [] };
    if (!Array.isArray(list)) return groups;
    list.forEach((raw, index) => {
      const entry = this.parameterEntry(raw, `${pointer}/${index}`);
      if (entry.value?.in === 'body') groups.body.push(entry);
      else if (entry.value?.in === 'formData') groups.form.push(entry);
      else this.keepParameter(entry, groups.parameters);
    });
    return groups;
  }

  /** A request body from a body parameter, with one media entry per `consumes` type. */
  private bodyRequest(
    body: ParameterEntry[],
    form: ParameterEntry[],
    consumes: string[],
    at: string,
  ): JsonObject | undefined {
    if (body.length > 1)
      this.log.unsupported(
        `Operation declares ${body.length} body parameters; only the first is converted.`,
        body[1].pointer,
      );
    if (form.length)
      this.log.unsupported(
        'Operation declares both body and formData parameters; the formData parameters are ignored.',
        form[0].pointer,
      );
    const [{ value: parameter, pointer, definition }] = body;
    if (!parameter) return undefined;
    const examples = isObject(parameter['x-examples'])
      ? parameter['x-examples']
      : {};
    const content: JsonObject = {};
    for (const mediaType of consumes) {
      const media: JsonObject = { schema: convertSchema(parameter.schema) };
      const mediaPointer = `${at}/content${segment(mediaType)}`;
      this.log.map(`${mediaPointer}/schema`, `${definition}/schema`);
      if (examples[mediaType] !== undefined) {
        media.example = examples[mediaType];
        this.log.map(
          `${mediaPointer}/example`,
          `${definition}/x-examples${segment(mediaType)}`,
        );
      }
      content[mediaType] = media;
    }
    this.log.map(at, pointer);
    this.log.map(`${at}/content`, definition, true);
    return {
      ...(typeof parameter.description === 'string'
        ? { description: parameter.description }
        : {}),
      required: parameter.required === true,
      content,
    };
  }

  /** A request body from form parameters: one object schema under each form media type. */
  private formRequest(
    form: ParameterEntry[],
    consumes: string[],
    at: string,
  ): JsonObject {
    const properties: JsonObject = {};
    const required: string[] = [];
    const named: Array<{ name: string; definition: string }> = [];
    for (const { value, pointer, definition } of form) {
      if (!value || typeof value.name !== 'string') {
        this.log.unsupported(
          'Form parameter is not a local definition with a name and was not converted.',
          pointer,
        );
        continue;
      }
      const schema = parameterSchema(value);
      if (typeof value.description === 'string')
        schema.description = value.description;
      properties[value.name] = schema;
      if (value.required === true) required.push(value.name);
      named.push({ name: value.name, definition });
    }
    const declared = consumes.filter((mediaType) =>
      FORM_MEDIA_TYPES.includes(mediaType.split(';')[0].trim().toLowerCase()),
    );
    const hasFile = form.some((entry) => entry.value?.type === 'file');
    const mediaTypes = declared.length
      ? declared
      : [hasFile ? 'multipart/form-data' : FORM_MEDIA_TYPES[0]];
    const content: JsonObject = {};
    for (const mediaType of mediaTypes) {
      content[mediaType] = {
        schema: {
          type: 'object',
          properties,
          ...(required.length ? { required } : {}),
        },
      };
      for (const { name, definition } of named)
        this.log.map(
          `${at}/content${segment(mediaType)}/schema/properties${segment(name)}`,
          definition,
        );
    }
    this.log.map(at, form[0].pointer, true);
    return { required: required.length > 0, content };
  }

  private convertHeaders(
    headers: unknown,
    converted: string,
    original: string,
  ): JsonObject | undefined {
    if (!isObject(headers)) return undefined;
    const out: JsonObject = {};
    for (const [name, header] of Object.entries(headers)) {
      if (!isObject(header)) continue;
      out[name] = {
        ...(typeof header.description === 'string'
          ? { description: header.description }
          : {}),
        schema: parameterSchema(header),
      };
      this.log.map(
        `${converted}${segment(name)}/schema`,
        `${original}${segment(name)}`,
      );
    }
    return out;
  }

  /** Response `schema` and `examples` as `content`, one entry per media type. */
  private responseContent(
    value: JsonObject,
    converted: string,
    definition: string,
    produces: string[],
  ): JsonObject | undefined {
    const examples = isObject(value.examples) ? value.examples : {};
    const mediaTypes = new Set([
      ...(value.schema !== undefined ? produces : []),
      ...Object.keys(examples),
    ]);
    if (!mediaTypes.size) return undefined;
    const content: JsonObject = {};
    for (const mediaType of mediaTypes) {
      const media: JsonObject = {};
      const mediaPointer = `${converted}/content${segment(mediaType)}`;
      if (value.schema !== undefined) {
        media.schema = convertSchema(value.schema);
        this.log.map(`${mediaPointer}/schema`, `${definition}/schema`);
      }
      if (examples[mediaType] !== undefined) {
        media.example = examples[mediaType];
        this.log.map(
          `${mediaPointer}/example`,
          `${definition}/examples${segment(mediaType)}`,
        );
      }
      content[mediaType] = media;
    }
    this.log.map(`${converted}/content`, definition, true);
    return content;
  }

  /** Converts a response, inlining a local `#/responses/` reference so it takes the operation's media types. */
  private convertResponse(
    raw: unknown,
    pointer: string,
    produces: string[],
  ): unknown {
    let value = raw;
    let definition = pointer;
    if (isObject(raw) && typeof raw.$ref === 'string') {
      const name = localDefinition(raw.$ref, 'responses');
      const definitions = isObject(this.root.responses)
        ? this.root.responses
        : {};
      if (name === undefined || !isObject(definitions[name])) {
        this.log.unsupported(
          `Response reference ${raw.$ref} is not a local #/responses/ definition and was kept unconverted.`,
          pointer,
        );
        return raw;
      }
      value = definitions[name];
      definition = `/responses${segment(name)}`;
    }
    if (!isObject(value)) return value;
    const out: JsonObject = { description: '' };
    for (const [key, item] of Object.entries(value))
      if (!['schema', 'examples', 'headers'].includes(key)) out[key] = item;
    const headers = this.convertHeaders(
      value.headers,
      `${pointer}/headers`,
      `${definition}/headers`,
    );
    if (headers) out.headers = headers;
    const content = this.responseContent(value, pointer, definition, produces);
    if (content) out.content = content;
    return out;
  }

  private components(): JsonObject | undefined {
    const components: JsonObject = {};
    if (isObject(this.root.definitions)) {
      this.log.map('/components/schemas', '/definitions');
      components.schemas = Object.fromEntries(
        Object.entries(this.root.definitions).map(([name, schema]) => [
          name,
          convertSchema(schema),
        ]),
      );
    }
    // Body and form definitions are inlined where operations use them; the rest stay reusable.
    const parameters: JsonObject = {};
    for (const [name, value] of Object.entries(
      isObject(this.root.parameters) ? this.root.parameters : {},
    )) {
      if (!isObject(value) || value.in === 'body' || value.in === 'formData')
        continue;
      parameters[name] = this.convertParameter(
        value,
        `/components/parameters${segment(name)}`,
        `/parameters${segment(name)}`,
      );
    }
    if (Object.keys(parameters).length) {
      this.log.map('/components/parameters', '/parameters');
      components.parameters = parameters;
    }
    const securitySchemes = convertSecuritySchemes(this.root, this.log);
    if (securitySchemes) components.securitySchemes = securitySchemes;
    return Object.keys(components).length ? components : undefined;
  }

  private operation(
    value: JsonObject,
    pointer: string,
    shared: ParameterGroups,
  ): JsonObject {
    const operation: JsonObject = {};
    const own = this.convertParameterList(
      value.parameters,
      `${pointer}/parameters`,
    );
    for (const [field, item] of Object.entries(value)) {
      if (field === 'parameters') {
        if (own.parameters.length) operation.parameters = own.parameters;
      } else if (field === 'responses' && isObject(item)) {
        const produces = this.mediaTypes('produces', value);
        operation.responses = Object.fromEntries(
          Object.entries(item).map(([status, response]) => [
            status,
            this.convertResponse(
              response,
              `${pointer}/responses${segment(status)}`,
              produces,
            ),
          ]),
        );
      } else if (!['consumes', 'produces', 'schemes'].includes(field))
        operation[field] = item;
    }
    const body = effective(shared.body, own.body);
    const form = effective(shared.form, own.form);
    const consumes = this.mediaTypes('consumes', value);
    const at = `${pointer}/requestBody`;
    const requestBody = body.length
      ? this.bodyRequest(body, form, consumes, at)
      : form.length
        ? this.formRequest(form, consumes, at)
        : undefined;
    if (body.length && !requestBody)
      this.log.unsupported(
        `Body parameter reference ${String((body[0].raw as JsonObject).$ref)} is not a local #/parameters/ definition and was not converted.`,
        body[0].pointer,
      );
    if (requestBody) operation.requestBody = requestBody;
    if (stringList(value.schemes))
      this.log.unsupported(
        'Operation-level schemes are not converted; the operation uses the document servers.',
        `${pointer}/schemes`,
      );
    return operation;
  }

  private pathItem(pathKey: string, raw: unknown): unknown {
    const pointer = `/paths${segment(pathKey)}`;
    if (!isObject(raw)) return raw;
    if (typeof raw.$ref === 'string') {
      this.log.unsupported(
        `Path item reference ${raw.$ref} is not converted; operations behind it are read as if they were OpenAPI 3.0.`,
        pointer,
      );
      return raw;
    }
    const shared = this.convertParameterList(
      raw.parameters,
      `${pointer}/parameters`,
    );
    const out: JsonObject = {};
    for (const [key, value] of Object.entries(raw)) {
      if (key === 'parameters') {
        if (shared.parameters.length) out.parameters = shared.parameters;
      } else if (HTTP_METHODS.has(key) && isObject(value))
        out[key] = this.operation(value, `${pointer}/${key}`, shared);
      else out[key] = value;
    }
    return out;
  }

  convert(): Record<string, unknown> {
    const document: Record<string, unknown> = { openapi: '3.0.3' };
    for (const [key, value] of Object.entries(this.root))
      if (
        ['info', 'tags', 'externalDocs', 'security'].includes(key) ||
        key.startsWith('x-')
      )
        document[key] = value;
    const servers = convertServers(this.root, this.locator, this.log);
    if (servers) document.servers = servers;
    document.paths = Object.fromEntries(
      Object.entries(isObject(this.root.paths) ? this.root.paths : {}).map(
        ([key, item]) =>
          key.startsWith('x-') ? [key, item] : [key, this.pathItem(key, item)],
      ),
    );
    const components = this.components();
    if (components) document.components = components;
    return document;
  }
}

/** Converts a Swagger 2.0 document into the OpenAPI 3.0 shape the mapper reads, recording original pointers. */
export function convertSwagger2(
  source: unknown,
  locator: string,
): Swagger2Conversion {
  const converter = new Converter(isObject(source) ? source : {}, locator);
  const document = converter.convert();
  const { pointers, diagnostics, notes } = converter.log;
  return { document, pointers, diagnostics, notes };
}
