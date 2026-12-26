import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from '#cheerio';
import {
  acquireDocumentation,
  documentationSourceInput,
} from './acquisition.js';
import {
  createProfileRegistry,
  detectProfiles,
  type ProfileMatch,
} from './configuration/profiles.js';
import {
  isHtmlSource,
  isOpenApiSource,
  isPluginSource,
} from './configuration/sources.js';
import { PluginDiagnostics } from './extension/diagnostics.js';
import { extractPluginSource } from './plugins/sources.js';
import { extractSpecification } from './openapi/acquire.js';
import { extractDocumentationPage } from './openapi/discovered-sources.js';
import { createTextFetcher } from './openapi/fetch.js';
import type { TextFetcher } from './openapi/references.js';
import type { ResolvedSourceConfig } from './configuration/model.js';
import { sha256 } from './evidence/identity.js';
import {
  configuredCredentialLocations,
  type CredentialLocations,
} from './evidence/credentials.js';
import type {
  ExtractionDiagnostic,
  ExtractionResult,
} from './evidence/model.js';
import { collectRedactionPolicy, redactString } from './redact.js';
import { extractConfiguredOperationSource } from './run/configured-operation-source.js';
import { configuredSourceReference } from './sources/configured.js';
import { createDefaultProviderRegistry } from './sources/default-registry.js';
import { requestExampleSummary } from './sources/documentation-adapters/semantic-html.js';
import {
  INSPECTION_REPORT_SCHEMA_PATH,
  INSPECTION_REPORT_SCHEMA_VERSION,
} from './output/artifact-schemas.js';
import { assertValidArtifact } from './core/artifact-validation.js';
import type {
  DocumentationContract,
  ResolvedValidatorConfig,
} from './types.js';
import { ensureDir, nowIso, slugify } from './util.js';
import { writeJson, writeText } from './output/write.js';

export interface InspectionOptions {
  /** Machine-readable diagnostic report path. */
  reportPath?: string;
  /** Opt-in directory for sanitized page fixtures suitable for issue reports. */
  fixturesDir?: string;
  /** Overrides the report timestamp, for reproducible output. */
  generatedAt?: string;
}

type SectionStatus = 'complete' | 'partial' | 'unavailable';

interface InspectedOperation {
  operationId: string;
  method: string;
  path: string;
  endpointIdentity:
    'detected' | 'declared-attribute' | 'explicit-contract' | 'specification';
  requestExamples: { detected: number; parsed: number };
  parameters: { count: number; status: SectionStatus };
  responses: {
    status: SectionStatus;
    fields: number;
    unresolvedPaths: number;
    binary: boolean;
  };
}

interface SuggestedAction {
  code: string;
  action: string;
}

interface InspectedInput {
  sourceId: string;
  kind: string;
  locator: string;
  provider?: string;
  adapter?: string;
  configuredProfiles: string[];
  likelyProfiles: ProfileMatch[];
  completeness: ExtractionResult['completeness'];
  operations: InspectedOperation[];
  diagnostics: Array<
    Pick<
      ExtractionDiagnostic,
      'code' | 'severity' | 'message' | 'suggestion' | 'operationId'
    >
  >;
  suggestedActions: SuggestedAction[];
  fixture?: string;
}

export interface InspectionReport {
  schemaVersion: typeof INSPECTION_REPORT_SCHEMA_VERSION;
  generatedAt: string;
  mode: 'read-only';
  runtimeRequests: 0;
  summary: {
    inputs: number;
    inputsWithOperations: number;
    operations: number;
    failures: number;
    diagnostics: Record<string, number>;
  };
  sources: Array<{
    id: string;
    kind: string;
    provider: string;
    location: string;
    profiles: string[];
  }>;
  inputs: InspectedInput[];
  failures: Array<{
    sourceId: string;
    url: string;
    status: number;
    error?: string;
  }>;
  fixtures?: {
    directory: string;
    stability: 'unstable-debug';
    files: string[];
  };
}

