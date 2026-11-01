import type { ExtractionDiagnostic } from '../evidence/model.js';
import type { JsonValue, ResponseField } from '../types.js';
import { arrayItemPath, joinPath } from '../path-model.js';
import { definedOnly } from '../util.js';
import type { OpenApiVersion } from './document.js';
import type { ReferenceResolver } from './references.js';

type JsonObject = { [key: string]: JsonValue };

/** Annotation naming the reference a resolved schema node came through. */
export const SOURCE_REF = 'x-source-ref';
/** Annotation marking a reference left unresolved because it would recurse forever. */
export const CIRCULAR_REF = 'x-circular-ref';

const MAX_DEPTH = 48;
const MAX_NODES = 5000;

// Keywords the field projection cannot express. They stay in resolved schemas but are diagnosed.
const UNSUPPORTED_KEYWORDS = [
  'not',
  'if',
  'then',
  'else',
  'patternProperties',
  'prefixItems',
  'dependentSchemas',
  'unevaluatedProperties',
  'unevaluatedItems',
  '$dynamicRef',
  'contains',
] as const;

export interface SchemaContext {
  resolver: ReferenceResolver;
  version: OpenApiVersion;
  sourceId?: string;
  operationId?: string;
  diagnostics: ExtractionDiagnostic[];
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function diagnose(
  context: SchemaContext,
  code: string,
  severity: ExtractionDiagnostic['severity'],
  message: string,
  pointer?: string,
  suggestion?: string,
): void {
  const key = `${code}|${pointer ?? ''}|${message}`;
  if (
    context.diagnostics.some(
      (entry) =>
        `${entry.code}|${entry.details?.pointer ?? ''}|${entry.message}` ===
        key,
    )
  )
    return;
  context.diagnostics.push({
    code,
    severity,
    message,
    sourceId: context.sourceId,
    operationId: context.operationId,
    suggestion,
    details: pointer ? { pointer } : undefined,
  });
}

export interface Dereferenced {
  value: unknown;
  uri: string;
  /** References followed to reach the value, outermost first. */
  refs: string[];
}

/**
 * Follows a chain of `$ref` objects to the first concrete value. In OpenAPI 3.1, sibling keywords next
 * to `$ref` (such as `description`) apply on top of the target; in 3.0 they are ignored by definition.
 */
export function dereference(
  node: unknown,
  baseUri: string,
  context: SchemaContext,
  pointer: string,
  active: readonly string[] = [],
): Dereferenced | undefined {
  let value = node;
  let uri = baseUri;
  const refs: string[] = [];
  const siblings: Record<string, unknown> = {};
  while (isObject(value) && typeof value.$ref === 'string') {
    const reference = value.$ref;
    if (context.version === '3.1') {
      for (const [key, sibling] of Object.entries(value))
        if (key !== '$ref' && !(key in siblings)) siblings[key] = sibling;
    }
    const result = context.resolver.resolve(reference, uri);
    if (!result.resolved) {
      diagnose(
        context,
        result.code,
        'warning',
        result.message,
        pointer,
        'Fix the reference or add the missing definition.',
      );
      return undefined;
    }
    if (
      active.includes(result.resolved.target) ||
      refs.includes(result.resolved.target)
    ) {
      diagnose(
        context,
        'OPENAPI_CIRCULAR_REFERENCE',
        'info',
        `Reference ${reference} is circular; it is kept as a reference rather than expanded.`,
        pointer,
      );
      return { value: { [CIRCULAR_REF]: result.resolved.target }, uri, refs };
    }
    refs.push(result.resolved.target);
    value = result.resolved.value;
    uri = result.resolved.location;
    if (refs.length > MAX_DEPTH) {
      diagnose(
        context,
        'OPENAPI_REFERENCE_DEPTH_EXCEEDED',
        'warning',
        `Reference chain at ${pointer} is deeper than ${MAX_DEPTH} links.`,
        pointer,
      );
      return undefined;
    }
  }
  if (Object.keys(siblings).length && isObject(value))
    value = { ...value, ...siblings };
  return { value, uri, refs };
}

function toJson(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value))
    return value as JsonValue;
  if (Array.isArray(value)) return value.map((item) => toJson(item) ?? null);
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) => {
        const converted = toJson(item);
        return converted === undefined ? [] : [[key, converted]];
      }),
    );
  }
  return undefined;
}

/**
 * Inlines references in a schema for normalized evidence. Each inlined node keeps the reference it
 * came from in `x-source-ref`; circular references remain markers instead of invented expansions.
 */
