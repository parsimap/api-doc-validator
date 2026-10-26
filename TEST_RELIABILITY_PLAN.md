# Test Reliability Improvement Plan

## Purpose

This plan describes the tests and test-suite improvements that should be added to increase confidence in the validator's real-world behavior. It prioritizes deterministic execution, network behavior, security boundaries, parser robustness, and consumer-facing compatibility over increasing coverage percentages alone.

## Current baseline

- The normal test command builds the project and passes 365 tests.
- The suite has broad coverage across extraction, reconciliation, artifacts, OpenAPI, plugins, redaction, and end-to-end CLI behavior.
- A serialized coverage run passed 364 of 365 tests and exposed a nondeterministic conformance test.
- Ten focused executions of the conformance test passed seven times and failed three times.
- The diagnostic coverage run reported approximately 96.5% line coverage and 84.3% branch coverage.
- CI currently tests Node.js 22 and 24 on Ubuntu.
- Runtime API requests currently use automatic redirect following. Unlike OpenAPI acquisition, they do not enforce an origin policy on each redirect hop, so redirect containment requires an implementation change as well as tests.

## Goals

1. Make every test deterministic across execution speed, concurrency, and coverage instrumentation.
2. Implement and prove safe retry, timeout, throttling, and redirect behavior at the HTTP boundary.
3. Expand focused coverage for parsers and semantic assertion operators.
4. Verify the package and CLI from a consumer's perspective.
5. Add operating-system coverage for path- and file-sensitive behavior.
6. Introduce invariant and mutation tests for safety-critical logic.

## Non-goals

- Chasing 100% statement coverage without a behavioral reason.
- Replacing the existing focused and end-to-end test suites.
- Adding live tests against third-party documentation or APIs.
- Depending on wall-clock timing or external network availability.

## Phase 1: Eliminate nondeterminism

### 1.1 Make the conformance failure test deterministic

The non-conforming documentation adapter currently uses `new Date().toISOString()` to generate different results between invocations. Calls made within the same millisecond can produce identical results, so the test can fail to detect nondeterminism.

Replace the wall-clock value with a deterministic sequence, such as an incrementing counter or injected clock. Also introduce a small clock seam for production paths that currently read time directly, including `nowIso()` and the default provider-registry `capturedAt`. Tests should be able to supply a fixed or advancing clock without replacing global time.

Required tests:

- A deliberately unstable adapter always fails the `deterministic` conformance check.
- A stable adapter always passes the same check.
- The test produces the same result with normal and serialized execution.
- Fixed-clock tests produce stable timestamps through the default provider path.
- Advancing-clock tests prove that timestamp changes do not affect stable identities or deterministic projections.

Acceptance criteria:

- After the counter fix, run the focused conformance regression 100 consecutive times once as verification of the repair. This is not a recurring pull-request job.
- The complete suite passes with default concurrency.
- The complete suite passes with `--test-concurrency=1`.
- Coverage instrumentation does not change test results.

### 1.2 Add deterministic suite modes

Add separate quality-gate commands for:

- Normal parallel execution.
- Serialized execution.
- Coverage execution.
- A focused repetition check for historically flaky tests.

Add a concurrency passthrough to `scripts/run-tests.mjs` rather than maintaining a second test runner. Add a small repeat script that accepts a test file, repetition count, and optional test-name pattern. Add `c8` here, not as part of the later scorecard project, so coverage mode is source-mapped and usable from the beginning. Do not make tests depend on file order or shared mutable module state.

Resource-leak checks must not create their own timing flakes. Before introducing a leak assertion:

- Update HTTP fixtures to call `server.closeAllConnections()` before awaiting `server.close()`.
- Give the runtime executor an injectable, test-owned connection pool/dispatcher that tests can close explicitly. Prefer this deterministic lifecycle over observing Node's shared fetch pool.
- If any platform still releases sockets asynchronously, poll for the active-resource set to return to its baseline until a short bounded deadline instead of asserting immediately in `after()`.
- Compare resource deltas against a per-test baseline and use a narrow, documented allow-list for runner-owned resources whose names differ across platforms.
- Register cleanup before starting each server so partial setup failures still close connections, timers, and temporary directories.

