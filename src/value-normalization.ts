import { normalizeWhitespace, unique } from './util.js';
import { arrayInnerType, vocabularyType } from './type-vocabulary.js';
import type {
  DocumentationContract,
  OptionalJsonValue,
  OptionalScalar,
} from './types.js';

export { arrayInnerType };

// Extended Arabic-Indic (Persian, U+06F0–U+06F9) and Arabic-Indic (U+0660–U+0669) digits map to ASCII.
export function normalizeDigits(value: OptionalScalar): string {
  return String(value)
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660));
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
  if (vocabularyType(raw) !== undefined) return true;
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
  const known = vocabularyType(raw);
  if (known) return known;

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
  return normalizeDocumentedType(value);
}