/** Known extraction failure classes and the corrective action inspection recommends for each. */
export const SUGGESTED_ACTIONS: Readonly<Record<string, string>> = {
  NO_ENDPOINT_IDENTITY:
    'Declare endpoint method/path attributes (html.attributes), add an explicit contract file, or configure a URL-targeted manual override.',
  INSUFFICIENT_ENDPOINT_EVIDENCE:
    'Configure heading or table-column aliases so parameters and responses are recognized, or add an explicit contract file.',
  REQUEST_EXAMPLE_UNPARSED:
    'Provide a supported cURL, HTTPie, METHOD URL, or origin-bounded URL example; restrict html.requestExampleSelector; or create an adapter.',
  REQUEST_EXAMPLE_CONDITIONAL:
    'Document a fallback request as its own example if it should be validated on its own.',
  UNSUPPORTED_PARAMETER_TABLE_HEADERS:
    'Configure html.tableColumns aliases for the parameter table headers.',
  UNSUPPORTED_RESPONSE_TABLE_HEADERS:
    'Configure html.responseTableColumns aliases for the response table headers.',
  RESPONSE_HIERARCHY_UNAVAILABLE:
    'Document explicit field paths or nested lists, configure response table aliases, or create an adapter.',
  RESPONSE_SCHEMA_UNAVAILABLE:
    'Configure response field selectors (html.headings.responseSchema or html.responseTableColumns) or create an adapter.',
  MULTIPLE_ENDPOINT_CANDIDATES:
    'Split the page with html.endpointSelector and method/path attributes, or add an explicit contract file.',
  REQUEST_EXAMPLE_OPERATION_MISMATCH:
    'Split the page into explicit endpoint blocks or configure html.endpointSelector so each request example has one operation owner.',
  STATIC_HTML_LIKELY_INCOMPLETE:
    'The page may be rendered client-side; check the static HTML or register another source such as an explicit contract.',
  CONTENT_SELECTOR_NOT_MATCHED:
    'Fix html.contentSelector or choose a different profile.',
  ENDPOINT_SELECTOR_NOT_MATCHED:
    'Fix html.endpointSelector so it matches the endpoint containers.',
  SECTION_SELECTOR_NOT_MATCHED:
    'Fix the html.selectors.sections role selector or remove it to use heading text fallback.',
  TABLE_SELECTOR_NOT_MATCHED:
    'Fix the html.selectors.tables role selector or remove it to use table heuristics.',
  COLUMN_SELECTOR_NOT_MATCHED:
    'Fix the html.selectors.columns role selector or remove it to use header text fallback.',
  HTML_ROLE_SELECTOR_OVERLAP:
    'Make html.selectors role selectors mutually exclusive within each endpoint container.',
  PROFILE_AVAILABLE: 'Set "profile" on this source to the suggested profile.',
};

function status(value: unknown): SectionStatus {
  return value === 'complete' || value === 'partial' ? value : 'unavailable';
}

function section(
  contract: DocumentationContract,
  key: 'parameters' | 'responses',
): SectionStatus {
  const entry = contract.sourceCompleteness?.[key];
  return status(
    entry && typeof entry === 'object' && 'status' in entry
      ? entry.status
      : undefined,
  );
}

function identity(
  contract: DocumentationContract,
): InspectedOperation['endpointIdentity'] {
  const source = String(contract.endpoint?.evidence?.source ?? '');
  if (contract.endpoint?.evidence?.class === 'manual')
    return 'explicit-contract';
  if (contract.endpoint?.evidence?.class === 'openapi') return 'specification';
  return source.startsWith('attribute:') ? 'declared-attribute' : 'detected';
}

function selectedHandler(
  diagnostics: readonly ExtractionDiagnostic[],
  kind: string,
): string | undefined {
  const selection = diagnostics.find(
    (diagnostic) =>
      diagnostic.code === 'HANDLER_SELECTED' &&
      diagnostic.details?.handlerKind === kind,
  );
  return typeof selection?.details?.handler === 'string'
    ? selection.details.handler
    : undefined;
}

function inspectedOperation(
  id: string,
  contract: DocumentationContract,
): InspectedOperation {
  const fields = contract.documentedResponseFields ?? [];
  return {
    operationId: id,
    method: contract.endpoint?.method ?? '?',
    path: contract.endpoint?.path ?? '?',
    endpointIdentity: identity(contract),
    requestExamples:
      contract.source &&
      typeof contract.source === 'object' &&
      'codeBlocks' in contract.source
        ? requestExampleSummary(contract)
        : {
            detected: contract.sampleRequests?.length ?? 0,
            parsed: contract.sampleRequests?.length ?? 0,
          },
    parameters: {
      count: contract.parameters?.length ?? 0,
      status: section(contract, 'parameters'),
    },
    responses: {
      status: section(contract, 'responses'),
      fields: fields.length,
      unresolvedPaths: fields.filter(
        (field) =>
          !field.synthetic &&
          (!field.path || field.pathConfidence === 'unresolved'),
      ).length,
      binary: Boolean(contract.documentedResponse),
    },
  };
}

