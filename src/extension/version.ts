/**
 * The public extension API version. It follows semantic versioning: a major change breaks plugins,
 * a minor change adds optional capabilities, and a patch change never changes the plugin contract.
 */
export const EXTENSION_API_VERSION = '1.0.0' as const;

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const API_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$/;

export function isSemanticVersion(value: unknown): value is string {
  return typeof value === 'string' && SEMVER.test(value);
}

export type ApiCompatibility =
  | { compatible: true }
  | { compatible: false; reason: string; suggestion: string };

/**
 * A plugin names the API version it was built against (`1.0` or `1.0.0`). It is compatible when
 * the major versions match and the plugin does not require a newer minor version than this
 * validator provides.
 */
export function checkApiCompatibility(
  declared: unknown,
  provided: string = EXTENSION_API_VERSION,
): ApiCompatibility {
  const match =
    typeof declared === 'string' ? API_VERSION.exec(declared) : null;
  if (!match) {
    return {
      compatible: false,
      reason: `apiVersion must be a version such as "1.0", received ${JSON.stringify(declared)}`,
      suggestion: `Declare the extension API version the plugin was built against; this validator provides ${provided}`,
    };
  }
  const [providedMajor, providedMinor] = provided.split('.').map(Number);
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major !== providedMajor) {
    return {
      compatible: false,
      reason: `requires extension API ${declared}, but this validator provides ${provided}`,
      suggestion:
        major > providedMajor
          ? 'Upgrade the validator'
          : 'Use a plugin release built for extension API ' +
            `${providedMajor}.x`,
    };
  }
  if (minor > providedMinor) {
    return {
      compatible: false,
      reason: `requires extension API ${declared}, which is newer than ${provided}`,
      suggestion: 'Upgrade the validator',
    };
  }
  return { compatible: true };
}