After those controls are in place, add a shared helper that compares `process.getActiveResourcesInfo()` before setup and after deterministic cleanup. The helper should report retained resource types and counts.

Acceptance criteria:

- A documented command exists for each mode, and all modes are required to pass independently.
- No test depends on another test having run first.
- Leak detection reports no newly retained servers, sockets, or timers after integration tests.
- Leak detection itself passes 20 repeated runs of the selected network tests without an intermittent failure.
- Temporary files and modified process state are restored by registered cleanup hooks.

## Phase 2: Strengthen HTTP execution tests

### 2.1 Implement and test runtime redirect containment

Runtime execution currently delegates redirects to `fetch` with `redirect: 'follow'`. This differs from OpenAPI acquisition, which evaluates redirects hop by hop. Automatic following can forward custom API-key, cookie, and plugin-provided credential headers to another origin.

Implement manual redirect handling in the runtime executor. Reuse the hop-by-hop admission pattern from `src/openapi/fetch.ts`, adapted to the configured API origin and runtime request policy. Validate each target before sending the next request, cap the number of redirects, and record an explicit boundary failure.

Use two local servers to verify redirect policy without external network access.

Required cases:

- A same-origin relative redirect succeeds.
- A same-origin redirect chain succeeds within the allowed limit.
- A redirect to another origin is refused before the target is requested.
- Authorization, cookies, API keys, and plugin-acquired credentials never reach another origin.
- Redirect loops and excessive redirect chains produce explicit execution failures.
- The recorded diagnostic identifies the redirect boundary rather than reporting a generic network failure.
- For `303`, change any method other than `GET` or `HEAD` to `GET`, drop the body, and remove body-specific headers.
- For `301` and `302`, change `POST` to `GET`, drop the body, and remove body-specific headers; preserve other methods unless the documented runtime policy intentionally narrows them.
- For `307` and `308`, preserve the method and replay the body unchanged.
- Re-run origin admission, placeholder detection, write-method blocking, and the remaining execution-safety checks before sending every redirected hop.
- A redirect can never turn an allowed request into a disallowed write request or otherwise bypass `allowWriteMethods`.
- Missing or invalid `Location` values produce an explicit redirect failure without another request.

Acceptance criteria:

- The foreign fixture server records zero requests for refused redirects.
- No persisted execution artifact contains credentials or unredacted redirect URLs.
- Every redirect hop is admitted before a request is sent.
- The redirect limit is deterministic and covered by a focused test.
- Method, body, and body-header behavior is asserted separately for `301`, `302`, `303`, `307`, and `308`.
- Safety is re-evaluated on the fully materialized request for every hop.

### 2.2 Test the retry state machine

Use local HTTP servers to cover the complete retry policy.

Required cases:

| Scenario | Expected behavior |
|---|---|
| `500 -> 200` | Retry once, record two attempts, return the successful response. |
| `429 -> 200` | Retry once and retain both attempt records. |
| Permanent `503` | Stop after exactly `retries + 1` attempts. |
| HTTP `400` | Do not retry. |
| HTTP `404` | Do not retry. |
| Connection reset | Retry up to the configured limit. |
| Timeout | Abort each attempt and retry only up to the configured limit. |
| Success on first request | Perform exactly one request. |
| Blocked `POST` | The safety layer prevents the request from reaching the executor, so it cannot be retried. |
| Allowed `POST` receiving `500` | Follow the explicitly chosen non-idempotent retry policy; preferably do not retry by default. |

The current retry predicate is status-based and does not consider the HTTP method. First prove that write-oriented methods are blocked before reaching the executor when writes are disabled. If `allowWriteMethods` permits a `POST`, make retry behavior explicitly idempotency-aware: retry safe/idempotent methods by default and require a deliberate policy before retrying non-idempotent requests.

For every case, assert:

- Exact request count.
- Attempt numbering and ordering.
- Final response selection.
- Network-error classification.
- Redaction across attempts and the final response.
- No unresolved timer or socket remains after completion.

### 2.3 Test per-host throttling and concurrency

Required cases:

- Concurrent requests to the same host respect `minIntervalMsPerHost`.
- Requests to different hosts do not unnecessarily block each other.
- A failed request releases the host queue.
- A timed-out request does not deadlock later requests.
- Configured request concurrency is not exceeded during an end-to-end run.

