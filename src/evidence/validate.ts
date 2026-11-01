import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type SourceDescriptor,
} from './model.js';

export interface ValidationIssue {
  path: string;
  message: string;
}

function isIsoDate(value: unknown): boolean {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

/**
 * Provider output is untrusted: a required string may be missing or of another type. Such a field
 * is reported like an empty one, so a malformed result yields issues instead of a TypeError.
 */
function blank(value: unknown): boolean {
  return typeof value !== 'string' || !value.trim();
}

export function validateSourceDescriptor(
  source: SourceDescriptor,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (source.schemaVersion !== SOURCE_DESCRIPTOR_SCHEMA_VERSION)
    issues.push({
      path: 'schemaVersion',
      message: `Expected ${SOURCE_DESCRIPTOR_SCHEMA_VERSION}`,
    });
  if (blank(source.id))
    issues.push({ path: 'id', message: 'Source ID is required' });
  if (blank(source.kind))
    issues.push({
      path: 'kind',
      message: 'Source kind is required and may be namespaced',
    });
  if (blank(source.locator))
    issues.push({ path: 'locator', message: 'Source locator is required' });
  if (blank(source.revision?.kind))
    issues.push({
      path: 'revision.kind',
      message: 'Revision kind is required',
    });
  if (blank(source.revision?.value))
    issues.push({
      path: 'revision.value',
      message: 'Revision value is required',
    });
  if (
    source.revision?.kind === 'sha256' &&
    !/^[a-f0-9]{64}$/i.test(String(source.revision.value ?? ''))
  ) {
    issues.push({
      path: 'revision.value',
      message: 'SHA-256 revisions must contain 64 hexadecimal characters',
    });
  }
  if (!isIsoDate(source.capturedAt))
    issues.push({
      path: 'capturedAt',
      message: 'Capture time must be an ISO-compatible date',
    });
  if (blank(source.provider?.name))
    issues.push({
      path: 'provider.name',
      message: 'Provider name is required',
    });
  if (blank(source.provider?.version))
    issues.push({
      path: 'provider.version',
      message: 'Provider version is required',
    });
  if (source.plugin !== undefined) {
    for (const key of ['name', 'version', 'apiVersion'] as const) {
      if (blank(source.plugin?.[key]))
        issues.push({
          path: `plugin.${key}`,
          message: 'Plugin identity requires name, version, and apiVersion',
        });
    }
  }
  if (source.lineage !== undefined && !Array.isArray(source.lineage)) {
    issues.push({ path: 'lineage', message: 'Lineage must be an array' });
  } else {
    for (const [index, lineage] of (source.lineage ?? []).entries()) {
      if (blank(lineage?.sourceId))
        issues.push({
          path: `lineage.${index}.sourceId`,
          message: 'Lineage source ID is required',
        });
      if (blank(lineage?.relation))
        issues.push({
          path: `lineage.${index}.relation`,
          message: 'Lineage relation is required',
        });
    }
  }
  return issues;
}

export function validateEvidenceItem(
  item: EvidenceItem,
  knownEvidenceIds?: ReadonlySet<string>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (item.schemaVersion !== EVIDENCE_ITEM_SCHEMA_VERSION)
    issues.push({
      path: 'schemaVersion',
      message: `Expected ${EVIDENCE_ITEM_SCHEMA_VERSION}`,
    });
  if (blank(item.id))
    issues.push({ path: 'id', message: 'Evidence ID is required' });
  if (blank(item.subject?.id))
    issues.push({ path: 'subject.id', message: 'Subject ID is required' });
  if (blank(item.subject?.kind))
    issues.push({ path: 'subject.kind', message: 'Subject kind is required' });
  if (blank(item.subject?.property))
    issues.push({
      path: 'subject.property',
      message: 'Subject property is required',
    });
  if (!['declared', 'observed', 'decided', 'derived'].includes(item.modality))
    issues.push({ path: 'modality', message: 'Unsupported evidence modality' });
  if (!['supports', 'contradicts', 'unresolved'].includes(item.state))
    issues.push({ path: 'state', message: 'Unsupported evidence state' });
  if (blank(item.source?.sourceId))
    issues.push({
      path: 'source.sourceId',
      message: 'Source reference is required',
    });
  if (blank(item.provenance?.provider))
    issues.push({
      path: 'provenance.provider',
      message: 'Provider provenance is required',
    });
  if (!isIsoDate(item.provenance?.capturedAt))
    issues.push({
      path: 'provenance.capturedAt',
      message: 'Capture time must be an ISO-compatible date',
    });

  if (item.modality === 'derived') {
    const inputs = item.derivation?.inputEvidenceIds;
    if (blank(item.derivation?.ruleId))
      issues.push({
        path: 'derivation.ruleId',
        message: 'Derived evidence requires a named rule',
      });
    if (!Array.isArray(inputs) || !inputs.length)
      issues.push({
        path: 'derivation.inputEvidenceIds',
        message: 'Derived evidence requires input evidence references',
      });
    else if (knownEvidenceIds) {
      for (const [index, id] of inputs.entries()) {
        if (!knownEvidenceIds.has(id))
          issues.push({
            path: `derivation.inputEvidenceIds.${index}`,
            message: `Unknown evidence reference: ${id}`,
          });
      }
    }
  } else if (item.derivation) {
    issues.push({
      path: 'derivation',
      message: 'Only derived evidence may declare a derivation',
    });
  }

  for (const key of Object.keys(item.metadata ?? {})) {
    if (!key.includes(':'))
      issues.push({
        path: `metadata.${key}`,
        message: 'Metadata keys must be namespaced (for example provider:key)',
      });
  }
  return issues;
}

export function assertValidExtractionBoundary(
  source: SourceDescriptor,
  evidence: EvidenceItem[],
): void {
  const sourceIssues = validateSourceDescriptor(source);
  const evidenceIssues = evidence.flatMap((item, index) =>
    validateEvidenceItem(item).map((issue) => ({
      ...issue,
      path: `evidence.${index}.${issue.path}`,
    })),
  );
  const duplicateIds = evidence.filter(
    (item, index) =>
      evidence.findIndex((candidate) => candidate.id === item.id) !== index,
  );
  for (const item of duplicateIds)
    evidenceIssues.push({
      path: 'evidence.id',
      message: `Duplicate evidence ID: ${item.id}`,
    });
  for (const [index, item] of evidence.entries()) {
    if (item.source?.sourceId !== source.id)
      evidenceIssues.push({
        path: `evidence.${index}.source.sourceId`,
        message: 'Evidence must reference the provider result source',
      });
  }
  const issues = [
    ...sourceIssues.map((issue) => ({
      ...issue,
      path: `source.${issue.path}`,
    })),
    ...evidenceIssues,
  ];
  if (issues.length)
    throw new Error(
      `Invalid provider result:\n${issues.map((issue) => `- ${issue.path}: ${issue.message}`).join('\n')}`,
    );
}
