import pilot from './stryker.config.mjs';

/**
 * Mutation scope for response evaluation: comparison and contract results. It shares the pilot's
 * command-runner setup and runs only the tests that exercise these modules directly.
 */
export default {
  ...pilot,
  mutate: [
    'dist/src/compare.js',
    'dist/src/contract-result.js',
  ],
  commandRunner: {
    command: 'node --test --test-concurrency=1 dist/test/compare.test.js dist/test/contract-result.test.js dist/test/acceptance-classifiers.test.js',
  },
  jsonReporter: { fileName: 'reports/mutation/evaluation.json' },
  // Break at the first CI score (41.41%, 1005 mutants), so the score can only rise.
  thresholds: { high: 85, low: 60, break: 41 },
};
