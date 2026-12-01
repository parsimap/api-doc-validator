import type { RedactionPolicy } from '../redact.js';
import path from 'node:path';
import {
  verificationCaseSafety,
  type ExecutionBlockCode,
} from '../execution-safety.js';
import { collectRedactionPolicy, redactUrl } from '../redact.js';
import type {
  JsonValue,
  MaterializedRequest,
  ProbePlan,
  ResolvedValidatorConfig,
  VerificationCase,
} from '../types.js';
import { writeJson } from './write.js';
import {
  PROBE_PLAN_SCHEMA_PATH,
  PROBE_PLAN_SCHEMA_VERSION,
} from './artifact-schemas.js';
import { assertValidArtifact } from '../core/artifact-validation.js';

export { PROBE_PLAN_SCHEMA_VERSION } from './artifact-schemas.js';

export const PROBE_FAMILY_SETTINGS = {
  'optional-omission': 'testOptionalOmission',
  'required-omission': 'testRequiredOmission',
  'boolean-toggle': 'testBooleans',
  'documented-enum': 'testEnums',
  'invalid-enum': 'testInvalidEnums',
  'documented-boundary': 'testDocumentedBounds',
} as const;

interface PlannedRequest {
  method: string;
  url: string;
  headerNames: string[];
  hasBody: boolean;
}

interface PlannedCase {
  id: string;
  rule: string;
  expectedAcceptance: string;
  description?: string;
  change?: {
    action: 'set' | 'omit';
    parameter: string;
    location?: string;
    value?: JsonValue;
  };
  evidence?: string;
  request: PlannedRequest;
  safety: {
    classification: 'executable' | 'blocked';
    code?: ExecutionBlockCode;
    reason?: string;
  };
  /** Present for plugin probes: who generated the probe, why it is safe to send, and its documented basis. */
  origin?: {
    plugin: string;
    pluginVersion: string;
    provider: string;
    probeId: string;
    safety: string;
    basis: { parameters: string[]; examples: number[] };
  };
}

export interface ProbePlanArtifact {
  schemaVersion: typeof PROBE_PLAN_SCHEMA_VERSION;
  operationId: string;
  mode: 'dry-run' | 'live';
  baseline: PlannedRequest | null;
  blockedReason: string | null;
  notRun: { reason: 'security-unsatisfied'; schemes: string[] } | null;
  security: {
    status: 'not-required' | 'satisfied' | 'unsatisfied' | 'negative-probe';
    schemes: string[];
    mappings: Array<{
      scheme: string;
      source: 'explicit' | 'inferred';
      credentialSource: string;
    }>;
  };
  selection: {
    documented: number;
    generatedTotal: number;
    generatedSelected: number;
    omitted: number;
    maxGeneratedPerEndpoint: number;
    disabledFamilies: string[];
  };
  counts: { planned: number; executable: number; blocked: number };
  cases: PlannedCase[];
  omitted: Array<{
    id: string;
    rule: string;
    parameter?: string;
    reason: string;
  }>;
}

function plannedRequest(
  request: MaterializedRequest,
  secrets: RedactionPolicy,
): PlannedRequest {
  return {
    method: request.method,
    url: redactUrl(request.url, secrets),
    headerNames: Object.keys(request.headers ?? {}).sort(),
    hasBody: request.body !== undefined && request.body !== null,
  };
}

