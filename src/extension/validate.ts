import { operationId } from '../evidence/identity.js';
import type { ExtractionResult } from '../evidence/model.js';
import {
  validateEvidenceItem,
  validateSourceDescriptor,
  type ValidationIssue,
} from '../evidence/validate.js';

const COMPLETENESS = new Set(['complete', 'partial', 'unavailable']);
const CONFIDENCE = new Set(['high', 'medium', 'low']);
const SEVERITY = new Set(['info', 'warning', 'error']);
/** Metadata namespace reserved for core-stamped facts. */
export const RESERVED_METADATA_NAMESPACE = 'validator:';

/**
 * Reports values that cannot cross an extension boundary: functions, symbols, class instances
 * (including DOM or parser nodes), non-finite numbers, `undefined` inside arrays, and cycles.
 */
export function plainDataIssues(
  value: unknown,
  path = '',
  seen = new Set<object>(),
): ValidationIssue[] {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return [];
  if (typeof value === 'number')
    return Number.isFinite(value)
      ? []
      : [{ path, message: 'Numbers must be finite' }];
  if (value === undefined) return [];
  if (typeof value !== 'object')
    return [
      {
        path,
        message: `Unsupported ${typeof value} value; only JSON data may cross an extension boundary`,
      },
    ];
  if (seen.has(value))
    return [{ path, message: 'Circular references are not allowed' }];
  const prototype = Object.getPrototypeOf(value);
  if (Array.isArray(value)) {
    seen.add(value);
    const issues = value.flatMap((entry, index) =>
      entry === undefined
        ? [
            {
              path: `${path}.${index}`,
              message: 'Arrays must not contain undefined',
            },
          ]
        : plainDataIssues(entry, `${path}.${index}`, seen),
    );
    seen.delete(value);
    return issues;
  }
  if (prototype !== Object.prototype && prototype !== null) {
    return [
      {
        path,
        message: `Only plain objects may cross an extension boundary, received ${prototype?.constructor?.name ?? 'an object with a custom prototype'}`,
      },
    ];
  }
  seen.add(value);
  const issues = Object.entries(value).flatMap(([key, entry]) =>
    plainDataIssues(entry, path ? `${path}.${key}` : key, seen),
  );
  seen.delete(value);
  return issues;
}

export interface ProviderResultExpectations {
  /** The provider that produced the result; source and provenance must name it. */
  provider: { name: string; version: string };
  /** The source kind the input was claimed as. */
  kind?: string;
  /** The documentation adapter that produced the evidence, when the result came from an adapter. */
  adapter?: string;
}

function prefix(issues: ValidationIssue[], path: string): ValidationIssue[] {
  return issues.map((issue) => ({
    ...issue,
    path: issue.path ? `${path}.${issue.path}` : path,
  }));
}

/**
 * Validates an evidence-provider or documentation-adapter result before core processing: shape,
 * identity, provenance, candidate references, diagnostics, and JSON-only data.
 */
