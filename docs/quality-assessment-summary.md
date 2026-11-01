# Code-quality assessment: summary, findings register, and roadmap

The outcome of the [code-quality assessment plan](quality-assessment-plan.md) for the first prototype iteration, tracked in #66. Each phase has its own report:

| Phase | Report | PR |
|---|---|---|
| 0. Baseline and ratchets | [quality-baseline.md](quality-baseline.md) | #67 |
| 1. Architecture, boundaries, build-vs-buy | [quality-phase-1-architecture.md](quality-phase-1-architecture.md) | #68 |
| 2. Type safety and error handling | [quality-phase-2-type-safety.md](quality-phase-2-type-safety.md) | #69 |
| 3. Safety-critical code review | [quality-phase-3-safety-review.md](quality-phase-3-safety-review.md) | #75 |
| 4. Test quality beyond coverage | [quality-phase-4-test-quality.md](quality-phase-4-test-quality.md) | #95 |
| 5. Maintainability conventions | [quality-phase-5-maintainability.md](quality-phase-5-maintainability.md) | #96 |
| 6. Dependencies and packaging | [quality-phase-6-dependencies.md](quality-phase-6-dependencies.md) | #97 |

## Overall assessment

The prototype is well tested at the surface, careful about safety by design, and structurally tangled underneath.

- **Strengths:** high line coverage, deliberate safety policies (dry-run, write blocking, redirect boundaries, redaction at two layers), thorough configuration validation, and a well-documented plugin trust model.
- **Weak spots:**
  - The folders don't form layers: 21 of 35 folder groups sit in one dependency cycle.
  - The whole pipeline lives in one 321-line function that can only be tested by spawning the CLI.
  - Coverage overstates test strength in response evaluation, which has 89.8% line coverage but a 36–46% mutation score.
  - Defects concentrated at boundaries: redaction, plugin output, redirects, and malformed input files.

This assessment fixed 13 defects. Five of them let a credential, an unintended request, or an off-site fetch through. It also added CI gates so the measured quality can't slide back while the structural work happens.

## Quality gates now in place

