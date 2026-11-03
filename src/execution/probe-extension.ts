import { canonicalJson } from '../evidence/identity.js';
import type { DocumentationContract } from '../contracts/documentation-contract.js';
import type { MaterializedRequest, VerificationCase } from './model.js';

export interface PluginProbes {
  cases: VerificationCase[];
  omitted: Array<{ testCase: VerificationCase; reason: string }>;
}

export type PluginProbeGenerator = (
  contract: DocumentationContract,
  baseline: MaterializedRequest,
) => PluginProbes;

/** Stable request identity used to deduplicate built-in and contributed probes. */
export function requestSignature(request: MaterializedRequest): string {
  const url = new URL(request.url);
  url.searchParams.sort();
  const headers = Object.fromEntries(
    Object.entries(request.headers ?? {}).map(([name, value]) => [
      name.toLowerCase(),
      value,
    ]),
  );
  return canonicalJson({
    method: request.method.toUpperCase(),
    url: url.toString(),
    headers,
    body: request.body ?? null,
  });
}
