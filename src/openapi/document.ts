import { parseDocument as parseYamlDocument } from 'yaml';
import { sha256 } from '../evidence/identity.js';

export type OpenApiVersion = '3.0' | '3.1';

export type DocumentVersion =
  | { kind: 'openapi'; version: OpenApiVersion; declared: string }
  | { kind: 'swagger'; declared: string }
  | { kind: 'unknown'; declared?: string };

export class OpenApiParseError extends Error {
  constructor(
    readonly locator: string,
    message: string,
  ) {
    super(`OpenAPI document ${locator} could not be parsed: ${message}`);
    this.name = 'OpenApiParseError';
  }
}

function firstLine(value: string): string {
  return value.split('\n')[0];
}

/**
 * Parses JSON or YAML with safe defaults: the YAML core schema constructs only plain data, unknown
 * tags and duplicate keys are rejected, and alias expansion is bounded.
 */
export function parseDocumentText(
  text: string,
  locator: string,
): { format: 'json' | 'yaml'; value: unknown } {
  const trimmed = text.replace(/^﻿/, '').trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { format: 'json', value: JSON.parse(trimmed) };
    } catch (error) {
      throw new OpenApiParseError(
        locator,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  const document = parseYamlDocument(trimmed, {
    schema: 'core',
    uniqueKeys: true,
    merge: false,
    prettyErrors: false,
  });
  // Unknown tags would otherwise degrade silently to strings; a specification should not use them.
  const problem =
    document.errors[0] ??
    document.warnings.find((warning) => warning.code === 'TAG_RESOLVE_FAILED');
  if (problem) throw new OpenApiParseError(locator, firstLine(problem.message));
  try {
    return { format: 'yaml', value: document.toJS({ maxAliasCount: 100 }) };
  } catch (error) {
    throw new OpenApiParseError(
      locator,
      firstLine(error instanceof Error ? error.message : String(error)),
    );
  }
}

export interface ParsedSpecification {
  format: 'json' | 'yaml';
  revision: string;
  value: unknown;
}

export function parseSpecification(
  text: string,
  locator: string,
): ParsedSpecification {
  const { format, value } = parseDocumentText(text, locator);
  return { format, revision: sha256(text), value };
}

export function documentVersion(value: unknown): DocumentVersion {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return { kind: 'unknown' };
  const record = value as Record<string, unknown>;
  if (typeof record.openapi === 'string') {
    const match = record.openapi.match(/^3\.([01])\.\d+$/);
    if (match)
      return {
        kind: 'openapi',
        version: match[1] === '0' ? '3.0' : '3.1',
        declared: record.openapi,
      };
    return { kind: 'unknown', declared: record.openapi };
  }
  if (record.swagger !== undefined)
    return { kind: 'swagger', declared: String(record.swagger) };
  return { kind: 'unknown' };
}