Inject the clock and sleep function used by `HostLimiter` so focused tests can advance virtual time without tolerance windows. Integration coverage should still record server-side start order, but it should avoid brittle exact-duration assertions.

## Phase 3: Expand parser and normalization coverage

### 3.1 Add a table-driven curl parser suite

Required valid cases:

- Bare curl URL.
- `--url` and `--url=value`.
- `-X`, `--request`, and `--request=value`.
- `-H` and `--header`, including spaces after the colon.
- Single quotes, double quotes, escaped quotes, and multiline commands.
- `-d`, `--data`, `--data-raw`, and `--data-binary`.
- `--get` and `-G` conversion of data to query parameters.
- Repeated query keys and data arguments.
- JSON request bodies.
- GET, POST, PUT, PATCH, DELETE, HEAD, and OPTIONS.
- Direct `METHOD URL` syntax and a bare URL.

Required refusal or conservative cases:

- Non-curl shell commands.
- Missing URL.
- Missing option values.
- Unterminated quotes.
- Invalid absolute URLs.
- Headers without a valid name/value separator.
- Unsupported curl arguments that must not change inferred semantics.
- Shell metacharacters that must remain data and never execute.

Assertions should cover the method, URL, headers, body, source classification, and absence of invented data.

### 3.2 Expand Postman normalization tests

Required cases:

- Nested folders preserve `folderPath`.
- Structured URLs work when `raw` is absent.
- Collection variables are substituted consistently.
- Unresolved variables remain explicit placeholders.
- Disabled query parameters and headers are ignored.
- Duplicate raw and structured query parameters have deterministic precedence.
- Repeated query keys are handled consistently.
- Malformed percent encoding does not crash normalization.
- Headers, descriptions, bodies, and request names are retained correctly.
- Empty and minimally valid collections produce stable output.
- Operation matching remains method-sensitive and path-template aware.

### 3.3 Add path and URL invariants

Use seeded generated inputs so failures are reproducible.

Properties to assert:

- `normalizeOperationPath(normalizeOperationPath(value))` equals `normalizeOperationPath(value)`.
- `operationPathsMatch(a, b)` equals `operationPathsMatch(b, a)`.
- Adding a query string or fragment does not change operation identity.
- Trailing slashes do not change operation identity.
- One template segment matches exactly one concrete segment.
- Invalid encoding never crashes the normalizer.
- Normalization never treats an unresolved host variable as a path segment.

## Phase 4: Complete semantic assertion coverage

Audit the cases already present in `test/assertions.test.ts`, retain their focused intent, and extend that file with a table-driven matrix for the uncovered behavior. Do not duplicate existing field-presence, nested-array, compact-summary, or accepted/rejected execution cases.

The completed matrix should cover every supported assertion operation:

- `fieldAbsent`
- `fieldPresent`
- `equals`
- `notEquals`
- `typeEquals`
- `valueIn`
- `valueNotIn`
- `arrayLengthEquals`
- `arrayMinLength`
- `arrayMaxLength`
- Unsupported operations

For each operation, include:

- Confirmed result.
- Contradicted result.
- Missing path.
- Wrong value type.
- Multiple values reached through nested arrays.
- Mixed matching and non-matching array items.
- Root (`$`) evaluation where applicable.
- Compact observation output with bounded observed values.

Condition tests should cover:

- `when.equals` and `when.notEquals`.
- Boolean, numeric, and string query values.
- Missing query parameters.
- Invalid request URLs.
- Accepted, rejected, and unknown acceptance results.
- Missing or non-JSON responses.
- No applicable assertions.
- Mixed confirmed, contradicted, and unsupported results.

Acceptance criteria:

- Every switch branch has a positive and negative behavioral test.
- Summary status is explicitly asserted for `confirmed`, `contradicted`, `partial`, `not-tested`, and `skipped`.

## Phase 5: Test the package as a consumer

### 5.1 Add a packed-package smoke test

Mark this as a separate slow integration test so normal unit-test feedback remains fast. The package is marked `private`, but that does not prevent creating a local archive with `npm pack`.

In a temporary directory:

