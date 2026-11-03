import type { AdapterContext } from '../sources/contracts.js';
import type { DocumentationPage } from '../acquisition/model.js';
import { applyConfiguredSource } from './configured-source.js';
import { sha256, stableId } from './identity.js';
import {
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type SourceDescriptor,
} from './model.js';

/** Snapshot identity of one fetched documentation page. */
export function htmlPageSourceDescriptor(
  input: DocumentationPage,
  context: Pick<AdapterContext, 'capturedAt' | 'provider' | 'configuredSource'>,
): SourceDescriptor {
  const revision = sha256(input.html);
  const configuredSourceId = context.configuredSource?.id;
  return applyConfiguredSource(
    {
      schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
      id: stableId('source', {
        kind: 'documentation/html',
        locator: input.url,
        revision,
        ...(configuredSourceId ? { configuredSourceId } : {}),
      }),
      kind: 'documentation/html',
      locator: input.url,
      revision: { kind: 'sha256', value: revision },
      capturedAt: context.capturedAt,
      provider: context.provider,
    },
    context.configuredSource,
  );
}
