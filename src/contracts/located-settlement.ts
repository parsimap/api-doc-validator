import type { ClaimGroup } from '../evidence/claim-groups.js';
import type { ReconciliationResolution } from '../reconciliation/planning.js';
import type { ParameterLocation } from './model.js';
import { CONTRACT_LOCATIONS } from './parameter-locations.js';

export const LOCATED_CLAIM_SETTLES_UNKNOWN_LOCATION =
  'core:located-claim-settles-unknown-location';

const STATED_LOCATIONS: ReadonlySet<string> = CONTRACT_LOCATIONS;

/** What other sources say about where a parameter goes whose own location is unknown. */
export type LocationSettlement =
  | {
      kind: 'settled';
      location: ParameterLocation;
      /** Replaces the unknown location's resolution; absent when that location had no claim group. */
      resolution?: ReconciliationResolution;
    }
  | { kind: 'disputed'; reason: string }
  | { kind: 'none' };

/**
 * Settles an unknown parameter location from located claims about the same operation and name.
 * Exactly one stated location, selected by its own claim group, settles it. Located claims that
 * disagree with each other, or a located group that is itself unresolved, settle nothing, so
 * planning keeps withholding the parameter. The source kind of a claim never matters.
 */
export function settleUnknownLocation(
  operation: string,
  name: string,
  groups: ReadonlyMap<string, ClaimGroup>,
  resolutions: readonly ReconciliationResolution[],
  unknown: ReconciliationResolution | undefined,
): LocationSettlement {
  const located = resolutions.filter((resolution) => {
    const subject = groups.get(resolution.claimGroupId)?.subject;
    return (
      subject?.kind === 'operation-parameter' &&
      subject.operationId === operation &&
      subject.property === 'location' &&
      subject.path?.[1] === name &&
      STATED_LOCATIONS.has(String(subject.path?.[0]))
    );
  });
  if (!located.length) return { kind: 'none' };
  const values = [
    ...new Set(
      located.map((resolution) =>
        resolution.status === 'selected'
          ? String(resolution.selectedValue)
          : 'unresolved',
      ),
    ),
  ].sort();
  if (
    values.length !== 1 ||
    !STATED_LOCATIONS.has(values[0]) ||
    located.some((resolution) => resolution.status !== 'selected')
  )
    return {
      kind: 'disputed',
      reason: `Other sources do not agree on where ${name} goes (${values.join(', ')}), so its location stays unresolved.`,
    };
  const location = values[0] as ParameterLocation;
  if (!unknown) return { kind: 'settled', location };
  const groupIds = located.map((resolution) => resolution.claimGroupId).sort();
  return {
    kind: 'settled',
    location,
    resolution: {
      ruleId: LOCATED_CLAIM_SETTLES_UNKNOWN_LOCATION,
      claimGroupId: unknown.claimGroupId,
      status: 'selected',
      selectedValue: location,
      evidenceIds: [
        ...new Set([
          ...unknown.evidenceIds,
          ...located.flatMap((resolution) => resolution.evidenceIds),
        ]),
      ].sort(),
      reason: `This source does not state where ${name} goes; ${groupIds.length === 1 ? 'a located claim' : 'located claims'} from other evidence (${groupIds.join(', ')}) state${groupIds.length === 1 ? 's' : ''} ${location}, and no source states another location.`,
    },
  };
}
