import { randomUUID } from 'node:crypto';
import { EMPTY_EXTENSION_REGISTRY } from '../plugins/registry.js';
import type { ResolvedValidatorConfig } from '../types.js';
import { ensureDir, nowIso } from '../util.js';
import { collectEvidence } from './collect-evidence.js';
import { executeOperations, type RunLog } from './execute-operations.js';
import { finalizeRun, type RunSummary } from './finalize-run.js';
import { planOperations } from './plan-operations.js';

export interface RunValidationOptions {
  log?: RunLog;
}

/** Runs the validation stages in their required order and returns a compact run summary. */
export async function runValidation(
  config: ResolvedValidatorConfig,
  options: RunValidationOptions = {},
): Promise<RunSummary> {
  const log = options.log ?? (() => {});
  config.runtimeSecrets = new Set(config.runtimeSecrets ?? []);
  const extensions = config.extensions ?? EMPTY_EXTENSION_REGISTRY;
  await ensureDir(config.outputDir);
  const run = { id: randomUUID(), startedAt: nowIso() };
  const collected = await collectEvidence(config, extensions, log);
  const planned = await planOperations(collected, log);
  const executed = await executeOperations({
    config,
    extensions,
    pluginDiagnostics: planned.pluginDiagnostics,
    contracts: planned.contracts,
    planningContracts: planned.planningContracts,
    operationExistencePolicies: planned.operationExistencePolicies,
    ledgerSnapshot: planned.ledgerSnapshot,
    postmanCollections: planned.postmanCollections,
    documentationRootByPage: planned.documentationRootByPage,
    log,
  });
  return finalizeRun(planned, executed, run, log);
}
