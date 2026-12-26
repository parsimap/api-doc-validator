import path from 'node:path';
import { ensureDir, escapeMarkdown, nowIso } from './util.js';
import { writeCompactJson, writeJson, writeText } from './output/write.js';
import { collectRedactionPolicy, redactDeep } from './redact.js';
import { buildEvidenceArtifact, buildOutputModels } from './output-model.js';
import { endpointArtifactSlug } from './output/paths.js';
import type { ParameterProvenanceMap } from './output/parameter-provenance.js';
import {
  parameterSection,
  type ReviewParameter,
} from './output/review-parameters.js';
import { packageLink } from './output/markdown-links.js';
import { endpointOutcomeLines } from './output/review-outcome.js';
import {
  claimConflictLines,
  type ReviewClaimConflict,
} from './output/review-claim-conflicts.js';
import {
  sourceConflictLines,
  type ReviewSourceConflict,
} from './output/review-source-conflicts.js';
import {
  buildEvidenceIndex,
  executionEvidenceArtifact,
} from './output/evidence-index.js';
import {
  ENDPOINT_REPORT_SCHEMA_PATH,
  EVIDENCE_INDEX_SCHEMA_PATH,
  EXECUTION_EVIDENCE_SCHEMA_PATH,
} from './output/artifact-schemas.js';
import { assertValidArtifact } from './core/artifact-validation.js';
import type {
  Decision,
  DocumentationContract,
  JsonValue,
  OptionalScalar,
  ReportEntry,
  UnknownRecord,
  ValidatorConfig,
  WriteEndpointReportInput,
} from './types.js';

interface ResponseVariant extends UnknownRecord {
  httpStatus?: number;
  httpStatuses?: number[];
  observedStatuses?: unknown[];
  applicationStatus?: unknown[];
  schemaRef?: string;
  observedSchema?: { fields?: unknown[] };
  fields?: unknown[];
  evidence?: string[];
}

interface ReviewResponseField {
  path?: string | null;
  name?: string;
  type?: string;
  itemsType?: string;
  presence?: string;
  conditionRef?: string;
  pathConfidence?: string;
  description?: string;
}
export interface ReviewOpenApiInput {
  operation?: { service?: string; method?: string; path?: string };
  decisions?: Decision[];
  parameters?: ReviewParameter[];
  responseSchema?: {
    body?: {
      mediaTypes?: string[];
      type?: string;
      format?: string;
      kind?: string;
    };
    fields?: ReviewResponseField[];
  };
  responseVariants?: Record<string, ResponseVariant>;
  responseObservations?: {
    typeConflicts?: object[];
    undocumentedFields?: object[];
    unobservedDocumentedFields?: object[];
    conditionalFields?: object[];
  };
  conditionalBehavior?: Array<{
    verification?: string;
    when?: object;
    effect?: Record<string, JsonValue>;
    evidence?: string[];
  }>;
  verifiedBehavior?: Array<{
    result?: string;
    claim?: string;
    evidence: string[];
  }>;
  findings?: Array<{
    severity?: string;
    category?: string;
    summary?: string;
    evidence?: string[];
  }>;
  sourceConflicts?: ReviewSourceConflict[];
}
interface ReviewExecution {
  id?: string;
  rule?: string;
  result?: {
    httpStatus?: number;
    acceptance?: string;
    applicationStatus?: JsonValue;
    expectedAcceptance?: string;
    expectation?: string;
    overall?: string;
    reason?: string;
  };
  evidenceRef?: string;
  structuralChanges?: {
    sameStructure?: boolean;
    removedSubtrees?: string[];
    addedSubtrees?: string[];
    arrayLengthChanges?: object[];
    changedValues?: object[];
  };
}
export interface ReviewReport {
  documentationUrl?: string;
  sourceCompleteness?: DocumentationContract['sourceCompleteness'];
  executions?: ReviewExecution[];
}