| Gate | Where | Baseline | Fails when |
|---|---|---|---|
| Strict-mode errors per directory | `npm run quality:strict` | 400 (was 456) | any directory rises |
| Lint warnings per rule | `npm run quality:lint` | 124 (was 133) | any rule rises |
| Runtime import cycles | `npm run lint` | 0 | any cycle appears |
| Coverage | `npm run test:coverage` | 95.61 / 84.81 / 97.93 | below 95% lines, 84% branches, 97% functions. The line gate was 97% until the Prettier reformat (#110), which split long lines without changing what the tests execute. |
| Mutation: redaction and redirects | weekly workflow | 96.02% | below 85% |
| Mutation: reconciliation | weekly workflow | 74.01% | below 74% |
| Mutation: evaluation | weekly workflow | 41.41% | below 41% |
| Redaction invariants | property tests (fast-check) | — | any generated credential survives |

The strict, lint and mutation thresholds are ratchets: they can only be lowered, by recording an improvement, never raised.

## Findings register

Severity reflects impact on users of the validator; effort is S (hours), M (days), L (a week or more).

### Fixed in this assessment

| Severity | Finding | Phase | Fix |
|---|---|---|---|
| High | A credential used as a JSON object key in a captured response survived redaction. | 3 | `8b30a4a` |
| High | An authentication plugin's `Bearer <token>` was known only with its scheme, so an echoed bare token survived. | 3 | `8b30a4a` |
| Medium | Credentials written with JSON escapes (`\/`, `\uXXXX`) survived in unparseable bodies, such as truncated ones. | 3 | `8b30a4a`, `5badded` |
| Medium | Methods other than `POST`/`PUT`/`PATCH`/`DELETE` ran without `allowWriteMethods`, for example `PURGE` from a manual contract. | 3 | `10c4d32` |
| Medium | The documentation crawler followed redirects to any origin, and stored and extracted the target. | 4 | `6aa0d8d` |
| Medium | Malformed plugin output made the public validators throw a `TypeError`, crashing the run instead of skipping the plugin. | 4 | `9b5c2f9` |
| Medium | An invalid `/…/` crawl filter silently matched nothing, so a mistyped `deny` excluded nothing. | 2 | `1e9e4aa` |
| Medium | A malformed Postman collection crashed the run with a bare `TypeError`, after crawling. | 2 | `5eba548` |
| Medium | The mutation pilot rewrote 212 files in the working tree while it ran, and its CI gate timed out before it could ever report. | 0, 3, 4 | `aca0449`, `7af8f4a` |
| Low | The writers' `secrets` argument was optional, and `inspect` printed its report unredacted. | 3 | `e153e56` |
| Low | Dead code (`writeIndex`) and four copies of one helper. | 5 | `97e9361` |
| Low | Windows checkouts converted every file to CRLF. | 5 | `21eabf8` |
| Low | `@types/node` targeted Node 20 while the package requires Node 22. | 6 | `7f3c703` |

### Open

| # | Severity | Finding | Effort | Phase |
|---|---|---|---|---|
| 1 | High | Response evaluation is weakly tested: mutation score 41% (`compare.ts` 36%, `contract-result.ts` 46%) despite 89.8% line coverage. Findings and acceptance results can change without a test failing. | M | 4 |
| 2 | Medium | `canonicalJson`/`stableId` turn every `Date` into `{}`, so different dates get the same ID, and write `undefined` properties as invalid JSON, so `{a:1}` and `{a:1, b:undefined}` get different IDs. Fixing either changes existing IDs and needs a schema-version decision. | S | 1 |
| 3 | Medium | 21 of 35 folder groups form one runtime dependency cycle; `output/artifact-validation.ts`, `types.ts`'s config imports, and `plugins` ↔ `sources` cause most of it. | L | 1 |
| 4 | Medium | `cli.ts` `main()` holds the whole pipeline in 321 lines, only testable by spawning the CLI, and sets the exit code only on exceptions. | M | 1 |
| 5 | Medium | Public plugin types leak `@apidevtools/json-schema-ref-parser`'s internal types (`sources/contracts` → OpenAPI provider → `$Refs`), so consumers need Node types. | S | 6 |
| 6 | Medium | Reconciliation is moderately tested: mutation score 74%. | M | 4 |
| 7 | Low | 400 strict-mode errors remain (232 in tests, mostly in root modules that Phase 1 relocates). | L | 2 |
| 8 | Low | Three Ajv instances with identical options; hand-written validators duplicate the published schemas. | S | 1 |
| 9 | Low | The crash handler prints `error.stack` without redaction. | S | 3 |
| 10 | Low | Plugin documentation adapters and evidence providers have no timeout, so a hanging plugin hangs the run. | S | 3 |
| 11 | Low | Every `fs.stat` failure is reported as "does not exist", including permission errors. Two `try` blocks are wider than the parse they guard. | S | 2 |
| 12 | Low | No formatter, with very uneven line length. | S | 5 |
| 13 | Low | `artifact-schemas.ts` (1,361 lines) keeps all 28 schemas apart from their TypeScript types. | M | 1, 5 |
| 14 | Low | Five files below 70% branch coverage; lint backlog of 124 warnings (49 complexity, 19 long functions). | M | 4, 5 |
| 15 | Low | No Dependabot configuration; five moderate advisories in test tooling wait on upstream releases. | S | 6 |
| 16 | Info | CLI argument parsing could use `node:util` `parseArgs`; Postman parsing and `canonicalJson` were reviewed and stay custom. | S | 1 |

## Remediation roadmap

Ordered so that early steps make later ones safe. Phase 1's report has the detailed move list (moves 0–7) with an acceptance check for each.

**First, small changes with high value (each S):**

1. Decide the `canonicalJson` behaviour for `Date` and `undefined` (open #2), and version the ID change.
2. Redact the crash handler's output (#9), and add timeouts to plugin adapters and evidence providers (#10).
3. Add Dependabot (#15). This is the owner's decision.
4. After this branch merges into `master`, add Prettier in one reformat-only commit while no other PR is open, plus a `.git-blame-ignore-revs` entry (#12).

**Next, test strength and structure (M):**

5. Work through the evaluation scope's surviving mutants (#1), using the `mutation-evaluation` artifact; raise its break threshold after each batch. Then reconciliation (#6).
6. Phase 1 moves 0–2: a folder-level dependency ratchet, a golden output-package test, and the core fixes, including one shared Ajv validator (#3, #8).
7. Phase 1 move 3: move the pipeline into `src/run/*` with a run summary that sets the exit code (#4).

**Then, the structural refactor (L):**

8. Phase 1 moves 4–6: split `types.ts`, relocate the root modules, and invert the `plugins` dependencies. This removes the public type leak (#5), lets `@types/node` become a dev dependency, and is where most remaining strict errors are fixed (#7).
9. Phase 1 move 7: the TypeBox pilot on the probe-plan artifact, then splitting or generating `artifact-schemas.ts` (#13); `node:util` `parseArgs` (#16).

As the size and complexity warnings for a rule reach zero, make that rule an error (#14).

## Operational notes

- **CI was blocked during the last three phases.** GitHub Actions stopped starting jobs ("recent account payments have failed or your spending limit needs to be increased"). #95, #96 and #97 were merged into the integration branch on full local verification, recorded on each PR. The integration branch's PR into `master` needs a green CI run once billing is restored.
- **Mutation testing costs CI minutes.** The weekly matrix runs three jobs of about 35, 33 and 6 minutes on 2-core runners. If minutes are tight, run it fortnightly or only on changes to the mutated modules.
- **Commit messages.** commitlint warns, without failing, when a body paragraph starts with an issue reference; that's cosmetic.
