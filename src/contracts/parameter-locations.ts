import type { ParameterLocation } from './model.js';

/**
 * One vocabulary for where a parameter goes. Every layer that asks "is this location settled?" or
 * "can a request carry it?" uses these sets, so a value such as `unknown`, or a location only one
 * layer knows, cannot be read as settled by one layer and unplaceable by another.
 */

/** Locations a request built from the contract can carry a parameter in. */
export const REQUEST_LOCATIONS: ReadonlySet<string> = new Set([
  'path',
  'query',
  'header',
  'cookie',
]);

/** Locations inside a request body; Swagger 2.0 sources call form fields `formData`. */
export const BODY_LOCATIONS: ReadonlySet<string> = new Set([
  'body',
  'formData',
]);

/** Locations a contract states: a request location or the body. */
export const CONTRACT_LOCATIONS: ReadonlySet<ParameterLocation> =
  new Set<ParameterLocation>(['path', 'query', 'header', 'cookie', 'body']);

/** Every location a contract row may record, including `unknown` for an unsettled row. */
export const RECORDED_LOCATIONS: ReadonlySet<ParameterLocation> =
  new Set<ParameterLocation>([...CONTRACT_LOCATIONS, 'unknown']);

/** Whether a location is settled: a request can carry it, or it is part of the body. */
export function isSettledLocation(location: unknown): boolean {
  return (
    typeof location === 'string' &&
    (REQUEST_LOCATIONS.has(location) || BODY_LOCATIONS.has(location))
  );
}
