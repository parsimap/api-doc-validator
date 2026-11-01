import { isLikelyWriteMethod } from './util.js';
import type { MaterializedRequest, ValidatorConfig } from './types.js';

export type ExecutionBlockCode =
  'dry-run' | 'unresolved-placeholder' | 'write-method-blocked';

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
  return /{{[^}]+}}|\$\{[^}]+}|YOUR[_ -]?(?:API|TOKEN|KEY)|<[^>]*(?:token|key|credential)[^>]*>/i.test(
    text,
  );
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
