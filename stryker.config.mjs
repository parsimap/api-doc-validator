/**
 * Narrow feasibility pilot for node:test through Stryker's command runner. Stryker's current
 * TypeScript config preprocessor calls a compiler API removed in TypeScript 7, so this adapter
 * mutates freshly compiled JavaScript in place. Authored TypeScript remains untouched, and the
 * package script always rebuilds immediately before the pilot.
 *
 * The command runner activates one mutant per test process through an environment variable, so the
 * instrumented files never change between mutants and several workers can share them. Type checks
 * stay enabled: only compiled JavaScript runs, so marking files `@ts-nocheck` would only rewrite the
 * working tree for nothing.
 */
export default {
  mutate: [
    'dist/src/redact.js',
    'dist/src/sensitive-names.js',
    'dist/src/sensitive-literals.js',
    'dist/src/http.js',
  ],
  testRunner: 'command',
  commandRunner: {
    // One test file at a time per worker: Stryker already runs one worker per CPU.
    command:
      'node --test --test-concurrency=1 dist/test/redact.test.js dist/test/sensitive-values.test.js dist/test/redaction-properties.test.js dist/test/runtime-redirects.test.js dist/test/http-retry.test.js dist/test/host-limiter.test.js dist/test/resource-boundaries.test.js dist/test/request-parser.test.js dist/test/request-builders-auth.test.js dist/test/http-boundaries.test.js dist/test/redaction-boundaries.test.js',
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
  timeoutMS: 20_000,
  disableTypeChecks: false,
  reporters: ['clear-text', 'json'],
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  thresholds: { high: 85, low: 60, break: 85 },
  inPlace: true,
};
