# Phase 5: Maintainability conventions

Part of the [code-quality assessment plan](quality-assessment-plan.md), tracked in #66. Started from the integration branch at `661383f`.

## Summary

- **Size and complexity are now enforced by a per-rule ratchet, not hard limits.** CI fails if any lint rule's warning count rises (124 today). Hard limits would fail immediately, because the long functions only shrink with the Phase 1 module moves.
- **Dead code and duplicates removed:** a wrapper only its test used, four copies of the same helper, and unused imports in eight modules.
- **Line endings are pinned to LF everywhere** (`.gitattributes`). Windows checkouts used to turn every file into CRLF, which made text-matching scripts and byte-for-byte fixtures behave differently per platform.
- **Two decisions are deferred on purpose.** Splitting `artifact-schemas.ts` waits for the TypeBox pilot, so the 1,361-line file moves once, not twice. Introducing a formatter waits for a moment with no other open PRs, because it touches almost every line.

## Size and complexity limits

Phase 0 added the size and complexity rules as warnings: functions over 80 lines, files over 500 lines, cyclomatic complexity over 20. The plan was to enforce them once Phase 1 had settled the module boundaries.

Enforcing hard limits now would fail on 49 complexity warnings, 19 long functions and 3 long files. Almost all of them sit in code the Phase 1 roadmap restructures: `cli.ts` `main()`, the OpenAPI mapper, the artifact builders. So the rules are enforced the same way as strict-mode errors:

- `npm run quality:lint` (`scripts/lint-ratchet.mjs`) counts oxlint warnings per rule across `src`, `test`, `scripts` and `e2e-independent`.
- It fails if any rule's count rises above `quality/lint-warnings.baseline.json`. A new long function, a new complex one, or a new unused import fails CI, even though `npm run lint` itself only warns.
- `npm run quality:lint -- --update` lowers the baseline after a fix and never raises it.
- The baseline-comparison logic is now shared with the strict-error ratchet (`scripts/ratchet.mjs`).

Baseline after this phase's cleanup (133 before):

| Rule | Warnings |
|---|---|
| `eslint(complexity)` | 49 |
| `eslint(max-lines-per-function)` | 19 |
| `eslint(no-unused-vars)` | 17 (all in tests and the `e2e-independent` harness) |
| `unicorn(no-useless-fallback-in-spread)` | 14 |
| `eslint(no-useless-escape)` | 11 |
| `eslint(max-lines)` | 3 |
| `unicorn(no-thenable)` | 3 (the JSON Schema `then` keyword; expected) |
| `unicorn(no-useless-spread)` | 3 |
| `unicorn(prefer-string-starts-ends-with)` | 3 |
| `eslint(no-unused-expressions)` | 1 (an intentional comma expression in the harness) |
| `unicorn(no-new-array)` | 1 |

**When to switch to hard limits:** once a rule's count reaches zero, make it an error in `.oxlintrc.json` and drop it from the baseline. The size and complexity rules should get there through Phase 1 moves 3 to 6.

## Dead code and duplicates

| Change | Detail |
|---|---|
| Removed `writeIndex` (`src/report.ts`) | It only wrapped `writeCompatibilityIndex`, and only its own test called it. The test now calls `writeCompatibilityIndex`. |
| One `definedOnly` helper | The same "drop `undefined` properties" function existed in `contracts/project.ts`, `openapi/schema.ts`, `output/openapi-candidate.ts` (as `defined`) and `util.ts` (as `compactObject`). `util.ts` now has one `definedOnly`, and `compactObject` delegates to it. |
| Unused imports | Removed from `cli.ts`, `compare.ts`, `html-sections.ts`, `http.ts`, `output-model.ts` and `report.ts`, plus an unused type parameter on `guardedCanHandle`. |
| Unsafe optional chaining | An `openapi-provider` test assertion cast an optional chain to a record and then indexed it, which would throw instead of failing the assertion. |

## Line endings

All tracked files are stored with LF, but checkouts with `core.autocrlf` enabled (Git for Windows' default) turned them into CRLF. In this assessment that broke several text-matching edits and needed workarounds. `.gitattributes` now sets `* text=auto eol=lf`. No stored file changes; only new checkouts get LF.

## Architecture document

`ARCHITECTURE_AND_ROADMAP.md` named 25 modules by their old `src/*.js` paths. They now point at the TypeScript sources. The document's content otherwise predates this assessment. The Phase 1 report's target layering should replace its layer description once the moves land.

## Deferred decisions

### Splitting `src/output/artifact-schemas.ts`

The file holds all 28 published artifact schemas in 1,361 lines, and it's among the most-changed files (21 commits since September). **Decision: split it together with the TypeBox pilot (Phase 1, move 7), not before.**

- If TypeBox is adopted, each artifact's schema and TypeScript type become one definition, living next to the module that builds the artifact (for example `output/probe-plan.ts`). Splitting now and again then would move the same 1,361 lines twice.
- If the pilot is rejected, split by artifact family instead (`output/schemas/evidence.ts`, `contracts.ts`, `run.ts`, `openapi.ts`, `plugins.ts`), keeping `artifact-schemas.ts` as the registry that re-exports them.

Either way, the published schema files must stay byte-identical, checked by the golden comparison the Phase 1 report describes.

### A code formatter

There's no formatter today. Line length varies widely; many lines run past 200 characters. **Decision: add one in a single reformat-only commit, right after the integration branch merges into `master` and while no other PR is open.**

- A formatter rewrites most lines in `src` and `test`. Done on the integration branch, it would conflict with every change landing on `master` in the meantime; `master` received five commits during this assessment alone.
- Use Prettier with settings that match the code as written (single quotes, semicolons, trailing commas), and add `prettier --check` to the quality ratchets job in the same PR.
- Record the reformat commit in a `.git-blame-ignore-revs` file, so `git blame` skips it.