function suggestions(
  input: Omit<InspectedInput, 'suggestedActions'>,
): SuggestedAction[] {
  const codes = new Set(
    input.diagnostics
      .filter((diagnostic) => diagnostic.severity !== 'info')
      .map((diagnostic) => diagnostic.code),
  );
  if (
    input.operations.some(
      (operation) =>
        operation.responses.status === 'unavailable' &&
        !operation.responses.binary,
    )
  )
    codes.add('RESPONSE_SCHEMA_UNAVAILABLE');
  if (!input.configuredProfiles.length && input.likelyProfiles.length)
    codes.add('PROFILE_AVAILABLE');
  return [...codes].sort().map((code) => {
    const diagnostic = input.diagnostics.find(
      (candidate) => candidate.code === code,
    );
    const action =
      code === 'PROFILE_AVAILABLE'
        ? `Set "profile": "${input.likelyProfiles[0].profile}" on source ${input.sourceId} (${input.likelyProfiles[0].reason}).`
        : (SUGGESTED_ACTIONS[code] ??
          diagnostic?.suggestion ??
          'Review this diagnostic.');
    return { code, action };
  });
}

function inspectedInput(
  sourceId: string,
  kind: string,
  locator: string,
  result: ExtractionResult,
  profiles: { configured?: string[]; likely?: ProfileMatch[] } = {},
): Omit<InspectedInput, 'suggestedActions' | 'fixture'> {
  return {
    sourceId,
    kind,
    locator,
    provider: selectedHandler(result.diagnostics, 'evidence provider'),
    adapter: selectedHandler(result.diagnostics, 'documentation adapter'),
    configuredProfiles: profiles.configured ?? [],
    likelyProfiles: profiles.likely ?? [],
    completeness: result.completeness,
    operations: result.operationCandidates.map((candidate) =>
      inspectedOperation(candidate.id, candidate.contract),
    ),
    diagnostics: result.diagnostics
      .filter((diagnostic) => diagnostic.code !== 'HANDLER_SELECTED')
      .map(({ code, severity, message, suggestion, operationId }) => ({
        code,
        severity,
        message,
        suggestion,
        operationId,
      })),
  };
}

/**
 * Produces a sanitized, self-contained HTML fixture: scripts, embedded frames, forms, and event
 * handlers are removed, and the result passes through the shared redaction boundary on write.
 */
export function sanitizeFixtureHtml(html: string): string {
  const $ = cheerio.load(html);
  $(
    'script, noscript, iframe, object, embed, form, input[type="hidden"], link[rel="preload"], link[rel="prefetch"]',
  ).remove();
  $('*').each((_, element) => {
    for (const attribute of Object.keys(
      (element as { attribs?: Record<string, string> }).attribs ?? {},
    )) {
      if (
        /^on/i.test(attribute) ||
        /^(?:nonce|integrity|data-(?:token|key|secret|session)[\w-]*)$/i.test(
          attribute,
        )
      )
        $(element).removeAttr(attribute);
    }
  });
  return $.html();
}

function fixtureName(url: string): string {
  const parsed = new URL(url);
  // Name by host and path (not port) so fixtures from local test servers stay stable.
  return `${slugify(`${parsed.hostname}${parsed.pathname}`) || 'page'}-${sha256(`${parsed.pathname}${parsed.search}`).slice(0, 8)}.html`;
}

