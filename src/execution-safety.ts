import { isLikelyWriteMethod } from './util.js';
import type {
  MaterializedRequest,
  ValidatorConfig,
  VerificationCase,
} from './types.js';

export type ExecutionBlockCode =
  | 'dry-run'
  | 'unresolved-placeholder'
  | 'server-origin-mismatch'
  | 'write-method-blocked';

export interface ExecutionSafety {
  executable: boolean;
  code?: ExecutionBlockCode;
  reason?: string;
}

export function hasUnresolvedPlaceholder(
  request: MaterializedRequest,
): boolean {
  // Materialized URLs percent-encode template braces, so check the decoded form as well.
  let decodedUrl = request.url;
  try {
    decodedUrl = decodeURI(request.url);
  } catch {
    /* keep the encoded URL */
  }
  const text = `${request.url}\n${decodedUrl}\n${JSON.stringify(request.headers ?? {})}\n${request.body ?? ''}`;
  const credentialOrEnvironmentPlaceholder =
    /{{[^}]+}}|\$\{[^}]+}|YOUR[_ -]?(?:API|TOKEN|KEY)|<[^>]*(?:token|key|credential)[^>]*>/i;
  // Route/value templates are URL syntax, not arbitrary punctuation in prose or JSON bodies.
  const urlTemplate =
    /(?:^|[/?&=])(?:\{[A-Za-z_][A-Za-z0-9_.-]*\}|<[A-Za-z_][A-Za-z0-9_.-]*>)(?=$|[/&#])|(?:^|\/):[A-Za-z_][A-Za-z0-9_]*(?=$|[/?#])/;
  return (
    credentialOrEnvironmentPlaceholder.test(text) ||
    urlTemplate.test(decodedUrl)
  );
}

/** Absolute documented server origins that fall outside the configured runtime safety boundary. */
export function mismatchedServerOrigins(
  servers: readonly string[] | undefined,
  apiBaseUrl: string | null | undefined,
): string[] {
  if (!apiBaseUrl) return [];
  let admittedOrigin: string;
  try {
    admittedOrigin = new URL(apiBaseUrl).origin;
  } catch {
    return [];
  }
  return [
    ...new Set(
      (servers ?? []).flatMap((server) => {
        try {
          const origin = new URL(server).origin;
          return origin === admittedOrigin ? [] : [origin];
        } catch {
          return [];
        }
      }),
    ),
  ].sort();
}

/**
 * The single safety decision shared by probe planning and execution, so a reviewed plan states
 * exactly which requests the run will send.
 */
export function executionSafety(
  request: MaterializedRequest,
  config: Pick<
    ValidatorConfig,
    'dryRun' | 'allowWriteMethods' | 'unresolvedCredentials'
  >,
): ExecutionSafety {
  if (config.dryRun)
    return { executable: false, code: 'dry-run', reason: 'dry-run' };
  if (config.unresolvedCredentials?.length) {
    return {
      executable: false,
      code: 'unresolved-placeholder',
      reason: `unresolved configured credential: ${config.unresolvedCredentials.join('; ')}`,
    };
  }
  if (hasUnresolvedPlaceholder(request))
    return {
      executable: false,
      code: 'unresolved-placeholder',
      reason: 'unresolved credential or environment placeholder',
    };
  if (isLikelyWriteMethod(request.method) && !config.allowWriteMethods) {
    return {
      executable: false,
      code: 'write-method-blocked',
      reason: 'write-oriented method blocked by default safety policy',
    };
  }
  return { executable: true };
}

/** Applies request-level safety first, then any contract-level refusal recorded during planning. */
export function verificationCaseSafety(
  testCase: VerificationCase,
  config: Pick<
    ValidatorConfig,
    'dryRun' | 'allowWriteMethods' | 'unresolvedCredentials'
  >,
): ExecutionSafety {
  const requestSafety = executionSafety(testCase.request, config);
  if (!requestSafety.executable || !testCase.executionBlock)
    return requestSafety;
  return {
    executable: false,
    code: testCase.executionBlock.code,
    reason: testCase.executionBlock.reason,
  };
}