1. Build the project.
2. Create an npm package archive.
3. Install the archive into a clean consumer project.
4. Import the package root as ESM.
5. Confirm the documented runtime exports and type declarations resolve.
6. Load the example external plugin using only the package root.
7. Run a minimal dry-run CLI command.
8. Validate the generated artifact package.

Required path variants:

- Directory containing spaces.
- Non-ASCII directory name.
- Relative and absolute configuration paths.
- Windows-style paths in the Windows CI job.

Acceptance criteria:

- No source-tree-only import is required.
- All required runtime, schema, and declaration files are present in the package.
- The CLI and example plugin work outside the repository.

### 5.2 Add operating-system coverage

Extend CI with a small Windows smoke job covering:

- Build and test.
- CLI execution.
- Local plugin loading.
- Manual-contract and OpenAPI file references.
- Paths containing spaces and non-ASCII characters.
- Temporary-file cleanup.

Keep the full Node.js 22/24 matrix on Ubuntu; one supported Node version on Windows is sufficient initially.

## Phase 6: Add safety-focused fault injection

Add focused tests that deliberately fail each extension boundary:

- Adapter throws, returns invalid data, or mutates its input.
- Evidence provider returns duplicate or dangling identities.
- Request builder throws or returns a cross-origin request.
- Authentication provider times out, returns malformed credentials, or refreshes concurrently.
- Acceptance classifier throws or returns oversized evidence.
- Probe provider returns duplicate, excessive, state-changing, or unstable probes.

For every failure, assert:

- The failure remains scoped to the affected operation or extension.
- The run completes when the failure is documented as recoverable.
- Diagnostics are stable and actionable.
- Pending decisions and manifest warnings are emitted where required.
- Secrets and full payloads do not appear in diagnostics.

## Phase 7: Mutation testing for critical safety logic

Mutation tooling has limited first-class support for `node:test`, so begin with a small feasibility pilot rather than making repository-wide mutation coverage an immediate gate. Start with redaction and runtime redirect admission because they are narrow, security-sensitive modules with clear behavioral outcomes. If the selected tool cannot execute the existing runner reliably, use a narrowly scoped adapter script and document the limitation.

After the pilot, introduce scheduled mutation testing incrementally for these modules:

1. Execution safety and placeholder detection.
2. Redaction.
3. HTTP retry conditions.
4. Request-origin validation.
5. Reconciliation policy selection.
6. Release-readiness gates.

High-value mutations include:

- Changing `>= 500` to `> 500` in retry logic.
- Treating HTTP 429 as non-retryable.
- Removing write-method blocking.
- Reversing an origin comparison.
- Omitting one credential source from redaction.
- Allowing source order to resolve a conflict.
- Treating unknown acceptance as success.

Acceptance criteria:

- No surviving mutation may weaken a security or safety boundary.
- Surviving mutations are reviewed and either receive a focused test or are documented as equivalent behavior.

## Later project: test health indicators

Treat the test-health scorecard as a separate project after phases 1–7. It improves visibility but does not itself make runtime behavior safer, so it must not delay redirect containment, retry policy, parser tests, packaging tests, platform coverage, or the other core work.

When this later project starts, publish a small scorecard on pull requests and retain the machine-readable result as a CI artifact. The scorecard should show several independent indicators rather than combine them into one quality score. A single number would hide important differences between broad code execution, meaningful assertions, deterministic behavior, and safety-boundary coverage.

### Current diagnostic snapshot

| Indicator | Current observation |
|---|---|
| Default test run | 365 passed, 0 failed, 0 skipped. |
| Serialized coverage run | 364 passed, 1 failed because of the known conformance-test flake. |
| Focused flake reproduction | 7 passed and 3 failed across 10 identical conformance runs. |
| Coverage | 96.52% lines, 84.32% branches, and 93.29% functions; diagnostic only because the run contained one failed test. |
| Behavioral-contract matrix | 42 covered contracts, 2 executable limitation guards, 0 partial contracts, and 0 gaps. |
| CI platform matrix | Node.js 22 and 24 on Ubuntu; no Windows CI job yet. |
| Changed-code coverage | Not currently measured. |
| Resource leaks | Not currently measured. |
| Mutation resistance | Not currently measured. |

This snapshot is a starting point, not a permanent threshold definition. Recalculate it after the nondeterministic test is corrected.

### Indicator set