function renderText(report: InspectionReport): string {
  const lines = [
    `Inspection (read-only; ${report.runtimeRequests} runtime API requests)`,
    '',
  ];
  for (const input of report.inputs) {
    lines.push(
      `Source ID: ${input.sourceId}`,
      `Input: ${input.locator}`,
      `Detected kind: ${input.kind}`,
      `Selected provider: ${input.provider ?? 'none'}`,
    );
    if (input.kind === 'documentation/html') {
      lines.push(
        `Selected adapter: builtin/${input.adapter ?? 'none'}`,
        `Configured profile: ${input.configuredProfiles.length ? input.configuredProfiles.join(' > ') : 'none'}`,
        `Likely profile: ${input.likelyProfiles.length ? `${input.likelyProfiles[0].profile} (${input.likelyProfiles[0].reason})` : 'generic'}`,
      );
    }
    lines.push(`Extraction completeness: ${input.completeness}`);
    if (!input.operations.length) lines.push('Endpoint identity: not detected');
    for (const operation of input.operations) {
      lines.push(
        `Operation: ${operation.method} ${operation.path}`,
        `  Endpoint identity: ${operation.endpointIdentity}`,
        `  Request examples: ${operation.requestExamples.detected} detected, ${operation.requestExamples.parsed} parsed`,
        `  Parameters: ${operation.parameters.count} detected (${operation.parameters.status})`,
        `  Response schema: ${operation.responses.binary ? 'binary' : operation.responses.status}${operation.responses.fields ? ` (${operation.responses.fields} fields, ${operation.responses.unresolvedPaths} unresolved paths)` : ''}`,
      );
    }
    const notable = input.diagnostics.filter(
      (diagnostic) => diagnostic.severity !== 'info',
    );
    if (notable.length) {
      lines.push('Diagnostics:');
      for (const diagnostic of notable)
        lines.push(
          `  - [${diagnostic.severity}] ${diagnostic.code}: ${diagnostic.message}`,
        );
    }
    if (input.suggestedActions.length) {
      lines.push('Suggested actions:');
      for (const suggestion of input.suggestedActions)
        lines.push(`  - ${suggestion.code}: ${suggestion.action}`);
    }
    if (input.fixture) lines.push(`Sanitized fixture: ${input.fixture}`);
    lines.push('');
  }
  for (const failure of report.failures)
    lines.push(
      `Fetch failed: ${failure.url} (source ${failure.sourceId}, status ${failure.status}${failure.error ? `, ${failure.error}` : ''})`,
    );
  lines.push(
    `Summary: ${report.summary.operations} operations from ${report.summary.inputsWithOperations} of ${report.summary.inputs} inputs; ${report.summary.failures} fetch failures.`,
  );
  return `${lines.join('\n')}\n`;
}

/**
 * Fetches documentation and explains what extraction recognized. Inspection only reads
 * documentation and local source files; it never sends runtime API requests.
 */