function displayValue(value: JsonValue | undefined): OptionalScalar {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

function mdTable(headers: string[], rows: OptionalScalar[][]): string {
  const header = `| ${headers.join(' | ')} |`;
  const separator = `| ${headers.map(() => '---').join(' | ')} |`;
  return [
    header,
    separator,
    ...rows.map((row) => `| ${row.map(escapeMarkdown).join(' | ')} |`),
  ].join('\n');
}

/** Renders `review.md`; exported for tests, not part of the package API. */
export function reviewMarkdown(
  openapiInput: ReviewOpenApiInput,
  report: ReviewReport,
  provenance?: ParameterProvenanceMap,
  claimConflicts: readonly ReviewClaimConflict[] = [],
): string {
  const lines = [
    `# ${openapiInput.operation?.service ?? ''}`,
    '',
    `- Documentation: ${report.documentationUrl}`,
    `- Endpoint: \`${openapiInput.operation?.method ?? '?'} ${openapiInput.operation?.path ?? '?'}\``,
    ...endpointOutcomeLines(
      report.executions ?? [],
      (openapiInput.decisions ?? []).filter(
        (decision) => decision.status === 'pending',
      ).length,
    ),
    `- Response extraction completeness: **${report.sourceCompleteness?.responses?.status ?? 'unknown'}**`,
    '',
    '## Contract',
    '',
  ];

  lines.push(...parameterSection(openapiInput.parameters, provenance));

  lines.push('', '## Documented response fields', '');
  if (openapiInput.responseSchema?.body) {
    const body = openapiInput.responseSchema.body;
    lines.push(
      `Binary response: \`${body.mediaTypes?.join(', ') ?? body.type ?? 'binary'}\` (${body.format ?? body.kind ?? 'binary'}).`,
    );
  } else if (openapiInput.responseSchema?.fields?.length) {
    lines.push(
      mdTable(
        [
          'Canonical path',
          'Type',
          'Items',
          'Presence',
          'Condition',
          'Path confidence',
          'Description',
        ],
        openapiInput.responseSchema.fields.map((field) => [
          field.path ?? field.name,
          field.type ?? '',
          field.itemsType ?? '',
          field.presence ?? '',
          field.conditionRef ?? '',
          field.pathConfidence ?? '',
          field.description ?? '',
        ]),
      ),
    );
  } else {
    lines.push('_No documented response field structure was parsed._');
  }

  lines.push('', '## Response variants', '');
  if (openapiInput.responseVariants) {
    const variants = Object.entries(openapiInput.responseVariants) as [
      string,
      ResponseVariant,
    ][];
    lines.push(
      mdTable(
        ['Variant', 'HTTP status', 'Application status', 'Fields', 'Evidence'],
        variants.map(([name, variant]) => [
          name,
          variant.httpStatus ?? variant.httpStatuses?.join(', ') ?? '',
          variant.observedStatuses?.map(String).join(', ') ??
            variant.applicationStatus?.map(String).join(', ') ??
            '',
          variant.schemaRef ??
            `${variant.observedSchema?.fields?.length ?? variant.fields?.length ?? 0} summarized field(s)`,
          variant.evidence?.join(', ') ?? '',
        ]),
      ),
    );
  } else {
    lines.push('_No runtime response variants were observed._');
  }

  lines.push('', '## Response observations', '');
  if (openapiInput.responseObservations) {
    const observations = openapiInput.responseObservations;
    const summaries = [
      observations.typeConflicts?.length
        ? `${observations.typeConflicts.length} type conflict(s)`
        : null,
      observations.undocumentedFields?.length
        ? `${observations.undocumentedFields.length} stable undocumented field(s)`
        : null,
      observations.unobservedDocumentedFields?.length
        ? `${observations.unobservedDocumentedFields.length} unobserved documented field(s)`
        : null,
      observations.conditionalFields?.length
        ? `${observations.conditionalFields.length} conditional field root(s)`
        : null,
    ].filter(Boolean);
    lines.push(
      summaries.length
        ? `- ${summaries.join('; ')}.`
        : '_No response-schema deviations were observed._',
    );
  } else {
    lines.push('_No response-schema deviations were observed._');
  }

  lines.push('', '## Execution summary', '');
  if (report.executions?.length) {
    lines.push(
      mdTable(
        [
          'ID',
          'Rule',
          'HTTP',
          'Acceptance',
          'Status',
          'Expectation',
          'Overall',
          'Evidence',
        ],
        report.executions.map((execution) => [
          execution.id,
          execution.rule,
          execution.result.httpStatus ?? 0,
          execution.result.acceptance ?? '',
          displayValue(execution.result?.applicationStatus) ?? '',
          execution.result.expectation ?? '',
          execution.result.overall ?? '',
          packageLink(execution.evidenceRef),
        ]),
      ),
    );
  } else {
    lines.push('_No runtime requests executed._');
  }

  lines.push('', '## Important verified semantics', '');
  if (
    openapiInput.conditionalBehavior?.length ||
    openapiInput.verifiedBehavior?.length
  ) {
    for (const behavior of openapiInput.conditionalBehavior ?? []) {
      const effect = Object.entries(behavior.effect ?? {})[0];
      lines.push(
        `- **${behavior.verification}**: when \`${JSON.stringify(behavior.when)}\`, \`${effect?.[0] ?? 'assertion'} ${JSON.stringify(effect?.[1])}\` (${(behavior.evidence ?? []).map((id) => `\`${id}\``).join(', ') || 'not tested'})`,
      );
    }
    for (const behavior of openapiInput.verifiedBehavior ?? []) {
      lines.push(
        `- **${behavior.result}**: ${behavior.claim} (${behavior.evidence.map((id) => `\`${id}\``).join(', ')})`,
      );
    }
  } else {
    lines.push('_No documented behavior was verified._');
  }

  lines.push('', '## Structural observations', '');
  const structural = (report.executions ?? []).filter(
    (execution) => execution.structuralChanges,
  );
  if (!structural.length) {
    lines.push('_No accepted baseline/probe pair was available._');
  } else {
    for (const execution of structural) {
      const changes = execution.structuralChanges;
      const summaries = [
        changes.sameStructure ? 'structure unchanged' : 'structure changed',
        changes.removedSubtrees?.length
          ? `removed: ${changes.removedSubtrees.join(', ')}`
          : null,
        changes.addedSubtrees?.length
          ? `added: ${changes.addedSubtrees.join(', ')}`
          : null,
        changes.arrayLengthChanges?.length
          ? `${changes.arrayLengthChanges.length} array-cardinality change(s)`
          : null,
        changes.changedValues?.length
          ? `${changes.changedValues.length} scalar path change(s)`
          : null,
      ].filter(Boolean);
      lines.push(
        `- **${execution.id}**: ${summaries.join('; ')}. Details: ${packageLink(execution.evidenceRef)}`,
      );
    }
  }

  lines.push('', '## Findings', '');
  if (openapiInput.findings?.length) {
    for (const finding of openapiInput.findings) {
      lines.push(
        `- **[${finding.severity.toUpperCase()}] ${finding.category}:** ${finding.summary} Evidence: ${(finding.evidence ?? []).map((id) => `\`${id}\``).join(', ') || 'none'}`,
      );
    }
  } else {
    lines.push(
      '_No evidence-backed contradictions detected by the implemented checks._',
    );
  }

  lines.push('', '## Source conflicts', '');
  if (claimConflicts.length) {
    lines.push(
      ...claimConflicts.flatMap(claimConflictLines),
      '',
      'The evidence for each value above is listed in [source-conflicts.json](../../source-conflicts.json).',
    );
    if (openapiInput.sourceConflicts?.length) lines.push('');
  }
  if (openapiInput.sourceConflicts?.length) {
    for (const conflict of openapiInput.sourceConflicts)
      lines.push(...sourceConflictLines(conflict));
    lines.push(
      '',
      'The Postman differences above are also recorded in `sourceConflicts` and `postman.parameterDifferences` of [report.json](report.json).',
    );
  } else if (!claimConflicts.length) {
    lines.push('_No source conflicts detected._');
  }

  lines.push('', '## Human decisions', '');
  if (openapiInput.decisions?.length) {
    for (const decision of openapiInput.decisions) {
      lines.push(
        `- **${decision.status} — ${decision.id}:** ${decision.question}`,
      );
      if (decision.resolution)
        lines.push(
          `  - Resolution: \`${JSON.stringify(decision.resolution)}\``,
        );
    }
  } else {
    lines.push('_No human decisions required._');
  }

  lines.push(
    '',
    '## Evidence retrieval',
    '',
    `Raw request/response evidence is stored under \`evidence/\`, indexed in ${packageLink('evidence/index.json')}, and should be loaded only when a specific claim or finding needs inspection.`,
  );
  return `${lines.join('\n')}\n`;
}