| Indicator | What it answers | Initial target or interpretation |
|---|---|---|
| Test outcome | Did the suite pass? | Zero failures, cancellations, unexpected skips, and todos. |
| Flake rate | Does the result change across identical runs? | One-time repair verification: known conformance regression passes 100/100. Recurring selected stateful tests pass 20/20. |
| Overall line coverage | How much executable code ran? | Do not fall below the established baseline; initially use 95% as the floor. |
| Overall branch coverage | How many decisions were exercised? | Do not fall below the established baseline; initially use 80% as the floor. |
| Changed-code coverage | Did tests exercise the code changed by this pull request? | Initially report-only. A future target may be 90% of changed executable lines and 85% of changed branches after the diff-to-coverage mapping is proven accurate. |
| Critical-module branch coverage | Are safety-sensitive decisions tested? | Initially report-only. Work toward 90% for redaction, execution safety, redirect admission, retry policy, authentication, and reconciliation policy modules before considering a gate. |
| Behavioral-contract coverage | Are documented promises backed by focused evidence? | The structured contract registry contains zero `Gap` entries; every contract is `Covered`, `Partial` with an owner, or an executable `Limitation guard`. |
| Negative-path pairing | Are allowed cases paired with refusal/failure cases? | Every security or safety boundary has at least one allowed and one refused/error case. |
| Mutation score | Would tests detect meaningful logic changes? | Pilot target of 85% in selected modules; 100% kill rate for explicitly listed security-boundary mutations. |
| Critical-journey coverage | Do representative workflows work end to end? | Dry run, live run, OpenAPI discovery, plugin execution, package consumption, and empty/error runs all pass. |
| Runtime/platform coverage | Where has the suite passed? | Node.js 22 and 24 on Ubuntu plus Node.js 22 on Windows. |
| Resource-leak count | Does the suite leave processes or resources behind? | Zero newly retained servers, sockets, timers, or temporary directories. |
| Test duration trend | Is feedback becoming too slow? | Report total duration and the ten slowest tests; investigate material regressions rather than enforcing a brittle per-test timeout initially. |

The initial overall line and branch floors are deliberately below the current diagnostic observations of approximately 96.5% and 84.3%. They prevent a large regression without turning small coverage fluctuations into noise. Changed-code coverage and critical-module floors remain report-only for an observation period of at least several weeks. Promote either indicator to a gate only after its mapping is reliable, its baseline is stable, and the team agrees that it is producing useful signals.

### Critical-module groups

Track critical coverage and mutation indicators separately for these groups:

1. **Network safety:** runtime redirects, retries, timeouts, body limits, throttling, and origin admission.
2. **Credential safety:** redaction, authentication, plugin-acquired credentials, and persisted execution records.
3. **Execution safety:** dry-run enforcement, placeholder detection, and write-method blocking.
4. **Evidence integrity:** source identities, ledger references, provenance, reconciliation, and artifact reference integrity.
5. **Public compatibility:** package exports, extension API conformance, schemas, packed installation, and CLI behavior.

An overall coverage increase must not compensate for a regression in one of these groups.

### Measurement implementation

Use the existing Node.js test stack wherever it produces reliable machine-readable output. Add one focused coverage dependency and small repository-owned scripts for aggregation. No external reporting service is required.

| Indicator | Measurement source |
|---|---|
| Test results and duration | Run `node:test` with its human-readable reporter plus JUnit or TAP output for machine processing. |
| Line, branch, and function coverage | Use `c8` over the compiled test run. Its source-map support remaps executed `dist` JavaScript to the original TypeScript files and emits LCOV plus Istanbul JSON. |
| Changed-code coverage | Compare the default-branch `git diff` with c8's source-mapped Istanbul JSON in `scripts/changed-coverage.mjs`. |
| Repetition and flake rate | Use `scripts/repeat-tests.mjs` to run a selected file or name pattern a fixed number of times and emit JSON containing the run number, seed, result, and duration. |
| Resource leaks | Use a shared test helper that compares `process.getActiveResourcesInfo()` before and after an integration test, alongside explicit server and temporary-directory cleanup hooks. |
| Behavioral-contract coverage | Validate a versioned structured registry such as `test/behavioral-contracts.json`; do not scrape or parse Markdown. |
| Runtime and platform coverage | Record the Node version, operating system, architecture, and GitHub Actions matrix result supplied by each CI job. |
| Mutation score | Pilot Stryker's command runner against narrowly selected modules and consume its JSON report. Keep this scheduled because the command runner must repeatedly invoke the existing `node:test` suite. |
| Final health artifact | Use `scripts/generate-test-health.mjs` to validate inputs, combine results, write `test-health.json`, and render the GitHub Actions step summary. |