export function resolveSchema(
  node: unknown,
  baseUri: string,
  context: SchemaContext,
  pointer: string,
): JsonValue | undefined {
  let budget = MAX_NODES;
  const visit = (
    current: unknown,
    uri: string,
    at: string,
    active: readonly string[],
    depth: number,
  ): JsonValue | undefined => {
    if (--budget < 0) {
      if (budget === -1)
        diagnose(
          context,
          'OPENAPI_SCHEMA_TOO_LARGE',
          'warning',
          `Schema at ${pointer} exceeds ${MAX_NODES} nodes; the remainder is kept as references.`,
          pointer,
        );
      return isObject(current) && typeof current.$ref === 'string'
        ? { $ref: current.$ref }
        : undefined;
    }
    if (depth > MAX_DEPTH) return undefined;
    const resolved = dereference(current, uri, context, at, active);
    if (!resolved)
      return isObject(current) && typeof current.$ref === 'string'
        ? { $ref: current.$ref }
        : undefined;
    const { value, refs } = resolved;
    const nextActive = [...active, ...refs];
    let output: JsonValue | undefined;
    if (Array.isArray(value)) {
      output = value.map(
        (item, index) =>
          visit(item, resolved.uri, `${at}/${index}`, nextActive, depth + 1) ??
          null,
      );
    } else if (isObject(value)) {
      const entries = Object.entries(value).flatMap(([key, item]) => {
        // Literal data keywords are copied verbatim; only schema positions are resolved.
        const literal = [
          'example',
          'examples',
          'default',
          'enum',
          'const',
        ].includes(key);
        const converted = literal
          ? toJson(item)
          : visit(item, resolved.uri, `${at}/${key}`, nextActive, depth + 1);
        return converted === undefined ? [] : [[key, converted] as const];
      });
      output = Object.fromEntries(entries);
      if (refs.length && !(CIRCULAR_REF in output))
        (output as JsonObject)[SOURCE_REF] = refs[0];
    } else {
      output = toJson(value);
    }
    return output;
  };
  return visit(node, baseUri, pointer, [], 0);
}

export interface NormalizedType {
  type?: string;
  nullable: boolean;
}

/** Reads `type`, OpenAPI 3.0 `nullable`, and 3.1 type arrays and `anyOf` null branches. */
export function schemaType(schema: JsonObject): NormalizedType {
  const declared = schema.type;
  let nullable = schema.nullable === true;
  let type: string | undefined;
  if (Array.isArray(declared)) {
    const types = declared.filter(
      (entry): entry is string => typeof entry === 'string',
    );
    nullable ||= types.includes('null');
    const concrete = types.filter((entry) => entry !== 'null');
    type = concrete.length === 1 ? concrete[0] : undefined;
  } else if (typeof declared === 'string') {
    type = declared === 'null' ? undefined : declared;
    nullable ||= declared === 'null';
  }
  if (!type && !declared && isObject(schema.properties)) type = 'object';
  if (!type && !declared && schema.items !== undefined) type = 'array';
  return { type, nullable };
}

/** Splits `anyOf`/`oneOf` of exactly one schema plus `null` into that schema marked nullable. */
export function nullableBranch(schema: JsonObject): JsonObject | undefined {
  for (const keyword of ['anyOf', 'oneOf'] as const) {
    const branches = schema[keyword];
    if (!Array.isArray(branches) || branches.length !== 2) continue;
    const nonNull = branches.filter(
      (branch) => !(isObject(branch) && branch.type === 'null'),
    );
    if (nonNull.length === 1 && isObject(nonNull[0])) {
      const { [keyword]: _removed, ...rest } = schema;
      return { ...rest, ...(nonNull[0] as JsonObject), nullable: true };
    }
  }
  return undefined;
}

export interface FieldProjection {
  fields: ResponseField[];
  /** False when part of the schema could not be expressed as fields. */
  complete: boolean;
}

function mergeAllOf(
  schema: JsonObject,
  context: SchemaContext,
  pointer: string,
): JsonObject | undefined {
  const members = schema.allOf;
  if (!Array.isArray(members)) return schema;
  const { allOf: _allOf, ...rest } = schema;
  const merged: JsonObject = { ...rest };
  const properties: JsonObject = isObject(rest.properties)
    ? { ...(rest.properties as JsonObject) }
    : {};
  const required = new Set<string>(
    Array.isArray(rest.required)
      ? rest.required.filter((name): name is string => typeof name === 'string')
      : [],
  );
  for (const [index, member] of members.entries()) {
    if (!isObject(member)) continue;
    const memberSchema = member as JsonObject;
    const { type } = schemaType(memberSchema);
    if (
      (type && type !== 'object') ||
      memberSchema.oneOf ||
      memberSchema.anyOf ||
      memberSchema.allOf ||
      memberSchema[CIRCULAR_REF]
    ) {
      diagnose(
        context,
        'OPENAPI_UNSUPPORTED_COMPOSITION',
        'warning',
        `allOf member ${index} at ${pointer} is not a plain object schema; it was not merged into response fields.`,
        `${pointer}/allOf/${index}`,
        'Describe the merged object explicitly or supply an explicit contract file.',
      );
      return undefined;
    }
    for (const [name, property] of Object.entries(
      isObject(memberSchema.properties)
        ? (memberSchema.properties as JsonObject)
        : {},
    )) {
      if (
        name in properties &&
        JSON.stringify(properties[name]) !== JSON.stringify(property)
      ) {
        diagnose(
          context,
          'OPENAPI_UNSUPPORTED_COMPOSITION',
          'warning',
          `allOf members at ${pointer} define property ${name} differently; it was not merged.`,
          `${pointer}/allOf/${index}/properties/${name}`,
          'Define the property once or supply an explicit contract file.',
        );
        return undefined;
      }
      properties[name] = property;
    }
    for (const name of Array.isArray(memberSchema.required)
      ? memberSchema.required
      : [])
      if (typeof name === 'string') required.add(name);
  }
  merged.type = 'object';
  merged.properties = properties;
  if (required.size) merged.required = [...required].sort();
  return merged;
}