function plannedCase(
  testCase: VerificationCase,
  config: ResolvedValidatorConfig,
  secrets: RedactionPolicy,
): PlannedCase {
  const safety = verificationCaseSafety(testCase, config);
  const parameter =
    typeof testCase.probe?.parameter === 'string'
      ? testCase.probe.parameter
      : testCase.parameter;
  const omission = /omission$/.test(testCase.rule);
  const plugin =
    typeof testCase.probe?.plugin === 'string'
      ? (testCase.probe as unknown as NonNullable<PlannedCase['origin']>)
      : undefined;
  return {
    id: testCase.id,
    rule: testCase.rule,
    expectedAcceptance: testCase.expectedAcceptance,
    description:
      typeof testCase.expectation?.description === 'string'
        ? testCase.expectation.description
        : undefined,
    change:
      parameter && !plugin
        ? {
            action: omission ? 'omit' : 'set',
            parameter,
            location:
              typeof testCase.probe?.location === 'string'
                ? testCase.probe.location
                : undefined,
            value: omission
              ? undefined
              : (testCase.probe?.value as JsonValue | undefined),
          }
        : undefined,
    evidence:
      typeof testCase.source?.source === 'string'
        ? testCase.source.source
        : undefined,
    request: plannedRequest(testCase.request, secrets),
    safety: safety.executable
      ? { classification: 'executable' }
      : { classification: 'blocked', code: safety.code, reason: safety.reason },
    origin: plugin
      ? {
          plugin: plugin.plugin,
          pluginVersion: plugin.pluginVersion,
          provider: plugin.provider,
          probeId: plugin.probeId,
          safety: plugin.safety,
          basis: {
            parameters: [...plugin.basis.parameters],
            examples: [...plugin.basis.examples],
          },
        }
      : undefined,
  };
}

/** Projects the pre-execution plan so proposed network activity is reviewable before it happens. */
export function buildProbePlanArtifact(
  operationId: string,
  plan: ProbePlan,
  config: ResolvedValidatorConfig,
): ProbePlanArtifact {
  const secrets = collectRedactionPolicy(config);
  const cases = plan.cases.map((testCase) =>
    plannedCase(testCase, config, secrets),
  );
  const omitted = (plan.omitted ?? []).map((testCase) => ({
    id: testCase.id,
    rule: testCase.rule,
    parameter: testCase.parameter,
    reason:
      plan.omissionReasons?.[testCase.id] ??
      `Not selected: the per-endpoint limit of ${config.probe.maxGeneratedPerEndpoint} generated probes was reached after fair distribution across probe families.`,
  }));
  const executable = cases.filter(
    (testCase) => testCase.safety.classification === 'executable',
  ).length;
  return {
    schemaVersion: PROBE_PLAN_SCHEMA_VERSION,
    operationId,
    mode: config.dryRun ? 'dry-run' : 'live',
    baseline: plan.baseline ? plannedRequest(plan.baseline, secrets) : null,
    blockedReason: plan.blockedReason ?? null,
    notRun: plan.notRun
      ? { reason: plan.notRun.reason, schemes: [...plan.notRun.schemes] }
      : null,
    security: plan.security
      ? {
          status: plan.security.status,
          schemes: [...plan.security.schemes],
          mappings: plan.security.mappings.map((mapping) => ({ ...mapping })),
        }
      : { status: 'not-required', schemes: [], mappings: [] },
    selection: {
      documented: plan.cases.filter(
        (testCase) => testCase.rule === 'documented-example',
      ).length,
      generatedTotal: plan.generatedTotal ?? 0,
      generatedSelected: plan.generatedSelected ?? 0,
      omitted: omitted.length,
      maxGeneratedPerEndpoint: config.probe.maxGeneratedPerEndpoint,
      disabledFamilies: Object.entries(PROBE_FAMILY_SETTINGS)
        .filter(([, setting]) => config.probe[setting] === false)
        .map(([family]) => family),
    },
    counts: {
      planned: cases.length,
      executable,
      blocked: cases.length - executable,
    },
    cases,
    omitted,
  };
}

export async function writeProbePlan(
  config: ResolvedValidatorConfig,
  slug: string,
  artifact: ProbePlanArtifact,
): Promise<string> {
  const reference = `endpoints/${slug}/probe-plan.json`;
  assertValidArtifact(PROBE_PLAN_SCHEMA_PATH, artifact, reference);
  await writeJson(
    path.join(config.outputDir, ...reference.split('/')),
    artifact,
    collectRedactionPolicy(config),
  );
  return reference;
}
