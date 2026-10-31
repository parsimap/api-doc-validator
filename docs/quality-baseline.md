# Quality baseline

Measured on 2026-10-31 at `master` commit `be964be`, on Windows with Node 24. This is the starting point for the [code-quality assessment plan](quality-assessment-plan.md). The ratchets below keep these numbers from getting worse; they do not require them to improve.

## Enforced in CI

The `quality ratchets` job in [pull-request-quality.yml](../.github/workflows/pull-request-quality.yml) runs both checks, and the aggregate `tests` check requires it.

| Check | Command | Baseline | Fails when |
|---|---|---|---|
| `tsc --strict` errors | `npm run quality:strict` | 456 | any directory's count rises above [strict-errors.baseline.json](../quality/strict-errors.baseline.json) |
| Runtime import cycles | `npm run lint` | 0 | any cycle appears (type-only cycles are ignored) |

After lowering a directory's strict-error count, run `npm run quality:strict -- --update` to lock it in. `--update` only ever lowers counts.

## Type safety

The project compiles with `strict: false` and `noImplicitAny: true`. Under `--strict`:

| Directory | Errors |
|---|---|
| `test` | 234 |
| `src` (root modules) | 153 |
| `src/output` | 27 |
| `src/plugins` | 22 |
| `src/openapi` | 6 |
| `src/reconciliation` | 5 |
| `src/configuration` | 4 |
| `src/extension` | 2 |
| `src/sources/documentation-adapters` | 2 |
| `src/contracts` | 1 |
| **Total** | **456** |

About 80% are possibly-`undefined` errors (TS18048: 250, TS2532: 50), so `strictNullChecks` is the bulk of the work. The rest are mostly argument and assignment mismatches (TS2345: 89, TS2322: 43).

Recorded but not enforced: 42 bare `catch {}` blocks in `src` (most in `extract.ts`, `redact.ts`, `openapi/references.ts`) and 6 `as unknown as` casts.

## Coverage

`npm run test:coverage` passes its gate (95% lines, 80% branches, 90% functions):

| Lines | Branches | Functions |
|---|---|---|
| 97.24% | 83.97% | 97.48% |

Files below 90% lines, 75% branches, or 85% functions:

| File | Lines | Branches | Functions |
|---|---|---|---|
| `src/evidence/validate.ts` | 97.6 | 52.8 | 100.0 |
| `src/output/artifact-validation.ts` | 88.9 | 61.5 | 75.0 |
| `src/crawl.ts` | 95.8 | 62.5 | 70.0 |
| `src/sources/providers/html-documentation.ts` | 100.0 | 64.3 | 100.0 |
| `src/extension/conformance.ts` | 96.6 | 67.7 | 100.0 |
| `src/evidence/ledger.ts` | 96.7 | 68.4 | 100.0 |
| `src/report.ts` | 100.0 | 69.0 | 100.0 |
| `src/contracts/validate.ts` | 100.0 | 69.0 | 100.0 |
| `src/openapi/discovery.ts` | 85.9 | 69.0 | 100.0 |
| `src/extension/evidence.ts` | 98.6 | 70.0 | 83.3 |
| `src/plugins/sources.ts` | 100.0 | 70.8 | 100.0 |
| `src/postman.ts` | 99.1 | 72.1 | 100.0 |
| `src/plugins/classifiers.ts` | 100.0 | 72.5 | 100.0 |
| `src/sources/documentation-adapters/semantic-html.ts` | 96.8 | 73.0 | 100.0 |
| `src/evidence/run-evidence.ts` | 100.0 | 73.5 | 100.0 |
| `src/plugins/probes.ts` | 98.0 | 73.8 | 100.0 |
| `src/sources/providers/postman-collection.ts` | 95.7 | 73.8 | 100.0 |
| `src/output/package-integrity.ts` | 97.6 | 74.3 | 100.0 |
| `src/openapi/schema.ts` | 89.7 | 74.6 | 100.0 |
| `src/contract-result.ts` | 86.4 | 81.4 | 77.8 |
| `src/util.ts` | 82.9 | 85.7 | 84.6 |
| `src/sources/default-registry.ts` | 100.0 | 93.8 | 83.3 |
| `src/reconciliation/resolved.ts` | 89.2 | 94.1 | 100.0 |
| `src/compare.ts` | 89.8 | 91.2 | 100.0 |

