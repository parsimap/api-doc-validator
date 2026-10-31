import pilot from './stryker.config.mjs';

/**
 * Mutation scope for reconciliation: planning, resolved, and configured policies. It shares the
 * pilot's command-runner setup and runs only the tests that exercise these modules directly.
 */
export default {
  ...pilot,
  mutate: [
    'dist/src/reconciliation/planning.js',
    'dist/src/reconciliation/resolved.js',
    'dist/src/reconciliation/configured.js',
  ],
  commandRunner: {
    command: [
      'node --test --test-concurrency=1',
      'dist/test/reconciliation.test.js',
      'dist/test/reconciliation-policies.test.js',
      'dist/test/contract-projection.test.js',
      'dist/test/core-artifacts.test.js',
      'dist/test/cross-adapter-parity.test.js',
      'dist/test/manual-overrides.test.js',
      'dist/test/run-artifacts.test.js',
      'dist/test/source-map-integrity.test.js',
      'dist/test/collection-provider.test.js',
      'dist/test/openapi-candidate.test.js',
      'dist/test/phase-3-limitation-guards.test.js',
      'dist/test/release-readiness.test.js',
      'dist/test/run-evidence.test.js',
    ].join(' '),
  },
  jsonReporter: { fileName: 'reports/mutation/reconciliation.json' },
  // Break at the first CI score (74.01%, 355 mutants), so the score can only rise.
  thresholds: { high: 85, low: 60, break: 74 },
};
