# Independent acceptance harness

This is a documentation-derived second acceptance pass, built without reading the earlier `e2e/` suite, its outputs, PRs, issues or labels. The approved scope and severity scheme are in [PLAN.md](PLAN.md). Product fixes are deliberately outside this harness.

Read [REPORT.md](REPORT.md) for results, [COVERAGE.md](COVERAGE.md) for the 82-group evidence map and explicit limits, [WORKLOG.md](WORKLOG.md) for corrections and methodological deviations, and [MUTATION_REVIEW.md](MUTATION_REVIEW.md) for the separate mutation gate review. Local findings are under `issues/`; `FREEZE.json`, when present, records the exact pre-deduplication draft hashes. A later duplicate review must not rewrite those conclusions.

## Reproduce

From the repository root, with the locked dependencies installed and Node 24 available:

```powershell
./e2e-independent/run-all.ps1 -Label acceptance-my-unique-label
```

Use a fresh label. The runner refuses to overwrite an existing case run. It builds the unchanged product, proves harness defect detection, runs public API/schema/conformance controls, packs and checks a consumer under a Unicode/spaces path, and runs every CLI case. Five loopback ports (43181–43185) must be available. Cases run sequentially with fresh receiver servers, isolated files and a deliberately restricted environment. Receivers record actual traffic and verify that an executable plan exists on disk before each API request.

For a focused development reproduction:

```powershell
node e2e-independent/run.mjs --label=my-control --filter=IA-051
```

Expectations and source references are written before the CLI starts. Each ignored `.runs/<label>/<case>/` contains the fixture/configuration, child-process capture, receiver evidence, generated package and all assertion results. Raw fixture traffic contains synthetic credentials by design; the artifact redaction checks examine the product's outputs separately. Do not publish raw credentials from a real environment.

## Interpreting results

The raw full runner exits nonzero when a product assertion fails, including a known defect. `known-findings.json` maps every confirmed failing case and gate to its independent draft. The separate audit rejects new failures, missing cases, harness/environment failures, unknown public API failures and known defects that unexpectedly pass:

```powershell
node e2e-independent/audit.mjs --label=acceptance-my-unique-label
```

The audit's zero exit means the observed failure set matches triage; it does not mean the product passes acceptance. Keep both gate receipts and raw results when automating this. Run slow boundary/mutation checks on a schedule, allow wider timing margins on shared runners, cache dependency downloads, upload the ignored run folders, and expand the runtime/OS matrix before claiming support there.

The packed-consumer check installs the tarball into a clean project whose path contains spaces and Persian characters. It validates dependency resolution, the package-manager bin shim, shipped runtime files, the declared CLI entry, imports, a plugin, reference files and TypeScript declarations. `-ReuseInstalledDependencies` remains available for deliberately offline local reproduction, but that mode is reported separately and is not used by CI.

## Automation

Pull requests run a representative Linux smoke set on Node 22 and 24 plus the clean packed-consumer check. The complete suite, including the 200-operation scale case, runs weekly and on manual dispatch on Windows with Node 24. CI retains raw evidence as an artifact.

Known product defects are not hidden or converted into unconditional skips. `known-findings.json` records their exact case, assertion name and normative source. The audit accepts only those signatures, fails on an additional assertion in the same case, and reports an expected failure that starts passing so its issue and map can be cleaned up.

`audit.mjs` writes generated `REPORT.md` and `COVERAGE.md` files inside the ignored run directory. Pass `-UpdateDocs` to `run-all.ps1` only when intentionally refreshing the tracked publication copies.

## Supplemental verification

Existing product checks are supplemental evidence, separate from the independent cases: build/type check, parallel/serial tests, coverage, package tests, leak tests and mutation pilot. Mutation results are reviewed without changing product code or discounting surviving mutants from the score. Run the mutation pilot separately: its in-place instrumentation must finish and restore the tree before acceptance execution.

No product changes, push or PR are part of this handover. Committing the harness requires the requester-confirmed identity; publication follows the approved final-list review preference.
