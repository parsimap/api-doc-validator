# Independent acceptance harness

A black-box acceptance suite derived from the project documentation. It runs the built CLI and public library against local loopback fixtures and checks the emitted package, traffic and redaction against documented promises. Scope, oracles and the scenario inventory are in [PLAN.md](PLAN.md).

## Reproduce

From the repository root, with the locked dependencies installed and Node 24 available:

```powershell
./e2e-independent/run-all.ps1 -Label acceptance-my-unique-label
```

Use a fresh label. The runner refuses to overwrite an existing case run. It builds the product, proves harness defect detection, runs public API/schema/conformance controls, packs and checks a consumer under a Unicode/spaces path, and runs every CLI case. Five loopback ports (43181–43185) must be available. Cases run sequentially with fresh receiver servers, isolated files and a deliberately restricted environment. Receivers record actual traffic and verify that an executable plan exists on disk before each API request.

For a focused development reproduction:

```powershell
node e2e-independent/run.mjs --label=my-control --filter=IA-051
```

Expectations and source references are written before the CLI starts. Each ignored `.runs/<label>/<case>/` contains the fixture/configuration, child-process capture, receiver evidence, generated package and all assertion results. Raw fixture traffic contains synthetic credentials by design; the artifact redaction checks examine the product's outputs separately. Do not publish raw credentials from a real environment.

## Interpreting results

The raw full runner exits nonzero when a product assertion fails, including a known defect. `known-findings.json` maps every known failing case to its GitHub issue. The separate audit rejects new failures, missing cases, harness/environment failures, unknown public API failures and known defects that unexpectedly pass:

```powershell
node e2e-independent/audit.mjs --label=acceptance-my-unique-label
```

The audit's zero exit means the observed failure set matches triage; it does not mean the product passes acceptance. `audit.mjs` writes `audit.json`, `REPORT.md` and `COVERAGE.md` inside the ignored run directory.

The packed-consumer check installs the tarball into a clean project whose path contains spaces and Persian characters. It validates dependency resolution, the package-manager bin shim, shipped runtime files, the declared CLI entry, imports, a plugin, reference files and TypeScript declarations. `-ReuseInstalledDependencies` remains available for deliberately offline local reproduction, but that mode is reported separately and is not used by CI.

## Known failures

Known product defects are not hidden or converted into unconditional skips. `known-findings.json` records their exact case, assertion name and normative source. The audit accepts only those signatures, fails on an additional assertion in the same case, and reports an expected failure that starts passing.

When a case fails that is not in the map, confirm it with a one-variable control, open a GitHub issue and add the signature with the issue number. When a fix lands, remove its entry in the same change; the audit fails until you do.

## Automation

Pull requests run a representative Linux smoke set on Node 22 and 24 plus the clean packed-consumer check. The complete suite, including the 200-operation scale case, runs weekly and on manual dispatch on Windows with Node 24. CI retains raw evidence as an artifact.

The mutation pilot is not part of this suite. Run it separately and never concurrently: its in-place instrumentation must finish and restore the tree before acceptance execution.