function debugSource(contract: DocumentationContract) {
  return {
    service: contract.service,
    documentationUrl: contract.documentationUrl,
    endpoint: contract.endpoint,
    authentication: contract.authentication,
    parameters: contract.parameters,
    sampleRequests: contract.sampleRequests,
    sampleResponses: contract.sampleResponses,
    documentedResponse: contract.documentedResponse,
    documentedResponseFields: contract.documentedResponseFields,
    semanticAssertions: contract.semanticAssertions,
    sourceCompleteness: contract.sourceCompleteness,
    successCriteria: contract.successCriteria,
    referencedUrls: contract.referencedUrls,
    behavioralStatements: contract.behavioralStatements,
    applicationStatusLiterals: contract.applicationStatusLiterals,
    source: contract.source,
  };
}

/**
 * Writes `review.md`. The run writes it again with its source conflicts, which are known only
 * after every operation has been executed.
 */
export async function writeEndpointReview(
  config: ValidatorConfig,
  entry: Pick<ReportEntry, 'dir' | 'report' | 'openapiInput'>,
  provenance?: ParameterProvenanceMap,
  claimConflicts: readonly ReviewClaimConflict[] = [],
): Promise<void> {
  await writeText(
    path.join(entry.dir, 'review.md'),
    reviewMarkdown(
      entry.openapiInput as ReviewOpenApiInput,
      entry.report as ReviewReport,
      provenance,
      claimConflicts,
    ),
    collectRedactionPolicy(config),
  );
}

