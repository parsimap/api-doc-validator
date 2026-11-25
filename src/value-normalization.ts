import { normalizeWhitespace, unique } from './util.js';
import type {
  DocumentationContract,
  OptionalJsonValue,
  OptionalScalar,
} from './types.js';

const SIMPLE_TYPES = new Set([
  'string',
  'boolean',
  'bool',
  'number',
  'integer',
  'int',
  'object',
  'json',
  'array',
]);

// Extended Arabic-Indic (Persian, U+06F0–U+06F9) and Arabic-Indic (U+0660–U+0669) digits map to ASCII.
export function normalizeDigits(value: OptionalScalar): string {
  return String(value)
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660));
}

export function arrayInnerType(rawType: OptionalScalar): string | undefined {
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

export function isQuotedLiteral(value: OptionalScalar): boolean {
  return /^(?:"[^"]*"|'[^']*'|`[^`]*`)$/.test(normalizeWhitespace(value));
}

function rawLiteralParts(rawType: OptionalScalar): string[] {
  const raw = arrayInnerType(rawType) ?? normalizeWhitespace(rawType);
  if (raw.includes('|'))
    return raw.split('|').map(normalizeWhitespace).filter(Boolean);
  return isQuotedLiteral(raw) ? [raw] : [];
}

export function parseUnionValues(rawType: string): string[] {
  return unique(
    rawLiteralParts(rawType)
      .map((part) => part.replace(/^["'`]|["'`]$/g, ''))
      .filter(Boolean),
  );
}

export function isTypeExpression(value: OptionalScalar): boolean {
  const raw = normalizeWhitespace(value);
  const lower = raw.toLowerCase();
  if (SIMPLE_TYPES.has(lower)) return true;
  if (arrayInnerType(raw)) return true;
  if (isQuotedLiteral(raw)) return true;
  const values = parseUnionValues(raw);
  return (
    values.length >= 2 &&
    values.every(
      (v) =>
        /^-?\d+(?:\.\d+)?$/.test(normalizeDigits(v)) ||
        /^[A-Za-z_][\w.-]*$/.test(v),
    )
  );
}

export function normalizeDocumentedType(
  rawType: OptionalScalar,
): string | undefined {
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

export function normalizeDocumentedValue(
  value: OptionalJsonValue,
  declaredType?: string,
): OptionalJsonValue {
  if (value === undefined || value === null) return value;
  const type = normalizeDocumentedType(declaredType) ?? declaredType;
  const text =
    typeof value === 'string'
      ? normalizeDigits(normalizeWhitespace(value))
      : String(value);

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

  if (type === 'string')
    return typeof value === 'string' ? value : String(value);

  if ((type === 'array' || type === 'object') && typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (
        type === 'array'
          ? Array.isArray(parsed)
          : parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      )
        return parsed;
    } catch {
      /* retain non-JSON documented examples */
    }
  }
  return value;
}

export function normalizeDocumentedContractValues(
  contract: DocumentationContract,
): DocumentationContract {
  const parameters = (contract.parameters ?? []).map((parameter) => ({
    ...parameter,
    example: normalizeDocumentedValue(parameter.example, parameter.type),
    default: normalizeDocumentedValue(parameter.default, parameter.type),
    min: normalizeDocumentedValue(parameter.min, parameter.type),
    max: normalizeDocumentedValue(parameter.max, parameter.type),
    allowedValues: parameter.allowedValues
      ? unique(
          parameter.allowedValues.map((value) =>
            normalizeDocumentedValue(value, parameter.type),
          ),
        )
      : undefined,
  }));
  const documentedResponseFields = (
    contract.documentedResponseFields ?? []
  ).map((field) => ({
    ...field,
    example: normalizeDocumentedValue(field.example, field.type),
  }));
  return { ...contract, parameters, documentedResponseFields };
}

export function documentedArrayItemType(rawType: string): string | undefined {
  const inner = arrayInnerType(rawType);
  if (!inner) return undefined;
  const normalized = normalizeDocumentedType(inner);
  if (
    ['string', 'boolean', 'integer', 'number', 'array', 'object'].includes(
      normalized,
    )
  )
    return normalized;
  return 'object';
}

/** The JSON type a table's type cell names. */
export function normalizeTableType(value?: string): string | undefined {
  const t = normalizeWhitespace(value).toLowerCase();
  if (!t) return undefined;
  if (/bool/.test(t)) return 'boolean';
  if (/int|integer|long/.test(t)) return 'integer';
  if (/float|double|number|decimal/.test(t)) return 'number';
  if (/array|list|\[\]/.test(t)) return 'array';
  if (/object|json/.test(t)) return 'object';
  if (/string|text|char/.test(t)) return 'string';
  return t;
}
