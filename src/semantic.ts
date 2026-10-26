import { normalizeWhitespace, unique } from './util.js';
import {
  arrayContainerPath,
  arrayItemPath,
  canonicalPath,
  fieldNameFromPath,
  joinPath,
  looksLikeCanonicalFieldPath,
  parentPath,
  pathSegments,
} from './path-model.js';
import type { DocumentationContract, OptionalJsonValue, OptionalScalar, ParameterContract, ResponseField, SemanticAssertion, SemanticToken } from './types.js';

const SIMPLE_TYPES = new Set(['string', 'boolean', 'bool', 'number', 'integer', 'int', 'object', 'json', 'array']);

// Extended Arabic-Indic (Persian, U+06F0–U+06F9) and Arabic-Indic (U+0660–U+0669) digits map to ASCII.
export function normalizeDigits(value: OptionalScalar): string {
  return String(value)
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06F0))
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660));
}

export function isIdentifier(value: OptionalScalar): boolean {
  return /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(normalizeWhitespace(value));
}

function arrayInnerType(rawType: OptionalScalar): string | undefined {
  const raw = normalizeWhitespace(rawType);
  const prefix = raw.match(/^array\s*([<\[])/i);
  if (!prefix) return undefined;
  const open = prefix[1];
  const close = open === '<' ? '>' : ']';
  const start = prefix[0].lastIndexOf(open);
  let depth = 0;
  for (let i = start; i < raw.length; i++) {
    if (raw[i] === open) depth += 1;
    else if (raw[i] === close) depth -= 1;
    if (depth === 0) {
      if (i !== raw.length - 1) return undefined;
      return normalizeWhitespace(raw.slice(start + 1, i)) || undefined;
    }
    if (depth < 0) return undefined;
  }
  return undefined;
}

function isQuotedLiteral(value: OptionalScalar): boolean {
  return /^(?:"[^"]*"|'[^']*'|`[^`]*`)$/.test(normalizeWhitespace(value));
}

function rawLiteralParts(rawType: OptionalScalar): string[] {
  const raw = arrayInnerType(rawType) ?? normalizeWhitespace(rawType);
  if (raw.includes('|')) return raw.split('|').map(normalizeWhitespace).filter(Boolean);
  return isQuotedLiteral(raw) ? [raw] : [];
}

export function parseUnionValues(rawType: string): string[] {
  return unique(rawLiteralParts(rawType)
    .map((part) => part.replace(/^["'`]|["'`]$/g, ''))
    .filter(Boolean));
}

export function isTypeExpression(value: OptionalScalar): boolean {
  const raw = normalizeWhitespace(value);
  const lower = raw.toLowerCase();
  if (SIMPLE_TYPES.has(lower)) return true;
  if (arrayInnerType(raw)) return true;
  if (isQuotedLiteral(raw)) return true;
  const values = parseUnionValues(raw);
  return values.length >= 2 && values.every((v) => /^-?\d+(?:\.\d+)?$/.test(normalizeDigits(v)) || /^[A-Za-z_][\w.-]*$/.test(v));
}

export function normalizeDocumentedType(rawType: OptionalScalar): string | undefined {
  const raw = normalizeWhitespace(rawType);
  const lower = raw.toLowerCase();
  if (/^array(?:\s*<|\s*\[|$)/i.test(raw)) return 'array';
  if (/bool/.test(lower)) return 'boolean';
  if (/int/.test(lower)) return 'integer';
  if (/float|double|number|decimal/.test(lower)) return 'number';
  if (/object|json/.test(lower)) return 'object';
  if (/string|text|char/.test(lower)) return 'string';

  const literalParts = rawLiteralParts(raw);
  if (literalParts.some(isQuotedLiteral)) return 'string';
  const values = parseUnionValues(raw);
  if (values.length) {
    const normalized = values.map(normalizeDigits);
    if (normalized.every((v) => /^-?\d+$/.test(v))) return 'integer';
    if (normalized.every((v) => /^-?\d+(?:\.\d+)?$/.test(v))) return 'number';
    return 'string';
  }
  return lower || undefined;
}

export function normalizeDocumentedValue(value: OptionalJsonValue, declaredType?: string): OptionalJsonValue {
  if (value === undefined || value === null) return value;
  const type = normalizeDocumentedType(declaredType) ?? declaredType;
  const text = typeof value === 'string' ? normalizeDigits(normalizeWhitespace(value)) : String(value);

  if (type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (/^true$/i.test(text)) return true;
    if (/^false$/i.test(text)) return false;
    return value;
  }

  if (type === 'integer') {
    if (typeof value === 'number') return value;
    if (/^-?\d+$/.test(text)) {
      const parsed = Number(text);
      if (Number.isSafeInteger(parsed)) return parsed;
    }
    return value;
  }

  if (type === 'number') {
    if (typeof value === 'number') return value;
    if (/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) {
      const parsed = Number(text);
      if (Number.isFinite(parsed)) return parsed;
    }
    return value;
  }

  if (type === 'string') return typeof value === 'string' ? value : String(value);

  if ((type === 'array' || type === 'object') && typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (type === 'array' ? Array.isArray(parsed) : parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch { /* retain non-JSON documented examples */ }
  }
  return value;
}

export function normalizeDocumentedContractValues(contract: DocumentationContract): DocumentationContract {
  const parameters = (contract.parameters ?? []).map((parameter) => ({
    ...parameter,
    example: normalizeDocumentedValue(parameter.example, parameter.type),
    default: normalizeDocumentedValue(parameter.default, parameter.type),
    min: normalizeDocumentedValue(parameter.min, parameter.type),
    max: normalizeDocumentedValue(parameter.max, parameter.type),
    allowedValues: parameter.allowedValues
      ? unique(parameter.allowedValues.map((value) => normalizeDocumentedValue(value, parameter.type)))
      : undefined,
  }));
  const documentedResponseFields = (contract.documentedResponseFields ?? []).map((field) => ({
    ...field,
    example: normalizeDocumentedValue(field.example, field.type),
  }));
  return { ...contract, parameters, documentedResponseFields };
}

export function documentedArrayItemType(rawType: string): string | undefined {
  const inner = arrayInnerType(rawType);
  if (!inner) return undefined;
  const normalized = normalizeDocumentedType(inner);
  if (['string', 'boolean', 'integer', 'number', 'array', 'object'].includes(normalized)) return normalized;
  return 'object';
}

function nextCodeIndex(tokens: SemanticToken[], start: number): number {
  for (let i = start + 1; i < tokens.length; i++) {
    if (tokens[i].kind === 'code') return i;
    if (tokens[i].kind === 'heading') return -1;
  }
  return -1;
}

function detectFieldStarts(tokens: SemanticToken[]): Array<{ index: number; typeIndex: number }> {
  const starts: Array<{ index: number; typeIndex: number }> = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].kind !== 'code' || !isIdentifier(tokens[i].text)) continue;
    const typeIndex = nextCodeIndex(tokens, i);
    if (typeIndex < 0 || !isTypeExpression(tokens[typeIndex].text)) continue;
    if (isQuotedLiteral(tokens[typeIndex].text)
      && tokens.slice(i + 1, typeIndex).some((token) => token.kind === 'text')) continue;
    starts.push({ index: i, typeIndex });
    i = typeIndex;
  }
  return starts;
}

function segmentText(tokens: SemanticToken[]): string {
  return normalizeWhitespace(tokens.map((t) => t.text).join(' '));
}

function valueAfterLabel(tokens: SemanticToken[], labelPattern: RegExp): string | undefined {
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].kind !== 'text' || !labelPattern.test(tokens[i].text)) continue;
    const inline = tokens[i].text.match(labelPattern)?.[1];
    if (inline) return normalizeWhitespace(inline).replace(/^["'`]|["'`]$/g, '');
    for (let j = i + 1; j < tokens.length; j++) {
      if (tokens[j].kind === 'code') return normalizeWhitespace(tokens[j].text).replace(/^["'`]|["'`]$/g, '');
      if (tokens[j].kind === 'heading') break;
    }
  }
  return undefined;
}

function extractDefaultFromSegment(tokens: SemanticToken[]): string | undefined {
  const joined = segmentText(tokens);
  const match = joined.match(/default\s*:\s*(["'`]?[A-Za-z0-9_.-]+["'`]?)/i);
  return match?.[1]?.replace(/^["'`]|["'`]$/g, '');
}

function extractExampleFromSegment(tokens: SemanticToken[]): string | undefined {
  return valueAfterLabel(tokens, /example\s*:\s*(.*)$/i);
}

function cleanDescription(tokens: SemanticToken[], name: string, rawType: string): string | undefined {
  let joined = segmentText(tokens);
  const prefix = new RegExp(`^${escapeRegExp(name)}\\s+${escapeRegExp(rawType)}\\s*`, 'i');
  joined = joined.replace(prefix, '');
  const example = extractExampleFromSegment(tokens);
  if (example !== undefined) {
    const documentedExample = escapeRegExp(example);
    joined = joined.replace(
      new RegExp(`example\\s*:\\s*["'\\x60]?${documentedExample}["'\\x60]?`, 'ig'),
      ' ',
    );
  }
  joined = joined
    .replace(/\b(?:required|optional)\b/ig, ' ')
    .replace(/default\s*:\s*["'`]?[A-Za-z0-9_.-]+["'`]?/ig, ' ')
    .replace(/example\s*:\s*[^\s]+/ig, ' ');
  return normalizeWhitespace(joined) || undefined;
}

function escapeRegExp(value: string): string {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function numericBounds(values: OptionalJsonValue[]): { min?: number; max?: number } {
  if (!values?.length) return {};
  const normalized = values.map((v) => normalizeDigits(typeof v === 'object' ? JSON.stringify(v) : v));
  if (!normalized.every((v) => /^-?\d+(?:\.\d+)?$/.test(v))) return {};
  const nums = normalized.map(Number);
  return { min: Math.min(...nums), max: Math.max(...nums) };
}

export function parseParameterTokenSection(tokens: SemanticToken[], required?: boolean): ParameterContract[] {
  const starts = detectFieldStarts(tokens);
  const params: ParameterContract[] = [];
  for (let s = 0; s < starts.length; s++) {
    const start = starts[s];
    const end = starts[s + 1]?.index ?? tokens.length;
    const segment = tokens.slice(start.index, end);
    const name = normalizeWhitespace(tokens[start.index].text);
    const rawType = normalizeWhitespace(tokens[start.typeIndex].text);
    const type = normalizeDocumentedType(rawType);
    const itemsType = type === 'array' ? documentedArrayItemType(rawType) : undefined;
    const valueType = itemsType ?? type;
    const allowedValues = parseUnionValues(rawType).map((value) => normalizeDocumentedValue(value, valueType));
    // String-valued unions stay strings even when their members look numeric; only numeric types carry bounds.
    const bounds = valueType === 'integer' || valueType === 'number' ? numericBounds(allowedValues) : {};
    params.push({
      name,
      type,
      rawType,
      itemsType,
      required,
      description: cleanDescription(segment, name, rawType),
      example: normalizeDocumentedValue(extractExampleFromSegment(segment), type),
      default: normalizeDocumentedValue(extractDefaultFromSegment(segment), type),
      allowedValues: allowedValues.length ? allowedValues : undefined,
      ...bounds,
    });
  }
  return params;
}

function explicitPathFromSegment(segment: SemanticToken[], name: string, typeIndexWithinSegment: number): string | undefined {
  const candidates = segment
    .slice(typeIndexWithinSegment + 1)
    .filter((t) => t.kind === 'code')
    .map((t) => normalizeWhitespace(t.text));
  return candidates.find((value) => looksLikeCanonicalFieldPath(value, name));
}

function responseFieldRecord({ name, rawType, type, path, description, example, pathConfidence, synthetic = false, itemSchema, allowedValues }: ResponseField): ResponseField {
  const normalizedPath = path ? canonicalPath(path) : null;
  return {
    name,
    path: normalizedPath,
    pathSegments: normalizedPath ? pathSegments(normalizedPath) : [],
    type,
    rawType,
    description,
    example: normalizeDocumentedValue(example, type),
    pathConfidence,
    synthetic,
    itemSchema,
    allowedValues,
  };
}

function tokenListDepth(token: SemanticToken): number | null {
  return Number.isInteger(token?.listDepth) ? token.listDepth : null;
}

export function parseResponseFieldTokenSection(tokens: SemanticToken[]): ResponseField[] {
  const starts = detectFieldStarts(tokens);
  const fields: ResponseField[] = [];
  // Maps a documented list-item depth to the canonical path that should parent
  // direct child list items. This uses explicit DOM hierarchy, never mere order.
  const childParentByDepth = new Map<number, string>();

  for (let s = 0; s < starts.length; s++) {
    const start = starts[s];
    const end = starts[s + 1]?.index ?? tokens.length;
    const segment = tokens.slice(start.index, end);
    const name = normalizeWhitespace(tokens[start.index].text);
    const rawType = normalizeWhitespace(tokens[start.typeIndex].text);
    const type = normalizeDocumentedType(rawType);
    const localTypeIndex = start.typeIndex - start.index;
    const explicitRaw = explicitPathFromSegment(segment, name, localTypeIndex);
    const explicitCanonical = explicitRaw ? canonicalPath(explicitRaw) : null;
    const depth = tokenListDepth(tokens[start.index]);

    let path = null;
    let pathConfidence = 'unresolved';
    if (explicitCanonical) {
      path = type === 'array' ? arrayContainerPath(explicitCanonical) : explicitCanonical;
      pathConfidence = 'explicit';
    } else if (depth !== null && depth <= 1) {
      // A field that is structurally a top-level list item is safely rooted.
      path = name;
      pathConfidence = 'structural-root';
    } else if (depth !== null && depth > 1) {
      const parent = childParentByDepth.get(depth - 1);
      if (parent) {
        path = joinPath(parent, name);
        pathConfidence = 'structural-parent';
      }
    }

    const description = cleanDescription(segment, name, rawType);
    const example = extractExampleFromSegment(segment);
    const allowedValues = parseUnionValues(rawType).map((value) => normalizeDocumentedValue(value, type));
    fields.push(responseFieldRecord({
      name, rawType, type, path, description, example, pathConfidence,
      allowedValues: allowedValues.length ? allowedValues : undefined,
    }));

    if (depth !== null) {
      // Moving to a sibling/ancestor invalidates deeper ancestry.
      for (const existingDepth of [...childParentByDepth.keys()]) {
        if (existingDepth >= depth) childParentByDepth.delete(existingDepth);
      }
    }

    if (!path) continue;

    if (type === 'array') {
      let itemSchema = arrayInnerType(rawType);
      let itemPath = path;
      let itemDepth = 0;
      while (itemSchema) {
        itemPath = arrayItemPath(itemPath);
        itemDepth += 1;
        const normalizedItemType = normalizeDocumentedType(itemSchema);
        const itemType = ['string', 'boolean', 'integer', 'number', 'array', 'object'].includes(normalizedItemType)
          ? normalizedItemType
          : 'object';
        fields.push(responseFieldRecord({
          name: `${name}${'[]'.repeat(itemDepth)}`,
          rawType: itemSchema,
          type: itemType,
          path: itemPath,
          pathConfidence: 'synthetic-array-item',
          synthetic: true,
          itemSchema,
          description: undefined,
          example: undefined,
        }));
        if (itemType !== 'array') break;
        itemSchema = arrayInnerType(itemSchema);
      }
      if (depth !== null) childParentByDepth.set(depth, itemPath);
    } else if (type === 'object') {
      if (depth !== null) childParentByDepth.set(depth, path);
    }
  }

  const deduped: ResponseField[] = [];
  const seen = new Set<string>();
  for (const field of fields) {
    const key = `${field.path ?? `unresolved:${field.name}`}|${field.type ?? ''}|${field.synthetic ? 'synthetic' : 'documented'}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(field);
  }
  return deduped;
}

function terminalFieldMatches(parameter: ParameterContract, responseFields: ResponseField[]): ResponseField[] {
  return responseFields.filter((field) => !field.synthetic && field.path && fieldNameFromPath(field.path) === parameter.name);
}

function hasNegativeOmissionLanguage(text: string): boolean {
  return /(?:not\s+returned|not\s+included|omitted|absent|does\s+not\s+return)/i.test(text);
}

function hasPositivePresenceLanguage(text: string): boolean {
  return /(?:is\s+returned|included|present|contains)/i.test(text);
}

export function deriveSemanticAssertions(parameters: ParameterContract[] = [], responseFields: ResponseField[] = []): SemanticAssertion[] {
  const assertions: SemanticAssertion[] = [];
  for (const parameter of parameters) {
    const text = normalizeWhitespace(parameter.description ?? '');
    if (!text || parameter.type !== 'boolean') continue;
    const matches = terminalFieldMatches(parameter, responseFields);
    if (matches.length !== 1) continue;
    const path = matches[0].path;

    if (/\bfalse\b/i.test(text) && hasNegativeOmissionLanguage(text)) {
      assertions.push({
        id: `documented-${parameter.name}-false-field-absent`,
        source: { ...parameter.evidence, text },
        when: { parameter: parameter.name, equals: false },
        assert: { operation: 'fieldAbsent', path },
        confidence: 'explicit',
      });
    }
    if (/\btrue\b/i.test(text) && hasPositivePresenceLanguage(text)) {
      assertions.push({
        id: `documented-${parameter.name}-true-field-present`,
        source: { ...parameter.evidence, text },
        when: { parameter: parameter.name, equals: true },
        assert: { operation: 'fieldPresent', path },
        confidence: 'explicit',
      });
    }
    const fieldText = normalizeWhitespace(matches[0]?.description ?? '');
    if (new RegExp(`\\b${escapeRegExp(parameter.name)}\\s*=\\s*true\\b`, 'i').test(fieldText)
      && !assertions.some((assertion) => assertion.when.parameter === parameter.name
        && assertion.when.equals === true
        && assertion.assert.path === path)) {
      assertions.push({
        id: `documented-${parameter.name}-true-field-present`,
        source: { ...parameter.evidence, text: fieldText },
        when: { parameter: parameter.name, equals: true },
        assert: { operation: 'fieldPresent', path },
        confidence: 'explicit',
      });
    }
  }
  return assertions;
}