`c8` is introduced earlier in Phase 1.2 so coverage mode exists independently of this scorecard project. Add Stryker only when the mutation-testing pilot begins and only if the pilot proves stable enough for scheduled use.

### Structured behavioral-contract registry

Make the registry migration its own later change. First migrate every Phase 1–3 contract from `docs/phase-1-3-test-contract-matrix.md` into a versioned JSON document without changing its reviewed status or evidence. Then add Phase 4 contracts from the Phase 4 migration and extension-API promises as `gap` entries. Promote those Phase 4 entries only after their existing tests have been independently mapped and reviewed.

The existing Markdown matrix remains useful to reviewers, but after migration it should be generated from the registry or checked against generated output rather than treated as the machine-readable authority.

The registry should use a shape similar to:

```json
{
  "schemaVersion": "1.0.0",
  "contracts": [
    {
      "id": "P1-01",
      "phase": 1,
      "title": "Source snapshots have stable identities",
      "status": "covered",
      "tests": [
        "test/configured-sources.test.ts",
        "test/evidence-model.test.ts"
      ],
      "evidence": "Multiple and repeated source kinds retain distinct identities."
    }
  ]
}
```

Supported statuses should be `covered`, `partial`, `gap`, and `limitation-guard`.

Validation rules:

- Contract IDs are unique and follow the phase/sequence convention.
- Every referenced test file exists.
- A `covered` contract references at least one focused test file.
- A `partial` contract names an owner and describes the missing evidence.
- A `gap` contract names an owner or planned milestone.
- A `limitation-guard` references an executable test proving conservative behavior.
- Removed or renamed test files fail registry validation.
- The generated Markdown view is reproducible and has no hand-edited status fields.

Generate the human-readable contract matrix from this registry with a script such as `scripts/render-contract-matrix.mjs`. CI should fail when the generated view differs from the committed document. This preserves a readable planning artifact without relying on fragile Markdown parsing.

### Machine-readable summary

Generate a versioned JSON artifact such as `test-health.json` with this minimum shape:

```json
{
  "schemaVersion": "1.0.0",
  "tests": {
    "passed": 0,
    "failed": 0,
    "skipped": 0,
    "durationMs": 0
  },
  "coverage": {
    "lines": 0,
    "branches": 0,
    "functions": 0,
    "changedLines": 0,
    "changedBranches": 0,
    "criticalModules": []
  },
  "repetition": {
    "runs": 0,
    "failures": 0
  },
  "contracts": {
    "covered": 0,
    "partial": 0,
    "gaps": 0,
    "limitationGuards": 0
  },
  "mutation": {
    "score": null,
    "survivingCriticalMutations": []
  },
  "platforms": []
}
```

Use `null` for an indicator that was not run, such as mutation testing in an ordinary pull request. Do not report a missing measurement as zero.

### Pull-request presentation

The CI summary should display:

- Current value, required floor, and pass/fail state for each gated indicator.
- Change from the default-branch baseline for coverage and duration.
- Critical modules whose branch coverage decreased.
- Failed repetition number and seed for any flaky or generated test.
- Surviving mutation description and source location.
- Links to the full test, coverage, and mutation artifacts.

Test count, test-to-source ratio, and assertion count may be reported for context, but they must not be quality gates. They are easy to increase without improving fault detection.

## CI rollout

The core test jobs remain required. Test-health measurements are introduced gradually so the first scorecard change does not create several new blocking gates at once.

