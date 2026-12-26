import fs from 'node:fs/promises';
import { sha256 } from '../evidence/identity.js';
import type { ExtractionResult } from '../evidence/model.js';
import { createSourceDescriptor } from '../extension/evidence.js';
import type { ResolvedSourceConfig } from '../configuration/model.js';
import type { TextFetcher } from '../openapi/references.js';
import { configuredSourceReference } from '../sources/configured.js';
import type {
  EvidenceProviderResult,
  SourceDocument,
} from '../sources/contracts.js';
import type { Endpoint } from '../types.js';
import {
  ProviderSelectionError,
  type EvidenceProviderRegistry,
} from '../sources/default-registry.js';
import {
  PluginExtensionError,
  type PluginDiagnostic,
  type PluginDiagnostics,
} from './diagnostics.js';

/** Largest document the core reads on behalf of a plugin evidence provider. */
export const PLUGIN_SOURCE_MAX_BYTES = 10_000_000;

const MEDIA_TYPES: Record<string, string> = {
  '.json': 'application/json',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.csv': 'text/csv',
  '.txt': 'text/plain',
};

function mediaType(location: string): string | undefined {
  const match = /\.[A-Za-z0-9]+$/.exec(new URL(location, 'file:///').pathname);
  return match ? MEDIA_TYPES[match[0].toLowerCase()] : undefined;
}

async function readDocument(
  source: ResolvedSourceConfig,
  fetchText: TextFetcher,
): Promise<{ document?: SourceDocument; error?: string }> {
  let text: string;
  if (/^https?:\/\//.test(source.location)) {
    // The core fetches remote plugin sources with GET, a timeout, a size bound, and same-origin redirects.
    const origin = new URL(source.location).origin;
    const fetched = await fetchText(
      source.location,
      PLUGIN_SOURCE_MAX_BYTES,
      (next) =>
        new URL(next).origin === origin ? undefined : 'cross-origin redirect',
    );
    if (!fetched.ok || fetched.text === undefined)
      return { error: fetched.error ?? `HTTP ${fetched.status}` };
    text = fetched.text;
  } else {
    const stat = await fs.stat(source.location);
    if (stat.size > PLUGIN_SOURCE_MAX_BYTES)
      return { error: `document exceeds ${PLUGIN_SOURCE_MAX_BYTES} bytes` };
    text = await fs.readFile(source.location, 'utf8');
  }
  return {
    document: {
      locator: source.configuredLocation,
      revision: sha256(text),
      mediaType: mediaType(source.location),
      text,
    },
  };
}

export interface PluginSourceExtraction {
  result: EvidenceProviderResult;
  /** Set when the provider failed and the source contributed no evidence. */
  failure?: PluginDiagnostic;
}

function unavailable(
  source: ResolvedSourceConfig,
  registry: EvidenceProviderRegistry,
  capturedAt: string,
  code: string,
  message: string,
): ExtractionResult {
  const provider = registry.provider(source.provider) ?? {
    name: source.provider,
    version: '0.0.0',
  };
  const descriptor = createSourceDescriptor({
    kind: source.kind,
    locator: source.configuredLocation,
    revision: {
      kind: 'not-acquired',
      value: code.toLowerCase().replace(/_/g, '-'),
    },
    capturedAt,
    provider,
    configuredSource: configuredSourceReference(source),
  });
  const plugin = registry.providerPlugin(source.provider);
  return {
    source: plugin ? { ...descriptor, plugin } : descriptor,
    operationCandidates: [],
    evidence: [],
    diagnostics: [
      { code, severity: 'warning', message, sourceId: descriptor.id },
    ],
    completeness: 'unavailable',
  };
}

/**
 * Reads a plugin-kind source and runs its provider. A provider failure is isolated: it is recorded,
 * and the source is registered as unavailable so the rest of the run continues.
 */
export async function extractPluginSource(
  source: ResolvedSourceConfig,
  registry: EvidenceProviderRegistry,
  fetchText: TextFetcher,
  capturedAt: string,
  diagnostics?: PluginDiagnostics,
  operationTargets?: Endpoint[],
): Promise<PluginSourceExtraction> {
  const read = await readDocument(source, fetchText);
  if (!read.document)
    return {
      result: unavailable(
        source,
        registry,
        capturedAt,
        'SOURCE_UNAVAILABLE',
        `Source ${source.configuredLocation} could not be read: ${read.error}`,
      ),
    };
  try {
    return {
      result: await registry.extract(
        {
          kind: source.kind,
          document: read.document,
          selectedProvider: source.provider,
          configuredSource: configuredSourceReference(source),
          ...(operationTargets ? { operationTargets } : {}),
        },
        capturedAt,
      ),
    };
  } catch (error) {
    if (error instanceof ProviderSelectionError) {
      return {
        result: unavailable(
          source,
          registry,
          capturedAt,
          'PROVIDER_DECLINED_SOURCE',
          `Provider ${source.provider} did not accept ${source.configuredLocation}: ${error.message}`,
        ),
      };
    }
    if (!(error instanceof PluginExtensionError)) throw error;
    const failure = diagnostics?.record(
      error,
      'The source contributed no evidence; it is registered as unavailable.',
      { configuredSourceId: source.id, locator: source.configuredLocation },
    );
    return {
      result: unavailable(
        source,
        registry,
        capturedAt,
        'PLUGIN_PROVIDER_FAILED',
        error.message,
      ),
      failure,
    };
  }
}
