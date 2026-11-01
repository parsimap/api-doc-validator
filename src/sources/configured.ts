import { sha256 } from '../evidence/identity.js';
import {
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type SourceDescriptor,
} from '../evidence/model.js';
import type { ResolvedSourceConfig } from '../configuration/model.js';

/** The configured source a provider snapshot belongs to. */
export interface ConfiguredSourceReference {
  id: string;
  label?: string;
  environment?: string;
}

export const MEMBER_OF_RELATION = 'member-of' as const;

function definedOnly<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as T;
}

export function configuredSourceReference(
  source: ResolvedSourceConfig,
): ConfiguredSourceReference {
  return {
    id: source.id,
    label: source.label,
    environment: source.environment,
  };
}

/** Links a provider-level snapshot (one page, one collection file) to its configured source. */
export function applyConfiguredSource(
  descriptor: SourceDescriptor,
  reference?: ConfiguredSourceReference,
): SourceDescriptor {
  if (!reference) return descriptor;
  return definedOnly({
    ...descriptor,
    label: descriptor.label ?? reference.label,
    scope: reference.environment
      ? { ...(descriptor.scope ?? {}), environment: reference.environment }
      : descriptor.scope,
    lineage: [
      ...(descriptor.lineage ?? []),
      { relation: MEMBER_OF_RELATION, sourceId: reference.id },
    ],
  });
}

/**
 * The stable registry entry for a configured source. Its ID is the configured ID so policies and
 * reviewers can name it; its revision is the configured release label or a hash of its members.
 */
export function configuredSourceDescriptor(
  source: ResolvedSourceConfig,
  provider: { name: string; version: string },
  capturedAt: string,
  memberRevisions: readonly string[],
  plugin?: SourceDescriptor['plugin'],
): SourceDescriptor {
  return definedOnly({
    schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
    id: source.id,
    kind: source.kind,
    locator: source.configuredLocation,
    label: source.label,
    revision: source.revision
      ? { kind: 'label', value: source.revision }
      : source.acquired === false
        ? { kind: 'not-acquired', value: 'excluded-by-source-selection' }
        : {
            kind: 'sha256',
            value: sha256([...memberRevisions].sort().join('\n')),
          },
    capturedAt,
    provider,
    scope: source.environment ? { environment: source.environment } : undefined,
    lineage: source.lineage?.length
      ? source.lineage.map((entry) => ({ ...entry }))
      : undefined,
    plugin: plugin
      ? {
          name: plugin.name,
          version: plugin.version,
          apiVersion: plugin.apiVersion,
        }
      : undefined,
  });
}

/** Resolves the configured source ID of a ledger source, following `member-of` lineage. */
export function configuredSourceIdFor(
  sourceId: string,
  sources: ReadonlyMap<string, SourceDescriptor>,
): string | undefined {
  const descriptor = sources.get(sourceId);
  if (!descriptor) return undefined;
  const member = descriptor.lineage?.find(
    (entry) => entry.relation === MEMBER_OF_RELATION,
  );
  return member ? member.sourceId : descriptor.id;
}
