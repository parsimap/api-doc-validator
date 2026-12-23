import type { ResolvedSourceConfig } from '../configuration/model.js';
import type { CredentialLocations } from '../evidence/credentials.js';
import type { ExtractionResult } from '../evidence/model.js';
import type { TextFetcher } from '../openapi/references.js';
import type { PluginDiagnostics } from '../plugins/diagnostics.js';
import { extractPluginSource } from '../plugins/sources.js';
import type { Endpoint, PostmanCollectionEvidence } from '../types.js';
import type { EvidenceProviderRegistry } from '../sources/default-registry.js';

interface OperationSourceContext {
  registry: EvidenceProviderRegistry;
  fetchText: TextFetcher;
  capturedAt: string;
  pluginDiagnostics: PluginDiagnostics;
  credentialLocations: CredentialLocations;
  operationTargets: Endpoint[];
  runtimeSecrets: Set<string>;
}

export async function extractConfiguredOperationSource(
  source: ResolvedSourceConfig,
  context: OperationSourceContext,
): Promise<{
  result: ExtractionResult;
  postmanCollection?: PostmanCollectionEvidence;
}> {
  const { registry, capturedAt, operationTargets } = context;
  const load = registry.operationSourceLoader(source.provider);
  const input = load && (await load(source, context.credentialLocations));
  const extraction = input
    ? await registry.extract({ ...input, operationTargets }, capturedAt)
    : (
        await extractPluginSource(
          source,
          registry,
          context.fetchText,
          capturedAt,
          context.pluginDiagnostics,
          operationTargets,
        )
      ).result;
  const { runtimeSecrets, ...result } = extraction;
  for (const secret of runtimeSecrets ?? []) context.runtimeSecrets.add(secret);
  return { result, postmanCollection: input?.postmanCollection };
}
