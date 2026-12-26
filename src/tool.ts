import { createRequire } from 'node:module';

// Resolve our own package metadata in both the checkout and an installed tarball.
const { name, version } = createRequire(import.meta.url)(
  '@parsi_map/api-doc-validator/package.json',
) as { name: string; version: string };

export const TOOL_NAME = name;
export const TOOL_VERSION = version;