## Mutation score

`npm run test:mutation` covers only the pilot scope, compiled `redact` and `http`. It passes its 85% gate:

| File | Score | Killed | Timeout | Survived |
|---|---|---|---|---|
| `http.js` | 98.18% | 263 | 7 | 5 |
| `redact.js` | 95.27% | 402 | 1 | 20 |
| **All** | **96.42%** | 665 | 8 | 25 |

The rest of `src` has no mutation coverage. Extending it is Phase 4.

## Size and complexity (report only)

`npm run lint` warns on functions over 80 lines, files over 500 lines, and cyclomatic complexity over 20 (blank lines and comments not counted; tests exempt). Today: 19 long functions, 3 long files, 45 functions over the complexity limit.

Longest functions:

| Function | Lines | Complexity |
|---|---|---|
| `main` (`src/cli.ts`) | 321 | 36 |
| `mapOpenApiDocument` (`src/openapi/map.ts`) | 256 | 84 |
| `validateOutputPackageReferences` (`src/output/package-integrity.ts`) | 194 | 141 |
| `buildOpenApiCandidate` (`src/output/openapi-candidate.ts`) | 187 | 86 |
| `projectEndpointContract` (`src/contracts/project.ts`) | 180 | 41 |
| `reviewMarkdown` (`src/report.ts`) | 156 | 79 |
| `resolveSources` (`src/configuration/sources.ts`) | 156 | 79 |
| `compareEvidence` (`src/compare.ts`) | 156 | 61 |
| `planVerificationCases` (`src/probes.ts`) | 144 | 34 |

Other high-complexity functions: `validateProviderResult` (`src/extension/validate.ts`, 61), `checkEvidenceProviderConformance` (`src/extension/conformance.ts`, 50), `probeDefinitionIssues` (`src/plugins/probes.ts`, 46), `extractPreparedDocumentationPage` (`src/extract.ts`, 40).

Long files: `src/output/artifact-schemas.ts` (1,361 lines), `src/extract.ts` (646), `src/output-model.ts` (549).

oxlint's correctness rules also report 42 warnings, all recorded for review rather than fixed here: unnecessary fallbacks in spreads (14), useless regex escapes (9), unused variables (9), `startsWith`/`endsWith` candidates (3), useless spreads (3), objects with a `then` property in `artifact-schemas.ts` (2, the JSON Schema `if`/`then` keyword, so expected), `new Array` (1), and one unsafe optional chain in `test/openapi-provider.test.ts`.

## Churn hotspots

Commits touching each file since 2026-09-01: `src/cli.ts` 35, `src/output/run-artifacts.ts` 23, `src/output/artifact-schemas.ts` 21, `src/types.ts` 19, `src/config.ts` 14, `src/output/core-artifacts.ts` 13, `src/redact.ts` 11.

## Findings from setting up the baseline

- **TypeScript 7 has no JavaScript compiler API.** typescript-eslint, Stryker's TypeScript preprocessing, and TS-aware dependency analyzers cannot run here. oxlint (its own parser) was chosen for the lint and cycle checks for that reason.
- **The mutation pilot rewrites the whole working tree.** With `inPlace: true` and `disableTypeChecks: true`, `npm run test:mutation` adds `// @ts-nocheck` to every tracked TypeScript, JavaScript, and HTML file in the repository (212 files), not just the two mutated files, and restores them at the end. While it runs, `tsc --strict` reports zero errors; if a run is interrupted, the tree is left modified. Locally, do not run other checks or edit files during a mutation run. Phase 4 should scope `disableTypeChecks` to the mutated `dist` files.
- **The scheduled mutation gate has never run in CI.** `gh run list --workflow mutation.yml` returns no runs, so the 85% gate in [mutation.yml](../.github/workflows/mutation.yml) has not been exercised there. Locally the pilot took 78 minutes for 811 mutants on the Windows machine used here, against the workflow's 30-minute timeout. Phase 4 should trigger it once with `workflow_dispatch` and check its run time.
- `@types/node` is `^20` and listed under `dependencies`, while the package requires Node `>=22`.
