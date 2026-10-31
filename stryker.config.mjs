/**
 * Narrow feasibility pilot for node:test through Stryker's command runner. Stryker's current
 * TypeScript config preprocessor calls a compiler API removed in TypeScript 7, so this adapter
 * mutates freshly compiled JavaScript in place. Authored TypeScript remains untouched, and the
 * package script always rebuilds immediately before the pilot.
 */
export default {
  mutate: [
    'dist/src/redact.js',
    'dist/src/http.js',
  ],
  testRunner: 'command',
  commandRunner: {
    command: 'node --test dist/test/redact.test.js dist/test/redaction-properties.test.js dist/test/runtime-redirects.test.js dist/test/http-retry.test.js dist/test/host-limiter.test.js dist/test/resource-boundaries.test.js dist/test/request-parser.test.js dist/test/request-builders-auth.test.js dist/test/http-boundaries.test.js dist/test/redaction-boundaries.test.js',
  },
  coverageAnalysis: 'off',
  mutator: {
    excludedMutations: [
      'ArithmeticOperator',
      'ArrowFunction',
      'AssignmentOperator',
      'OptionalChaining',
      'UpdateOperator',
    ],
  },
  concurrency: 1,
  timeoutMS: 20_000,
  disableTypeChecks: true,
  reporters: ['clear-text', 'json'],
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  thresholds: { high: 85, low: 60, break: 85 },
  inPlace: true,
};