export async function runInspection(
  config: ResolvedValidatorConfig,
  options: InspectionOptions = {},
): Promise<{ report: InspectionReport; text: string }> {
  const runtimeSecrets = new Set(config.runtimeSecrets);
  const pluginDiagnostics = new PluginDiagnostics();
  const registry = createDefaultProviderRegistry(
    config.extensions,
    pluginDiagnostics,
  );
  const profiles = createProfileRegistry(config.profiles).registry;
  const capturedAt = nowIso();
  const acquisitions = await acquireDocumentation(config);
  const fetchText = createTextFetcher({
    timeoutMs: config.request.timeoutMs,
    userAgent: config.request.userAgent,
  });
  const inputs: InspectedInput[] = [];
  const fixtureFiles: string[] = [];
  const fileInputs: InspectedInput[] = [];
  for (const source of config.sources) {
    if (isHtmlSource(source)) continue;
    fileInputs.push(
      await inspectFileSource(
        source,
        registry,
        fetchText,
        capturedAt,
        pluginDiagnostics,
        configuredCredentialLocations(config.auth),
        runtimeSecrets,
      ),
    );
  }
  const secrets = collectRedactionPolicy({ ...config, runtimeSecrets });

  if (options.fixturesDir) await ensureDir(options.fixturesDir);
  for (const { source, crawl } of acquisitions) {
    for (const page of crawl.pages) {
      // Discovery reads the specification a Swagger UI or Redoc page renders; it never calls the API.
      const extraction = await extractDocumentationPage(
        source,
        page,
        documentationSourceInput(source, page, config.apiBaseUrl),
        registry,
        fetchText,
        capturedAt,
      );
      const base = inspectedInput(
        source.id,
        source.kind,
        page.url,
        extraction.page,
        {
          configured: source.profileChain ?? [],
          likely: extraction.specifications.length
            ? []
            : detectProfiles(page.html, profiles).filter(
                (match) => match.profile !== 'generic',
              ),
        },
      );
      let fixture: string | undefined;
      if (options.fixturesDir) {
        fixture = path
          .join(slugify(source.id), fixtureName(page.url))
          .split(path.sep)
          .join('/');
        await ensureDir(path.join(options.fixturesDir, slugify(source.id)));
        await writeText(
          path.join(options.fixturesDir, ...fixture.split('/')),
          sanitizeFixtureHtml(page.html),
          secrets,
        );
        fixtureFiles.push(fixture);
      }
      inputs.push({ ...base, suggestedActions: suggestions(base), fixture });
      for (const specification of extraction.specifications) {
        const discovered = inspectedInput(
          source.id,
          specification.source.kind,
          specification.source.locator,
          specification,
        );
        inputs.push({
          ...discovered,
          suggestedActions: suggestions(discovered),
        });
      }
    }
  }

  inputs.push(...fileInputs);

  const failures = acquisitions.flatMap(({ source, crawl }) =>
    crawl.failures.map((failure) => ({
      sourceId: source.id,
      url: String(failure.url ?? ''),
      status: Number(failure.status ?? 0),
      error: typeof failure.error === 'string' ? failure.error : undefined,
    })),
  );
  const diagnostics: Record<string, number> = {};
  for (const diagnostic of inputs.flatMap((input) => input.diagnostics)) {
    if (diagnostic.severity !== 'info')
      diagnostics[diagnostic.code] = (diagnostics[diagnostic.code] ?? 0) + 1;
  }
  const report: InspectionReport = {
    schemaVersion: INSPECTION_REPORT_SCHEMA_VERSION,
    generatedAt: options.generatedAt ?? capturedAt,
    mode: 'read-only',
    runtimeRequests: 0,
    summary: {
      inputs: inputs.length,
      inputsWithOperations: inputs.filter(
        (input) => input.operations.length > 0,
      ).length,
      operations: inputs.reduce(
        (total, input) => total + input.operations.length,
        0,
      ),
      failures: failures.length,
      diagnostics,
    },
    sources: config.sources.map((source) => ({
      id: source.id,
      kind: source.kind,
      provider: source.provider,
      location: source.configuredLocation,
      profiles: source.profileChain ?? [],
    })),
    inputs,
    failures,
    fixtures: options.fixturesDir
      ? {
          directory: options.fixturesDir,
          stability: 'unstable-debug',
          files: fixtureFiles,
        }
      : undefined,
  };
  assertValidArtifact(
    INSPECTION_REPORT_SCHEMA_PATH,
    report,
    options.reportPath ?? 'inspection report',
  );
  if (options.fixturesDir) {
    await writeJson(
      path.join(options.fixturesDir, 'fixtures.json'),
      {
        stability: 'unstable-debug',
        note: 'Sanitized documentation fixtures written by inspect for issue reports. Not a stable artifact.',
        files: fixtureFiles,
      },
      secrets,
    );
  }
  if (options.reportPath) {
    await ensureDir(path.dirname(path.resolve(options.reportPath)));
    await writeJson(options.reportPath, report, secrets);
  }
  // Printed output leaves the process too, so it passes the same redaction boundary as written files.
  return { report, text: redactString(renderText(report), secrets, 'report') };
}

async function inspectFileSource(
  source: ResolvedSourceConfig,
  registry: ReturnType<typeof createDefaultProviderRegistry>,
  fetchText: TextFetcher,
  capturedAt: string,
  pluginDiagnostics: PluginDiagnostics,
  credentialLocations: CredentialLocations,
  runtimeSecrets: Set<string>,
): Promise<InspectedInput> {
  let result: ExtractionResult;
  if (registry.requiresOperationTargets(source.provider)) {
    ({ result } = await extractConfiguredOperationSource(source, {
      registry,
      fetchText,
      capturedAt,
      pluginDiagnostics,
      credentialLocations,
      operationTargets: [],
      runtimeSecrets,
    }));
  } else if (isPluginSource(source)) {
    result = (
      await extractPluginSource(
        source,
        registry,
        fetchText,
        capturedAt,
        pluginDiagnostics,
      )
    ).result;
  } else if (isOpenApiSource(source)) {
    result = await extractSpecification(
      {
        location: source.location,
        locator: source.configuredLocation,
        settings: source.openapi,
        configuredSource: configuredSourceReference(source),
      },
      registry,
      fetchText,
      capturedAt,
    );
  } else if (source.kind === 'manual/contract') {
    const text = await fs.readFile(source.location, 'utf8');
    result = await registry.extract(
      {
        kind: source.kind,
        manualContract: {
          locator: source.configuredLocation,
          revision: sha256(text),
          document: JSON.parse(text),
        },
        configuredSource: configuredSourceReference(source),
      },
      capturedAt,
    );
  } else
    throw new Error(`No inspection handler for source kind ${source.kind}`);
  const base = inspectedInput(
    source.id,
    source.kind,
    source.configuredLocation,
    result,
  );
  return { ...base, suggestedActions: suggestions(base) };
}
