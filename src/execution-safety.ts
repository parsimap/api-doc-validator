import { isLikelyWriteMethod } from './util.js';
import type {
  MaterializedRequest,
  ValidatorConfig,
  VerificationCase,
} from './types.js';

export type ExecutionBlockCode =
  | 'dry-run'
  | 'unresolved-placeholder'
  | 'request-origin-outside-api-base'
  | 'server-origin-mismatch'
  | 'write-method-blocked';

export interface ExecutionSafety {
  executable: boolean;
  code?: ExecutionBlockCode;
  reason?: string;
}

export interface ServerOriginMismatch {
  code: 'server-origin-mismatch';
  reason: string;
  documentedOrigins: string[];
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
    /(?:^|[/?&=])(?:\{[A-Za-z_][A-Za-z0-9_.-]*\}|<[A-Za-z_][A-Za-z0-9_.-]*>)(?=$|[/?&#.])|(?:^|\/):[A-Za-z_][A-Za-z0-9_]*(?=$|[/?#])/;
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
  const documentedOrigins = [
    ...new Set(
      (servers ?? []).flatMap((server) => {
        try {
          return [new URL(server).origin];
        } catch {
          return [];
        }
      }),
    ),
  ].sort();
  return documentedOrigins.includes(admittedOrigin) ? [] : documentedOrigins;
}

/** One shared contract-level refusal for both diagnostics and probe planning. */
export function serverOriginMismatch(
  servers: readonly string[] | undefined,
  apiBaseUrl: string | null | undefined,
): ServerOriginMismatch | undefined {
  const documentedOrigins = mismatchedServerOrigins(servers, apiBaseUrl);
  if (!documentedOrigins.length) return undefined;
  return {
    code: 'server-origin-mismatch',
    reason: `documented server origin ${documentedOrigins.join(', ')} differs from the configured apiBaseUrl origin; use a separate source or run with that apiBaseUrl`,
    documentedOrigins,
  };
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
  > &
    Partial<Pick<ValidatorConfig, 'apiBaseUrl'>>,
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
  if (config.apiBaseUrl) {
    let admittedOrigin: string;
    let requestOrigin: string;
    try {
      admittedOrigin = new URL(config.apiBaseUrl).origin;
      requestOrigin = new URL(request.url).origin;
    } catch {
      return {
        executable: false,
        code: 'request-origin-outside-api-base',
        reason:
          'request URL could not be verified against the configured API origin',
      };
    }
    if (requestOrigin !== admittedOrigin) {
      return {
        executable: false,
        code: 'request-origin-outside-api-base',
        reason: `request origin ${requestOrigin} differs from the configured API origin ${admittedOrigin}`,
      };
    }
  }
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
    'dryRun' | 'allowWriteMethods' | 'unresolvedCredentials' | 'apiBaseUrl'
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
