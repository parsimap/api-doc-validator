import { builtInClassifier } from '../acceptance.js';
import {
  classifyAcceptance,
  type AcceptanceClassifierFn,
} from '../contract-result.js';
import { operationId } from '../evidence/identity.js';
import type {
  AcceptanceClassifierDefinition,
  Classification,
  ClassifierResponse,
} from '../extension/model.js';
import { plainDataIssues } from '../extension/validate.js';
import type {
  AcceptanceResult,
  DocumentationContract,
  ExecutionResponse,
  ValidatorConfig,
} from '../types.js';
import {
  PluginExtensionError,
  invalidOutput,
  invokePlugin,
  type PluginDiagnostics,
} from './diagnostics.js';
import type { ExtensionRegistry, Registered } from './registry.js';

/** Response text passed to a classifier is cut to this many characters. */
export const CLASSIFIER_BODY_LIMIT = 65_536;
/** Classification evidence must serialize to at most this many bytes. */
export const CLASSIFICATION_EVIDENCE_LIMIT = 2_048;

const OUTCOMES = new Set(['accepted', 'rejected', 'unknown']);
const CLASSIFICATION = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Checks a classification against the canonical vocabulary and the compact-evidence limit. */
export function classificationIssues(value: Classification): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return ['classify must return a classification object'];
  const plain = plainDataIssues(value);
  if (plain.length)
    return plain.map((issue) => `${issue.path || '/'}: ${issue.message}`);
  const issues: string[] = [];
  if (!OUTCOMES.has(value.result))
    issues.push(
      `result must be accepted, rejected, or unknown, received ${JSON.stringify(value.result)}`,
    );
  if (
    typeof value.classification !== 'string' ||
    !CLASSIFICATION.test(value.classification)
  )
    issues.push(
      'classification must be a short kebab-case label such as "known-success"',
    );
  if (typeof value.reason !== 'string' || !value.reason.trim())
    issues.push('reason is required');
  if (
    !value.evidence ||
    typeof value.evidence !== 'object' ||
    Array.isArray(value.evidence) ||
    !Object.keys(value.evidence).length
  ) {
    issues.push(
      'evidence must be a non-empty object of the response facts the classification relied on',
    );
  } else if (
    Buffer.byteLength(JSON.stringify(value.evidence)) >
    CLASSIFICATION_EVIDENCE_LIMIT
  ) {
    issues.push(
      `evidence must be compact (at most ${CLASSIFICATION_EVIDENCE_LIMIT} bytes)`,
    );
  }
  const unknown = Object.keys(value).filter(
    (key) => !['result', 'classification', 'reason', 'evidence'].includes(key),
  );
  if (unknown.length)
    issues.push(`unknown classification fields: ${unknown.join(', ')}`);
  return issues;
}

function classifierResponse(response: ExecutionResponse): ClassifierResponse {
  const text =
    typeof response.bodyText === 'string' ? response.bodyText : undefined;
  const headers = (response.responseHeaders ??
    response.headers ??
    {}) as Record<string, string>;
  return {
    status: Number(response.status ?? 0),
    contentType: response.contentType,
    headers: { ...headers },
    json: response.json,
    bodyText: text?.slice(0, CLASSIFIER_BODY_LIMIT),
    bodyTruncated:
      Boolean(response.bodyTruncated) ||
      (text?.length ?? 0) > CLASSIFIER_BODY_LIMIT,
  };
}

function frozen<T>(value: T): T {
  const copy = structuredClone(value);
  const freeze = (entry: unknown): void => {
    if (entry && typeof entry === 'object') {
      for (const child of Object.values(entry)) freeze(child);
      Object.freeze(entry);
    }
  };
  freeze(copy);
  return copy;
}

/**
 * Wraps a plugin classifier. Its input is a read-only, bounded view of the response; its output is
 * checked against the canonical vocabulary; a failure yields \`unknown\` for that response only.
 */
export function guardedClassifier(
  entry: Registered<AcceptanceClassifierDefinition>,
  diagnostics?: PluginDiagnostics,
): AcceptanceClassifierFn {
  const { definition, plugin } = entry;
  const extension = {
    kind: 'acceptance-classifier' as const,
    name: definition.name,
  };
  const identity = { name: definition.name, plugin: plugin.name };
  const reported = new Set<string>();
  return (
    contract: DocumentationContract,
    response: ExecutionResponse,
  ): AcceptanceResult => {
    const endpoint = contract.endpoint;
    const operation = endpoint
      ? operationId(endpoint.method, endpoint.path)
      : '';
    try {
      const classification = invokePlugin(plugin, extension, 'classify', () =>
        definition.classify(
          frozen({
            operation: {
              id: operation,
              method: endpoint?.method ?? '',
              path: endpoint?.path ?? '',
            },
            contract,
            response: classifierResponse(response),
          }),
        ),
      );
      const issues = classificationIssues(classification);
      if (issues.length)
        throw invalidOutput(plugin, extension, 'classify', issues.join('; '));
      return { ...structuredClone(classification), classifier: identity };
    } catch (error) {
      if (!(error instanceof PluginExtensionError)) throw error;
      // One diagnostic per operation keeps a systematically failing classifier readable.
      if (!reported.has(operation)) {
        reported.add(operation);
        diagnostics?.record(
          error,
          'Affected responses were classified as unknown.',
          { operationId: operation || undefined },
        );
      }
      return {
        result: 'unknown',
        classification: 'classifier-error',
        reason: `Acceptance classifier ${definition.name} failed: ${error.diagnostic.message}`,
        evidence: {
          classifier: definition.name,
          plugin: plugin.name,
          code: error.diagnostic.code,
        },
        classifier: identity,
      };
    }
  };
}

/** The run's acceptance classifier: the configured built-in, or the configured plugin classifier. */
export function createAcceptanceClassifier(
  acceptance: ValidatorConfig['acceptance'],
  extensions: Pick<ExtensionRegistry, 'acceptanceClassifiers'>,
  diagnostics?: PluginDiagnostics,
): AcceptanceClassifierFn {
  const builtIn = builtInClassifier(acceptance);
  if (builtIn) return builtIn;
  const entry = extensions.acceptanceClassifiers.find(
    ({ definition }) => definition.name === acceptance?.classifier,
  );
  return entry ? guardedClassifier(entry, diagnostics) : classifyAcceptance;
}
