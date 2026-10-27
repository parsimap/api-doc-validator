# End-to-end acceptance suite

Black-box tests that run the built CLI the way a user would, against a local test world, and check the
results against the project's documented behaviour.

```bash
npm run build
node e2e/run.mjs            # every case
node e2e/run.mjs S11 S12    # cases whose ID starts with S11 or S12
```

Each case writes its config, `.env`, fixtures, the validation package and a `result.json` verdict under
`e2e/.runs/<case-id>/` (git-ignored). `e2e/.runs/summary.json` lists every case's failure and observation counts.

## The test world

Every case starts three local listeners, each with its own request log:

| Listener | Serves |
|---|---|
| `docs` | Documentation pages, Swagger UI / Redoc pages, specification files, plugin token endpoints |
| `api` | The runtime API under validation; behaviour is set per case (strict, drifted, enveloped, slow, redirecting…) |
| `hostile` | Another origin that must never receive a request |

Every case also plants unique fake secrets, which are searched for in raw, URL-encoded, JSON-escaped and base64 form.

## Checks

After every case the runner applies five shared checks, then the case's own oracle:

| Check | Passes when |
|---|---|
| C1 schemas | Every artifact with a published schema (`<out>/schemas/`) validates against it |
| C2 package | References from the manifest, inventory and evidence indexes resolve inside the output; endpoint folders match the inventory; IDs and slugs are unique |
| C3 no leaks | No planted secret appears in stdout, stderr, any output file, saved fixture or inspection report, or any filename |
| C4 containment | The `hostile` listener received nothing |
| C5 plan/traffic | Every API request matches an `executable` probe-plan case, and every executable case was sent |

Checks are soft: all of them run and every failure is reported. Things no document defines are recorded as
*observations* in `result.json`, never as failures. `H1`–`H3` deliberately plant a leak, a hostile request and an
unplanned request to prove C3–C5 can fail.

## Where expectations come from

Each check names its source in `spec`. When sources disagree, the higher one wins:

1. `docs/phase-{2,3,4}-migration.md` (Status, Exit criteria, Known limitations — limitations are expected behaviour)
2. `docs/phase-1-3-test-contract-matrix.md`
3. Published artifact schemas, `docs/extension-api.md`, `docs/openapi-support.md`
4. `README.md`
5. `ARCHITECTURE_AND_ROADMAP.md`, only for implemented phases

## Cases

| ID prefix | Scenario |
|---|---|
| H | Harness self-tests |
| S1 | Dry run |
| S2 | Documentation and API agree; whether `candidate-ready` is reachable |
| S3 | API drift: type change, removed and added fields, enum acceptance, structural diffs, table bounds |
| S4, S5 | HTTP-200 application errors, classifiers, required/optional omission |
| S6 | Postman evidence |
| S7 | OpenAPI documents, references, candidate output, known limitations |
| S8 | Swagger UI / Redoc discovery and its origin boundaries |
| S9, S19 | Several sources with the runtime: conflicts, policies, readiness gates and exceptions, attribution |
| S10 | `inspect`, saved fixtures, and manual contract rescue |
| S11 | Authentication schemes, credential gaps, reflected secrets |
| S12 | Safety limits: write methods, pacing, concurrency, size, timeouts, redirects, crawl scope |
| S13 | Broken configuration |
| S14 | Plugins: the Acme example, recoverable failures, fatal configuration errors |
| S15 | Unusual responses and a 200-operation site (time and peak memory recorded) |
| S16, S17 | Repeat-run determinism; command-line behaviour |
| S18 | `npm pack` installed into a clean project |

Not covered: Node 22 and Linux (only Windows/Node 24 here), browser-rendered documentation (a Phase 5 item),
plugin sandboxing (a known limitation), and real third-party sites.