export function validateProviderResult(
  result: ExtractionResult,
  expected: ProviderResultExpectations,
): ValidationIssue[] {
  if (!result || typeof result !== 'object')
    return [
      {
        path: '',
        message: 'A provider must return an extraction result object',
      },
    ];
  const plain = plainDataIssues(result);
  if (plain.length) return plain;
  const issues: ValidationIssue[] = [];
  for (const field of [
    'operationCandidates',
    'evidence',
    'diagnostics',
  ] as const) {
    if (!Array.isArray(result[field]))
      issues.push({ path: field, message: 'Must be an array' });
  }
  if (!result.source || typeof result.source !== 'object')
    issues.push({ path: 'source', message: 'A source descriptor is required' });
  if (!COMPLETENESS.has(result.completeness))
    issues.push({
      path: 'completeness',
      message: 'Must be complete, partial, or unavailable',
    });
  if (issues.length) return issues;

  const source = result.source;
  issues.push(...prefix(validateSourceDescriptor(source), 'source'));
  if (
    source.provider?.name !== expected.provider.name ||
    source.provider?.version !== expected.provider.version
  ) {
    issues.push({
      path: 'source.provider',
      message: `Must name the producing provider ${expected.provider.name}@${expected.provider.version}`,
    });
  }
  if (expected.kind && source.kind !== expected.kind)
    issues.push({
      path: 'source.kind',
      message: `Must be the claimed source kind ${expected.kind}`,
    });
  if ('plugin' in source)
    issues.push({
      path: 'source.plugin',
      message:
        'Plugin identity is stamped by the core and cannot be declared by a provider',
    });

  const evidenceIds = new Set<string>();
  for (const [index, item] of result.evidence.entries()) {
    const at = `evidence.${index}`;
    issues.push(...prefix(validateEvidenceItem(item), at));
    if (evidenceIds.has(item.id))
      issues.push({
        path: `${at}.id`,
        message: `Duplicate evidence ID: ${item.id}`,
      });
    evidenceIds.add(item.id);
    if (item.source?.sourceId !== source.id)
      issues.push({
        path: `${at}.source.sourceId`,
        message: 'Evidence must reference the result source',
      });
    if (item.provenance?.provider !== expected.provider.name)
      issues.push({
        path: `${at}.provenance.provider`,
        message: `Must name the producing provider ${expected.provider.name}`,
      });
    if (expected.adapter && item.provenance?.adapter !== expected.adapter)
      issues.push({
        path: `${at}.provenance.adapter`,
        message: `Must name the producing adapter ${expected.adapter}`,
      });
    if (item.modality === 'decided')
      issues.push({
        path: `${at}.modality`,
        message:
          'Providers cannot emit decided evidence; decisions come from explicit corrections and reviewers',
      });
    for (const key of Object.keys(item.metadata ?? {})) {
      if (key.startsWith(RESERVED_METADATA_NAMESPACE))
        issues.push({
          path: `${at}.metadata.${key}`,
          message: `The ${RESERVED_METADATA_NAMESPACE} metadata namespace is reserved for the core`,
        });
    }
  }
  for (const [index, item] of result.evidence.entries()) {
    for (const id of item.derivation?.inputEvidenceIds ?? []) {
      if (!evidenceIds.has(id))
        issues.push({
          path: `evidence.${index}.derivation.inputEvidenceIds`,
          message: `Derived evidence must reference evidence in the same result: ${id}`,
        });
    }
  }

  for (const [index, candidate] of result.operationCandidates.entries()) {
    const at = `operationCandidates.${index}`;
    const endpoint = candidate?.contract?.endpoint;
    if (!endpoint?.method || !endpoint.path) {
      issues.push({
        path: `${at}.contract.endpoint`,
        message: 'Candidates require an endpoint method and path',
      });
      continue;
    }
    if (
      !String(endpoint.path).startsWith('/') &&
      !/^https?:\/\//.test(String(endpoint.path))
    )
      issues.push({
        path: `${at}.contract.endpoint.path`,
        message: 'Must be an absolute path or URL',
      });
    if (candidate.id !== operationId(endpoint.method, endpoint.path))
      issues.push({
        path: `${at}.id`,
        message: 'Must equal the normalized operation ID of its endpoint',
      });
    if (!CONFIDENCE.has(candidate.confidence))
      issues.push({
        path: `${at}.confidence`,
        message: 'Must be high, medium, or low',
      });
    if (
      !Array.isArray(candidate.sourceEvidenceIds) ||
      !candidate.sourceEvidenceIds.length
    ) {
      issues.push({
        path: `${at}.sourceEvidenceIds`,
        message: 'Candidates must reference their supporting evidence',
      });
    } else {
      for (const id of candidate.sourceEvidenceIds)
        if (!evidenceIds.has(id))
          issues.push({
            path: `${at}.sourceEvidenceIds`,
            message: `Unknown evidence reference: ${id}`,
          });
    }
  }

  for (const [index, diagnostic] of result.diagnostics.entries()) {
    const at = `diagnostics.${index}`;
    if (
      typeof diagnostic?.code !== 'string' ||
      !/^[A-Z][A-Z0-9_]*$/.test(diagnostic.code)
    )
      issues.push({
        path: `${at}.code`,
        message: 'Diagnostic codes must be UPPER_SNAKE_CASE',
      });
    if (!SEVERITY.has(diagnostic?.severity))
      issues.push({
        path: `${at}.severity`,
        message: 'Must be info, warning, or error',
      });
    if (typeof diagnostic?.message !== 'string' || !diagnostic.message.trim())
      issues.push({ path: `${at}.message`, message: 'A message is required' });
    if (diagnostic?.sourceId !== undefined && diagnostic.sourceId !== source.id)
      issues.push({
        path: `${at}.sourceId`,
        message: 'Must reference the result source',
      });
  }
  return issues;
}

export function formatIssues(issues: readonly ValidationIssue[]): string {
  return issues
    .map((issue) => `${issue.path || '/'}: ${issue.message}`)
    .join('; ');
}