/**
 * Projects a resolved response schema into documented response fields using the canonical path
 * model (`items[].id`, `$[]` for a top-level array). Constructs that fields cannot represent are
 * diagnosed and leave the projection partial; nothing is guessed.
 */
export function schemaFields(
  root: JsonValue | undefined,
  context: SchemaContext,
  pointer: string,
): FieldProjection {
  const fields: ResponseField[] = [];
  let complete = true;
  const visit = (
    node: JsonValue | undefined,
    path: string,
    at: string,
    depth: number,
  ): void => {
    if (!isObject(node) || depth > MAX_DEPTH) return;
    let schema: JsonObject | undefined = (nullableBranch(node as JsonObject) ??
      node) as JsonObject;
    if (schema[CIRCULAR_REF]) return;
    for (const keyword of UNSUPPORTED_KEYWORDS) {
      if (schema[keyword] !== undefined) {
        complete = false;
        diagnose(
          context,
          'OPENAPI_UNSUPPORTED_KEYWORD',
          'info',
          `Schema keyword ${keyword} at ${at} cannot be expressed as response fields.`,
          `${at}/${keyword}`,
        );
      }
    }
    if (schema.oneOf || schema.anyOf) {
      complete = false;
      diagnose(
        context,
        'OPENAPI_UNSUPPORTED_COMPOSITION',
        'warning',
        `${schema.oneOf ? 'oneOf' : 'anyOf'} at ${at} has alternative shapes; its fields were not flattened.`,
        at,
        'Review the alternatives and describe the expected variant in an explicit contract file if needed.',
      );
      return;
    }
    schema = mergeAllOf(schema, context, at);
    if (!schema) {
      complete = false;
      return;
    }
    if (isObject(schema.additionalProperties)) {
      complete = false;
      diagnose(
        context,
        'OPENAPI_UNSUPPORTED_KEYWORD',
        'info',
        `additionalProperties at ${at} describes a map; map entries cannot be listed as fields.`,
        `${at}/additionalProperties`,
      );
    }
    const { type } = schemaType(schema);
    if (type === 'array') {
      const items = isObject(schema.items)
        ? (nullableBranch(schema.items as JsonObject) ??
          (schema.items as JsonObject))
        : undefined;
      visit(
        items,
        arrayItemPath(path === '$' ? '' : path),
        `${at}/items`,
        depth + 1,
      );
      return;
    }
    const properties = isObject(schema.properties)
      ? (schema.properties as JsonObject)
      : {};
    const required = new Set(
      Array.isArray(schema.required)
        ? schema.required.filter(
            (name): name is string => typeof name === 'string',
          )
        : [],
    );
    for (const [name, rawProperty] of Object.entries(properties)) {
      if (!isObject(rawProperty)) continue;
      const declared = (nullableBranch(rawProperty as JsonObject) ??
        rawProperty) as JsonObject;
      const property = declared.allOf
        ? (mergeAllOf(declared, context, `${at}/properties/${name}`) ??
          declared)
        : declared;
      const childPath = path === '$' ? name : joinPath(path, name);
      const { type: childType, nullable } = schemaType(property);
      const itemSchema = isObject(property.items)
        ? (property.items as JsonObject)
        : undefined;
      fields.push(
        definedOnly({
          name,
          path: childPath,
          pathConfidence: 'explicit',
          type: childType,
          itemsType: itemSchema ? schemaType(itemSchema).type : undefined,
          required: required.has(name),
          description:
            typeof property.description === 'string'
              ? property.description
              : undefined,
          example: property.example,
          allowedValues: Array.isArray(property.enum)
            ? property.enum
            : undefined,
          format:
            typeof property.format === 'string' ? property.format : undefined,
          nullable: nullable || undefined,
          evidence: { class: 'openapi', source: `${at}/properties/${name}` },
        }) as ResponseField,
      );
      visit(property, childPath, `${at}/properties/${name}`, depth + 1);
    }
  };
  visit(root, '$', pointer, 0);
  return { fields, complete };
}
