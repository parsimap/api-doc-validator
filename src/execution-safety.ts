import { isLikelyWriteMethod } from './util.js';
import type { MaterializedRequest, ValidatorConfig } from './types.js';

export type ExecutionBlockCode = 'dry-run' | 'unresolved-placeholder' | 'write-method-blocked';

export interface ExecutionSafety {
  executable: boolean;
  code?: ExecutionBlockCode;
  reason?: string;
}

export function hasUnresolvedPlaceholder(request: MaterializedRequest): boolean {
  const text = `${request.url}\n${JSON.stringify(request.headers ?? {})}\n${request.body ?? ''}`;
  return /{{[^}]+}}|\$\{[^}]+}|YOUR[_ -]?(?:API|TOKEN|KEY)|<[^>]*(?:token|key|credential)[^>]*>/i.test(text);
}

/**
 * The single safety decision shared by probe planning and execution, so a reviewed plan states
 * exactly which requests the run will send.
 */
export function executionSafety(request: MaterializedRequest, config: Pick<ValidatorConfig, 'dryRun' | 'allowWriteMethods'>): ExecutionSafety {
  if (config.dryRun) return { executable: false, code: 'dry-run', reason: 'dry-run' };
  if (hasUnresolvedPlaceholder(request)) return { executable: false, code: 'unresolved-placeholder', reason: 'unresolved credential or environment placeholder' };
  if (isLikelyWriteMethod(request.method) && !config.allowWriteMethods) {
    return { executable: false, code: 'write-method-blocked', reason: 'write-oriented method blocked by default safety policy' };
  }
  return { executable: true };
}