export async function writeEndpointReport({
  config,
  contract,
  postmanMatches,
  postmanAvailable,
  executions,
  observedShape,
  documentedShape: _documentedShape,
  findings,
  unknowns,
  probeSummary,
  parameterProvenance,
}: WriteEndpointReportInput): Promise<ReportEntry> {
  const secrets = collectRedactionPolicy(config);
  const slug = endpointArtifactSlug(contract);
  const dir = path.join(config.outputDir, 'endpoints', slug);
  await ensureDir(path.join(dir, 'evidence'));
  await ensureDir(path.join(dir, 'debug'));

  const safeContract = redactDeep(contract, secrets);
  const safeExecutions = redactDeep(executions, secrets);
  const models = buildOutputModels({
    contract: safeContract,
    postmanMatches: redactDeep(postmanMatches, secrets),
    postmanAvailable,
    executions: safeExecutions,
    observedShape: redactDeep(observedShape, secrets),
    findings: redactDeep(findings, secrets),
    unknowns: redactDeep(unknowns, secrets),
    probeSummary: redactDeep(probeSummary, secrets),
  });
  const report = { generatedAt: nowIso(), ...models.report };
  const evidenceIndex = buildEvidenceIndex(safeExecutions);
  const executionArtifacts = safeExecutions.map((execution) => ({
    path: executionEvidenceArtifact(String(execution.id ?? 'execution')),
    value: buildEvidenceArtifact(execution),
  }));
  assertValidArtifact(
    ENDPOINT_REPORT_SCHEMA_PATH,
    report,
    `endpoints/${slug}/report.json`,
  );
  assertValidArtifact(
    EVIDENCE_INDEX_SCHEMA_PATH,
    evidenceIndex,
    `endpoints/${slug}/evidence/index.json`,
  );
  for (const artifact of executionArtifacts)
    assertValidArtifact(
      EXECUTION_EVIDENCE_SCHEMA_PATH,
      artifact.value,
      `endpoints/${slug}/${artifact.path}`,
    );

  await writeCompactJson(
    path.join(dir, 'openapi-input.json'),
    models.openapiInput,
    secrets,
  );
  await writeJson(path.join(dir, 'report.json'), report, secrets);
  await writeJson(
    path.join(dir, 'evidence', 'index.json'),
    evidenceIndex,
    secrets,
  );
  await writeJson(
    path.join(dir, 'debug', 'source.json'),
    debugSource(safeContract),
    secrets,
  );
  const entry = { slug, dir, report, openapiInput: models.openapiInput };
  await writeEndpointReview(config, entry, parameterProvenance);

  for (const artifact of executionArtifacts) {
    await writeJson(
      path.join(dir, ...artifact.path.split('/')),
      artifact.value,
      secrets,
    );
  }

  return entry;
}
