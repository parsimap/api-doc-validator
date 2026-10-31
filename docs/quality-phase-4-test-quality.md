# Phase 4: Test quality beyond coverage

Part of the [code-quality assessment plan](quality-assessment-plan.md), tracked in #66. Started from the integration branch at `5824d7c`.

## Summary

- **Coverage overstates how well some code is tested.** Mutation testing now covers response evaluation and reconciliation, not just redaction and HTTP. `compare.ts` has 89.8% line coverage but a 36% mutation score: most of its logic runs in tests without its results being checked. Response evaluation scores 41% and reconciliation 74%, against 96% for the redaction and HTTP pilot.
- **The mutation pilot no longer rewrites the working tree, and it now runs one worker per CPU.** It used to mark all 212 tracked TypeScript, JavaScript and HTML files `@ts-nocheck` while it ran. Mutation testing is now a three-scope matrix in CI. Each scope uploads its list of surviving mutants, and its score can't drop below its first measurement.
- **Closing coverage gaps found two defects, both fixed with tests:**
  - The public validators threw a `TypeError` on malformed provider output, so a plugin returning a source without an ID crashed the whole run instead of being recorded and skipped.
  - The documentation crawler followed redirects to any origin, and stored and extracted the target as documentation.
- **The coverage gate rises from 95/80/90 to 97/84/97** (lines, branches, functions). Coverage is now 97.3% lines, 84.8% branches and 97.9% functions.
- **The `.mjs` end-to-end harness stays untyped, but is now linted.** Type-checking it reports 118 errors, almost all from inferring types in plain JavaScript, and annotating it would couple an intentionally independent harness to the code it tests.

## Mutation testing

### What changed

| Problem | Change |
|---|---|
| `disableTypeChecks: true` wrote `// @ts-nocheck` into every tracked TypeScript, JavaScript and HTML file for the length of a run, and an interrupted run left them all modified. The pilot only runs compiled JavaScript under `node --test`, so type checks never run anyway. | `disableTypeChecks: false`. Only `dist/` is touched. |
| `concurrency: 1` ran one mutant at a time. The command runner activates each mutant through an environment variable, so the instrumented files never change between mutants and workers can share them. | Stryker's default, one worker per CPU. |
| Each `node --test` already starts one process per test file, so several Stryker workers oversubscribed the CPUs: a local trial ran 35 Node processes at 100% CPU and was slower than the serial run. | Each worker runs its test files one at a time (`--test-concurrency=1`). |
| The workflow had a 30-minute timeout for an hour-long run (fixed in Phase 3), and only one scope. | A matrix of three scopes in parallel jobs, each uploading its JSON report (`mutation-<scope>` artifact), which lists every surviving mutant. |

### Scores

From the CI run of this branch (`41208614975`, all three jobs in parallel on 2-core runners):

| Scope | Modules | Mutants | Score | Survived | Break threshold | Time |
|---|---|---|---|---|---|---|
| Redaction and redirects | `redact`, `http` | 846 | 96.02% | 29 | 85% (unchanged) | 36 min, down from 56 min serially |
| Reconciliation | `reconciliation/planning`, `resolved`, `configured` | 355 | 74.01% | 85 | 74% (new) | 33 min |
| Evaluation | `compare`, `contract-result` | 1,005 | 41.41% | 539 | 41% (new) | 6 min |

Per module: `compare.js` 36.23%, `contract-result.js` 45.65%, `reconciliation/planning.js` 71.19%, `resolved.js` 75.00%, `configured.js` 75.80%, `redact.js` 94.70%, `http.js` 98.18%.

The new scopes break just under their first score, so a change can only raise it, the same ratchet as the strict-error count. The pilot has two more survivors than in Phase 3 (29 against 27). Both are in redaction code added in Phase 3, such as the regex that takes a plugin credential's token after its scheme. They belong to the survivor review below.

**Recommended next step:** work through the evaluation scope's survivors. The `mutation-evaluation` artifact lists all 539 by line and mutator. Write focused assertions on what `compareEvidence` and `evaluateExecution` return, then raise the break threshold after each batch. The same review should mark the pilot's equivalent mutants, as `docs/mutation-pilot.md` describes.

The two new scopes count only tests that import those modules directly. The CLI end-to-end tests exercise the same code but take seconds per mutant, so the scores are a lower bound on what the full suite would catch. Even so, the gap between coverage and mutation score shows that the unit tests for these modules mostly check that code runs, not what it returns.

## Defects found while closing coverage gaps

| Severity | Commit | Defect |
|---|---|---|
| Medium | `9b5c2f9` | `validateSourceDescriptor`, `validateEvidenceItem` and `validateProviderResult`, all public, called `.trim()` on required fields directly. A missing or non-string field threw a `TypeError`. The plugin guard validates provider output outside its error isolation, so a plugin returning, for example, a source without an ID crashed the run instead of being recorded as `PLUGIN_OUTPUT_INVALID` and skipped. Every required string is now type-checked, and every list is checked to be an array. `evidence/validate.ts` was also the least-covered file in `src` (52.8% branches). |
| Medium | `6aa0d8d` | The documentation crawler used `fetch`'s automatic redirects. A documentation page that redirected anywhere was followed, and the target was stored as a documentation page and extracted. A misconfigured or compromised docs host could make the validator fetch internal addresses and copy the response into the output package. Runtime requests and OpenAPI documents already refused such redirects. Redirects are now followed only within the documentation origin, and a redirect elsewhere is a recorded failure. `crawl.ts` had no tests of its own (62.5% branches). |

## Coverage

| | Lines | Branches | Functions |
|---|---|---|---|
| Phase 0 baseline | 97.24% | 83.97% | 97.48% |
| Now | 97.32% | 84.78% | 97.93% |
| Gate before | 95% | 80% | 90% |
| Gate now | 97% | 84% | 97% |

New tests cover the crawler (same-origin and cross-origin redirects, non-HTML responses, missing pages, unreachable hosts), malformed input to the public validators, malformed plugin output reaching the guard, the contract validator's error paths, and `assertValidArtifact` refusing an artifact that breaks its schema.

Files still below 70% branch coverage, all recorded for the roadmap: `sources/providers/html-documentation.ts` (64.3%), `extension/conformance.ts` (67.7%), `evidence/ledger.ts` (68.4%), `report.ts` (69.0%), `openapi/discovery.ts` (69.0%).

## Golden tests

- **`test/fixtures/phase-1/html-contract-golden.json`** compares a chosen projection of each extracted contract (method, path, parameters, response, fields), not whole objects, so unrelated changes don't break it. None of its cases are skipped.
- **`test/fixtures/inspect/expected-output.txt`** compares the complete printed `inspect` report. Any wording change needs a hand edit, and there's no update script. At 5 KB it's manageable; if it starts changing often, add an update flag to the test rather than loosening the comparison.
- No test in the suite is skipped or marked todo.

## The `.mjs` end-to-end harness

`e2e-independent/` is about 1,160 lines of plain JavaScript. It exercises the built CLI and package as an outside consumer would, without importing the validator's types.

- **Type-checking it** (`checkJs`, non-strict) reports 118 errors. Almost all come from TypeScript inferring object shapes from default parameters and literals, for example "`verify` does not exist" on an options object. None points at a real bug. Making it type-check would mean JSDoc annotations throughout, coupling an intentionally independent harness to the code under test. **Decision: don't type-check it.**
- **Linting it** reports only warnings: 16 unused imports or parameters, 4 complexity warnings, and one intentional comma expression. **Decision: lint it.** `npm run lint` now covers `src`, `test`, `scripts` and `e2e-independent`. Cycles fail the build there too; everything else only warns.
