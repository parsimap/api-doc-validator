# Code-quality assessment plan

**Status:** all six phases are complete. The findings register and remediation roadmap are in [quality-assessment-summary.md](quality-assessment-summary.md).

This plan assesses the first prototype iteration and turns the findings into a remediation roadmap for the next one. The numbers it starts from are recorded in [quality-baseline.md](quality-baseline.md).

Phases are ordered so that cheap guard rails land first (quality stops slipping), then structural decisions, and only then mechanical work such as strict typing and refactors, which should follow those decisions rather than precede them.

The assessment produces two things:

- a findings register, each finding rated by severity and effort;
- a remediation roadmap for the next iteration, each item naming its files and an acceptance check.

## How the work lands

All of this work collects on one integration branch, `quality/code-quality-assessment`, cut from `master`:

1. Each phase starts on its own branch, `quality/phase-<n>-<topic>`, cut from the integration branch.
2. A draft pull request from the phase branch into the integration branch is opened right away, so its progress and CI are visible while the work is in flight. It is marked ready for review when the phase is done, then merged.
3. The quality gate and end-to-end workflows also run on every push to the integration branch, so the combined result of the merged phases is tested, not just each phase on its own.
4. When every phase is done, the integration branch is merged into `master` in one pull request.

Tracking issue #66 lists the phases and links each phase's pull request.

## Phase 0: Baseline and ratchets

Phase 0 does not fix anything. It records where `master` stands and makes sure no number gets worse while the rest of the plan runs.

- Record the baseline in [quality-baseline.md](quality-baseline.md): `--strict` errors per directory, coverage, mutation score, function length and complexity, and import cycles.
- Add CI checks that fail only when a number gets worse:

  | Check | Command | Enforcement |
  |---|---|---|
  | `--strict` errors per directory | `npm run quality:strict` | Fails if any directory rises above [quality/strict-errors.baseline.json](../quality/strict-errors.baseline.json) |
  | Runtime import cycles | `npm run lint` (`import/no-cycle`) | Fails on any cycle; there are none today |
  | Function length, file length, complexity, oxlint correctness rules | `npm run lint` | Report only (warnings) |
  | Bare `catch {}` blocks, `as unknown as` casts, `@types/node` placement | — | Recorded only |

- Fixing what the ratchets measure is Phase 2.

## Phase 1: Architecture, boundaries, and build-vs-buy

1. Draw the module dependency graph and check that layers point one way: `sources → evidence → reconciliation → output`, with `cli` on top.
2. Move the pipeline out of `cli.ts` `main()` into a library-level `runValidation()`. The CLI then only parses arguments and sets exit codes. (`index.ts` is the plugin and extension API and exports no run function; whether to make `runValidation()` public is a product decision.)
3. Split `types.ts` by domain, and decide where each flat root module belongs.
4. **Build-vs-buy review.** For each custom module that does a generic job, decide whether to keep it, replace it, or wrap a library. Replacing is worth it when most of these hold:
   - it deletes far more code than the adapter it needs;
   - the area changes often or has a bug history;
   - the library is maintained, permissively licensed, and has a small dependency tree (the dependency-review workflow checks this);
   - current behavior can be pinned first with golden or characterization tests, written before the switch.

   Candidates, in priority order:

   | Area | Option | Gate before switching |
   |---|---|---|
   | Artifact, config, and extension schemas (~368 hand-written nodes, plus TS interfaces kept by hand) | TypeBox: each shape written once yields both the schema and the type, validated by the Ajv already in use | Generated schemas match golden copies of today's published schemas byte for byte, or differences are versioned on purpose |
   | CLI argument parsing (`src/config.ts` `parseArgs`) | `node:util` `parseArgs` (built in, no new dependency) | Existing CLI tests pass; unknown flags give an error with a suggestion |
   | Postman parsing (`src/postman.ts`) | `postman-collection` SDK | List which features are actually used first; adopt only if the dependency tree is acceptable |
   | Canonical JSON for evidence IDs (`src/evidence/identity.ts`) | `canonicalize` (RFC 8785) | Decide whether IDs must be reproducible outside the tool; if they change, bump the schema version |
   | `mapLimit` and the host limiter | `p-limit` / `p-map` | Low priority; replace only if they cause bugs |

   Kept custom on purpose:
   - `redact.ts`, which has to find secret values in every encoded form (generic redactors work by key path); it goes to the Phase 3 deep review;
   - the redirect and origin policy in `http.ts`;
   - code that already uses a library: `$ref` resolution, HTML parsing, OpenAPI validation.

   Tooling constraint: TypeScript 7 has no JavaScript compiler API, so tools built on it (typescript-eslint, Stryker's TypeScript preprocessing, TS-aware dependency analyzers) do not work here. Prefer tools with their own parser, or tools that run on the compiled `dist` output.

5. **Output:** a target module map, an ordered list of moves, and a decision for each build-vs-buy candidate (adopt, wrap, or keep) with its pinning tests.

## Phase 2: Type safety and error handling

- Turn on `strictNullChecks` one directory at a time, lowering the ratchet baseline after each (`npm run quality:strict -- --update`). Start with `src/output` and `src/plugins`.
- Sort the bare `catch {}` blocks into intentional ones (which get a comment) and ones that hide real errors.
- Confirm that every external input (config, plugins, OpenAPI, Postman) is checked at runtime at the boundary, so internal casts aren't needed.

## Phase 3: Deep review of the safety-critical code

- Files: `redact.ts`, `http.ts`, `execution-safety.ts`, `plugins/guard.ts`.
- The bug history points here first (#33, #36, #40, #53 were all redaction defects), so the review checks one design question: is redaction one guaranteed step at the output boundary, or spread across the code?
- Add property-based tests for redaction: no secret survives in any encoded form, and IDs and timestamps stay intact.

## Phase 4: Test quality beyond coverage

- Extend mutation testing beyond the current pilot (`redact`, `http`) to the most-changed and most-trusted modules: `compare`, `contract-result`, `reconciliation`. At 97% line coverage, the mutation score says more about the tests than coverage does.
- Close the branch-coverage gaps listed in the baseline.
- Review golden and snapshot tests for brittleness.
- Decide whether the `.mjs` end-to-end harness should be type-checked.
- Make the mutation pilot stop rewriting the working tree (see the baseline's findings).

## Phase 5: Maintainability conventions

- Turn the report-only size and complexity rules into enforced limits once Phase 1 decides the module boundaries. The worst functions today are listed in the baseline.
- Decide whether `artifact-schemas.ts` should become one schema file per artifact (or be generated, see Phase 1).
- Add a formatter in a single commit that only reformats, to avoid churn in later diffs.
- Fix stale references in [ARCHITECTURE_AND_ROADMAP.md](../ARCHITECTURE_AND_ROADMAP.md), which still names `src/cli.js` and `src/config.js`.

## Phase 6: Dependencies and packaging

- Move `@types/node` to `devDependencies` and bump it to 22 (the package requires Node `>=22`).
- Run `npm audit` and review what goes into the published package.