| Job or indicator | Initial enforcement | Later treatment |
|---|---|---|
| Ubuntu Node 22 full suite | Required | Required |
| Ubuntu Node 24 full suite | Required | Required |
| Ubuntu serialized suite | Required | Required |
| Windows Node 22 smoke suite | Required when introduced | Required |
| Overall line and branch floors | Required after a clean c8 baseline is recorded | Required |
| Behavioral-contract registry validation | Required after the Phase 1–3 migration lands | Required |
| General flake repetition | Required 20-run check for selected stateful and network tests while they are being hardened | May move to scheduled execution when stable |
| Known conformance-flake repetition | One-time 100-run verification attached to the repair | Do not run on every pull request |
| Changed-code coverage | Report-only | Consider gating after several weeks of accurate results |
| Critical-module branch floors | Report-only | Consider gating after stable baselines and focused tests exist |
| Test-health JSON and scorecard publishing | Non-blocking while the aggregator is new | May become required only after it is stable |
| Mutation testing | Scheduled pilot | Scheduled and before safety-sensitive releases |

At the first enforcement stage, only the overall coverage floors and the behavioral-contract registry are new metric gates. Changed-code coverage, critical-module floors, duration trends, and the scorecard itself are informational. Branch coverage remains more useful than line coverage for retry, safety, parser, and reconciliation logic, but it should not become a module-level gate until the measurement has proven stable.

## Core safety and reliability implementation order

1. Replace the wall-clock-dependent conformance fixture.
2. Add clock injection for shared timestamps and the default provider registry.
3. Add `c8` coverage mode, concurrency passthrough, repeat mode, deterministic fixture shutdown, and active-resource leak detection.
4. Implement hop-by-hop runtime redirect containment and its security regressions.
5. Add HTTP retry tests and make the non-idempotent retry policy explicit.
6. Add deterministic HostLimiter tests using injected time and sleep.
7. Add the curl parser matrix.
8. Audit and complete semantic assertion operator tests.
9. Expand Postman normalization tests.
10. Add the separately tagged packed-consumer smoke test.
11. Add the Windows smoke job.
12. Introduce seeded property tests.
13. Pilot targeted mutation testing on redaction and redirect admission.

Steps 1–13 are the core project. If time is constrained, complete them before starting the test-health work below.

## Later test-health implementation order

1. Migrate the Phase 1–3 Markdown contract matrix into the structured registry as a separate change.
2. Add Phase 4 contracts as `gap` entries, then map and review their existing evidence before changing status.
3. Generate the human-readable Markdown matrix from the registry and require reproducible output.
4. Publish the initial non-blocking `test-health.json` artifact and pull-request scorecard.
5. Enforce only the overall coverage floors and registry validation.
6. Implement changed-code coverage and critical-module reports as non-blocking indicators.
7. Observe those indicators for several weeks before deciding whether either should become a gate.

This later project is explicitly deferrable. Its registry and scorecard work must not displace runtime redirect containment, retry safety, or the other core steps.

## Core project definition of done

Phases 1–7 are complete when:

- All tests pass consistently under parallel, serial, and coverage modes.
- The corrected conformance regression passes its one-time 100-run repair verification.
- General stateful and network regression tests pass at least 20 repeated runs in the flake job.
- Network fixtures close all connections deterministically, and the leak helper does not introduce intermittent failures.
- Runtime redirects are admitted hop by hop, and a refused foreign server receives zero requests.
- Redirect method/body behavior for `301`, `302`, `303`, `307`, and `308` is explicit and tested, with safety re-evaluated before every hop.
- Retry, timeout, throttling, and redirect behavior have focused local-server tests.
- Write-oriented requests are proven to be blocked before retry, or their allowed non-idempotent retry policy is explicitly implemented and tested.
- Every semantic assertion operation has positive and negative coverage.
- The curl and Postman parsers have table-driven edge-case suites.
- A clean consumer project can install and use the packed package.
- A Windows CI job verifies the path-sensitive workflow.
- Safety-critical mutation testing has no unexplained surviving mutations.

## Later test-health project definition of done

The separate test-health project is complete when:

- Phase 1–3 contracts have been migrated from Markdown into the structured registry.
- Phase 4 contracts exist in the registry and have been independently mapped from initial `gap` status.
- The Markdown contract matrix is generated reproducibly from the registry.
- Overall coverage floors and registry validation are required gates.
- Changed-code and critical-module coverage have completed a report-only observation period before any gating decision.
- Every pull request publishes the independent test-health indicators, with no regression below an agreed gate.
- The structured behavioral-contract registry is updated with new evidence, and its generated Markdown view is current.
