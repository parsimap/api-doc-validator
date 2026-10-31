# Phase 1: Architecture, boundaries, and build-vs-buy

Part of the [code-quality assessment plan](quality-assessment-plan.md), tracked in #66. Measured on the integration branch at `ff63daa` (same source as `master` at `be964be`).

This phase assesses structure and decides what to change; it does not move code. Its output is the [ordered list of moves](#target-module-map-and-ordered-moves) at the end, which feeds the remediation roadmap.

## Summary

- **Modules don't import each other in a cycle, but folders do.** 21 of the 35 folder-level groups in `src` sit in one runtime dependency cycle, so the folders don't currently work as layers. Nine pairs of folders import each other, and three foundation modules import from higher layers.
- **A few misplaced modules cause most of the tangle.** `output/artifact-validation.ts` is imported from `configuration`, `sources` and `extension`. `types.ts` imports from `configuration`, `reconciliation`, `output` and `plugins`. `plugins` and `sources` depend on each other at runtime.
- **The pipeline can only be tested end to end through a child process.** `cli.ts` `main()` holds the whole run in 321 lines, and the only way to exercise it is to spawn the CLI.
- **Build-vs-buy:** keep three custom modules (`postman.ts`, `canonicalJson`, the concurrency helpers). Adopt `node:util` `parseArgs`. Consolidate onto the Ajv already in use. Pilot TypeBox on one artifact before deciding on the rest.
- **Correction to the plan:** `src/index.ts` is the plugin and extension API only; it exports nothing that runs a validation. The new `runValidation()` stays internal; making it public is a product decision outside this assessment.

## Module dependency graph and layering

`src` has 97 modules and 571 relative imports, 365 of them runtime (the rest are `import type`). For this analysis, each subfolder of `src` is one group and each root-level module is its own group.

- **Module level:** no runtime import cycles. Phase 0's `import/no-cycle` check now enforces this.
- **Folder level:** one strongly connected component of 21 groups, even counting runtime imports only. It contains all nine subfolders plus 12 root modules: `acceptance`, `contract-result`, `execution-safety`, `extract`, `html-sections`, `http`, `path-model`, `postman`, `probes`, `redact`, `util` and `value-normalization`. Outside it are the entry points and the root modules that only consume others (`cli`, `index`, `inspect`, `config`, `acquisition`, `crawl`, `assertions`, `compare`, `observe`, `report`, `output-model`, `request-parser`, `response-diff`), plus `types`, which joins the cycle only through type imports.

### Folders that import each other

| Pair | Forward (runtime / type) | Back (runtime / type) | The edges |
|---|---|---|---|
| `plugins` ↔ `extension` | 8 / 7 | 4 / 0 | plugins use the public extension model and validators; `extension/conformance.ts` runs the plugin classifier, diagnostics and probe code |
| `plugins` ↔ `sources` | 4 / 3 | 3 / 2 | `plugins/guard.ts`, `plugins/requests.ts` → `sources/configured`, `sources/registry`; `sources/default-registry.ts` → `plugins/registry`, `plugins/guard` |
| `openapi` ↔ `sources` | 4 / 3 | 1 / 2 | `openapi/acquire.ts` → `sources/providers/openapi-document`; that provider → `openapi/map` |
| `reconciliation` ↔ `contracts` | 4 / 2 | 0 / 2 | `reconciliation/planning.ts` → `contracts/project`, `contracts/validate`; contracts model imports planning types |
| `probes` ↔ `plugins` | 2 / 1 | 1 / 0 | `probes.ts` → `plugins/probes`, `plugins/diagnostics`; `plugins/requests.ts` → `probes.ts` (`defaultRequestMaterializer`) |
| `extension` ↔ `output` | 2 / 0 | 1 / 0 | `extension/conformance.ts` → `output/artifact-validation`, `artifact-schemas`; `output/plugins-artifact.ts` → `extension/version` |
| `configuration` ↔ `output` | 1 / 0 | 1 / 0 | `configuration/sources.ts` → `output/artifact-validation`; `output/release-readiness.ts` → `configuration/readiness` |
| `output` ↔ `sources` | 1 / 0 | 1 / 0 | `output/source-map.ts` → `sources/configured`; `sources/providers/manual-contract.ts` → `output/artifact-validation` |
| `configuration` ↔ `plugins` | 1 / 0 | 0 / 3 | `configuration/sources.ts` → `plugins/registry`; plugins import configuration types |

### Foundation modules that import upward

| Module | Imported by | Imports from higher layers |
|---|---|---|
| `types.ts` | 64 modules | 6 type-only imports: `configuration/model`, `configuration/authentication`, `reconciliation/configured`, `output/release-readiness`, `plugins/load`, `plugins/registry` (all for `ValidatorConfig`) |
| `redact.ts` | 13 modules | `configuration/authentication` at runtime, for `CREDENTIAL_FIELDS` |
| `util.ts` | 33 modules | `redact.ts` at runtime, because `writeJson` redacts while writing |

`output/artifact-validation.ts` is the clearest misplacement. It is a generic "validate against a published schema" helper, but it lives in `output`, so `configuration/sources.ts`, `sources/providers/manual-contract.ts`, `extension/conformance.ts`, `inspect.ts` and `report.ts` all reach into the output layer for it. It also builds its own Ajv instance, one of three with identical options (the others are in `configuration/schema.ts` and `plugins/load.ts`).

### Target layering

Each layer may import only from layers below it:

| Layer | Contents |
|---|---|
| 0. Core | JSON value types, pure `util` helpers, `path-model`, `value-normalization`, `evidence/identity`, one shared schema validator (Ajv), `redact` |
| 1. Models | contract, evidence, configuration and execution types; the public extension model (`extension/model.ts`, `define.ts`, `version.ts`) |
| 2. Configuration | loading, profiles, schema validation of the config file |
| 3. Sources and extraction | acquisition, crawl, `sources/*`, `openapi/*`, HTML extraction, Postman |
| 4. Evidence and reconciliation | ledger, claim groups, manual contracts and overrides, `reconciliation/*`, `contracts/*` |
| 5. Execution and evaluation | probes, HTTP, execution safety, acceptance, contract result, assertions, observation, response diff, comparison |
| 6. Output | artifacts, schemas, reports |
| 7. Run | `runValidation()`, `runInspection()`, and the wiring of plugins into each layer |
| 8. Entry points | `cli.ts`, `index.ts` |

`plugins` is the hard case. Today it both depends on and is depended on by `sources`, `probes` and `extension`. In the target, each layer declares the interface a plugin can fill (a source provider, a probe generator, a classifier) in its own folder or in the layer-1 extension model. `plugins/*` implements those interfaces, and the run layer wires them together. No lower layer imports `plugins` directly.

## Pipeline in `cli.ts` `main()`

`main()` (lines 163–502) runs every stage of a validation inline:

| Lines | Stage |
|---|---|
| 164–186 | Parse arguments, load config, warn about unresolved credentials, create the output directory |
| 187–193 | Acquire documentation (crawl or selected pages) |
| 194–280 | Extract from each source kind: HTML pages, manual contracts, OpenAPI, plugin sources, Postman. Five separate loops repeat the same three steps: extract, log, add to the ledger and the provider-result list. |
| 246–289 | Associate manual contracts, apply overrides, merge duplicates, first reconciliation pass (planning), write core artifacts |
| 291–380 | Build and write `discovery.json` inline, about 90 lines |
| 382–453 | For each operation: plan probes, execute, evaluate, compare, write the endpoint report and response catalog |
| 455–501 | Second reconciliation pass (resolved), OpenAPI candidate, run artifacts, package integrity check |

Problems:

- **Testable only through a child process.** `cli-end-to-end`, `redaction-end-to-end`, `openapi-end-to-end`, `example-plugin` and `config` spawn `dist/src/cli.js` from ten call sites to run a validation. Nothing in the run can be called directly from a test.
- **Domain logic sits in the entry point.** `applyAcceptancePolicy`, `executeCases`, `skippedExecution`, `enrichExecutionEvidence` and `mapLimit` are defined in `cli.ts`.
- **`discovery.json` is the odd artifact out.** The other artifacts are built in `output/`, and most are checked against a published schema when written. `discovery.json` is assembled by hand in `main()` and has no schema.
- **Hidden ordering.** The two reconciliation passes reassign `ledgerSnapshot`, `claimGroups` and `sourceConflicts` with `let`. Postman extraction has to come after the merge, because it matches against the merged operations, but nothing in the code says so.
- **Logging is wired to the console.** Progress lines are `console.log` calls throughout, so a library caller or a test can't capture or silence them.
- **The exit code reflects only exceptions.** A run whose every operation is blocked or failing still exits 0. The CLI has no run summary to decide from.

### Target

- `src/run/collect-evidence.ts`: acquisition plus a single loop over source kinds, with one handler per kind returning an extraction result. Postman stays as a second step after the merge, with its dependency on the merged operations named in the code.
- `src/run/plan-operations.ts`: manual contracts, overrides, merge, planning reconciliation, executable contracts.
- `src/run/execute-operations.ts`: the per-operation loop, plus the helpers now in `cli.ts`. `applyAcceptancePolicy` moves next to `acceptance.ts`.
- `src/run/finalize-run.ts`: runtime evidence, resolved reconciliation, OpenAPI candidate, run artifacts, integrity check.
- `src/output/discovery.ts`: a pure `buildDiscoveryArtifact()` plus its writer, like the other artifacts.
- `src/run/run-validation.ts`: `runValidation(config, { log })` calls the four stages in order and returns a run summary (endpoints, blocked, failed, output directory).
- `cli.ts` keeps argument parsing, help, the `inspect` dispatch, printing, and the exit code chosen from the run summary.

**Pin before moving:** add a characterization test that runs the CLI against the existing local fixture servers and compares the whole output package to a golden copy. It needs to normalize run IDs, timestamps and durations, extending the canonicalization already in `e2e-independent/determinism.mjs`. The same test must pass unchanged before and after the move.

## `types.ts` and the root modules

### Splitting `types.ts`

`types.ts` holds 58 exported types from at least seven domains, and 64 modules import it. Proposed homes, based on which areas use each type:

| Types | New home |
|---|---|
| `Scalar`, `JsonValue`, `OptionalScalar`, `OptionalJsonValue`, `ConfigValue`, `UnknownRecord`, `JsonRecord` | `core/json.ts` |
| `Evidence`, `Endpoint`, `ParameterContract`, `BodyContent`, `DocumentedResponse`, `SecurityRequirement`, `OperationMetadata`, `ResponseField`, `PathSegment`, `SemanticAssertion`, `ApplicationStatusPolicy`, `DocumentationContract`, `DocumentedResponseSample` | `contracts/documentation-contract.ts` |
| `RequestSettings`, `ProbeSettings`, `ValidatorConfig`, `ResolvedValidatorConfig`, `MaterializeConfig` | `configuration/model.ts` (this removes `types.ts`'s six upward imports) |
| `CliArgs` | `cli/args.ts` |
| `RequestInput`, `MaterializedRequest`, `ExecutionResponse`, `ValidationResult`, `EvaluatedAssertion`, `SemanticValidation`, `Execution`, `VerificationCase`, `ProbePlan`, `AcceptanceResult` | `execution/model.ts` |
| `ShapeField`, `ResponseShape`, `Finding`, `CompactFinding`, `EvidenceComparison`, `StructuralComparison`, `ResponseComparison`, `Decision`, `ResponseVariantModel` | `evaluation/model.ts` |
| `DocumentationPage`, `CrawlProgress`, `CrawlResult`, `SemanticToken` | `acquisition/model.ts` |
| `PostmanRequestEvidence`, `PostmanCollectionEvidence` | next to the Postman parser |
| `OpenApiInputModel`, `ReportModel`, `OutputModels`, `BuildOutputModelsInput`, `WriteEndpointReportInput`, `ReportEntry`, `ReportIndex` | `output/model.ts`, merged with today's `output-model.ts` types |

Nine of these types are part of the public API (`index.ts` re-exports them from `types.ts`). Keep `types.ts` as a re-export barrel while importers migrate, and point `index.ts` at the new homes. The public type names don't change, so this isn't a breaking change for plugin authors.

### Placing the root modules

25 modules sit directly in `src/`. Based on who imports each one:

| Module | Used by | Target |
|---|---|---|
| `extract.ts`, `html-sections.ts`, `request-parser.ts` | only the semantic-HTML adapter (and each other) | `sources/documentation-adapters/html/` |
| `postman.ts` | `cli`, `compare`, `inspect`, the Postman provider | `sources/providers/postman/` |
| `acquisition.ts`, `crawl.ts` | `cli`, `inspect` | `acquisition/` |
| `probes.ts`, `http.ts`, `execution-safety.ts` | `cli`, plugins, conformance, probe plan | `execution/` |
| `acceptance.ts`, `contract-result.ts`, `assertions.ts`, `observe.ts`, `response-diff.ts`, `compare.ts` | `cli`, plugins classifiers, output model | `evaluation/` |
| `report.ts`, `output-model.ts` | `cli` | `output/` |
| `config.ts` | `cli` | split: `parseArgs` and `HELP` to `cli/args.ts`, `loadConfig` to `configuration/load.ts` |
| `inspect.ts` | `cli` | `run/inspect.ts` |
| `util.ts` | 33 modules | `core/util.ts`, after moving the redacting `writeJson` out (it is why `util` depends on `redact`) |
| `path-model.ts`, `value-normalization.ts` | many layers | `core/` |
| `redact.ts` | 13 modules | `core/`, after `CREDENTIAL_FIELDS` moves out of `configuration/authentication.ts` |
| `types.ts` | 64 modules | split (above) |
| `cli.ts`, `index.ts` | entry points | stay |

## Build-vs-buy decisions

| Candidate | Decision | Why | Pin first |
|---|---|---|---|
| Hand-written JSON Schemas (`output/artifact-schemas.ts`, 28 published schemas, plus `configuration/schema.ts`), with TS interfaces kept separately | **Pilot TypeBox on one artifact, then decide.** Pilot on the probe plan (`output/probe-plan.ts`). | Each artifact is described twice today, once as a TS interface and once as a schema typed only as `Record<string, unknown>`. Artifacts are checked against their schemas when written, so drift on a tested path fails tests instead of shipping silently. That makes the gain compile-time agreement and less duplication, against a rewrite of about 1,800 lines of published schemas. `typebox` 1.x is MIT-licensed with no dependencies. | The pilot's generated schema equals today's published `probe-plan.schema.json` after canonicalizing key order, and `ProbePlanArtifact` becomes `Static<typeof schema>` with the builder unchanged. Go if both hold and the schema reads as clearly as today. |
| Three Ajv instances with identical options (config, artifacts, plugin config), plus hand-written structural checks in `evidence/validate.ts` and `contracts/validate.ts` that duplicate the published schemas | **Consolidate on the Ajv already in use.** One shared validator in the core layer; the public validators check structure against the published schema and keep their own referential checks (known evidence IDs). | Removes three copies of the setup and fixes the `output/artifact-validation.ts` layering problem. Today the hand-written and schema checks of the same object can disagree, and `evidence/validate.ts` has the lowest branch coverage in `src` (52.8%). | Existing validator tests, plus snapshots of the error messages: `validateEvidenceItem`, `validateSourceDescriptor` and `validateEndpointContract` are public API and their messages are user-facing. |
| CLI argument parsing (`config.ts` `parseArgs`, a hand-written `switch`) | **Adopt `node:util` `parseArgs`.** Low priority. | Built into Node, no new dependency. Adds `--flag=value` support and standard `--` handling. The current parser already suggests the closest flag for typos (#28); keep that by catching `ERR_PARSE_ARGS_UNKNOWN_OPTION`. | The argument tests in `test/config.test.ts`, plus snapshots of every error message. |
| Postman parsing (`postman.ts`, 215 lines) | **Keep.** | It uses a small subset of the format: collection-level variables, URL, query, headers, raw body, descriptions. The official `postman-collection` SDK brings 12 runtime dependencies, including `@faker-js/faker` and `lodash`, which is a lot of supply-chain surface for that subset. | — Record the supported subset in the docs: no folder-level variables, no auth inheritance. |
| `canonicalJson` and `stableId` (`evidence/identity.ts`) | **Keep; add RFC 8785 test vectors.** | For JSON values it already matches RFC 8785: numbers use ECMAScript serialization via `JSON.stringify`, and keys sort by UTF-16 code units. It is public API (`index.ts`, documented in `docs/extension-api.md`), so a swap would only add risk. | RFC 8785 test vectors. **Finding:** for non-JSON input it isn't canonical. A property whose value is `undefined` is written as `"b":undefined`, so `{a:1}` and `{a:1, b:undefined}` get different IDs, and every `Date` becomes `{}`, so all dates get the same ID. Decide whether to reject or normalize these; either changes IDs, so it needs a schema-version decision. |
| `mapLimit` (`cli.ts`) and the host limiter (`http.ts`) | **Keep.** | Both are small and tested (`mapLimit` is 13 lines). `p-limit` would save little. | — |

Kept custom on purpose, unchanged from the plan: `redact.ts` (finds secret values in every encoded form, which key-path redactors can't); the redirect and origin policy in `http.ts`; and code that already wraps a library (`$ref` resolution, HTML parsing, OpenAPI validation).

## Target module map and ordered moves

Each move is a separate pull request into the integration branch. Earlier moves make later ones safe or smaller.

| # | Move | Why this order | Acceptance check |
|---|---|---|---|
| 0 | Add a folder-level dependency ratchet: count the runtime imports that close a folder-level cycle, and fail if the count rises. | Stops the tangle from growing while the moves land. | CI fails on a new upward import; passes on the baseline. |
| 1 | Add the golden output-package characterization test. | Pins pipeline behavior before move 3. | Passes on the current code, and fails if one artifact field changes. |
| 2 | Core fixes: one shared Ajv validator in `core/` (replacing `output/artifact-validation.ts`); move `CREDENTIAL_FIELDS` below `redact`; split the redacting `writeJson` out of `util`. | Small changes that break the `configuration`↔`output`, `output`↔`sources` and `extension`↔`output` pairs and the foundation's upward imports. | Folder-cycle count drops; validator message snapshots unchanged. |
| 3 | Move the pipeline out of `main()` into `src/run/*` and `output/discovery.ts` (with a published schema); inject the logger; set the exit code from a run summary. | Needs move 1. | Golden package unchanged; `cli.ts` under 150 lines; the new stage functions are covered by direct (non-subprocess) tests. |
| 4 | Split `types.ts` behind a re-export barrel. | Independent of move 3, but simpler after it. | `public-api.test.ts` and the packed-consumer test pass; `types.ts` imports nothing above core. |
| 5 | Relocate the root modules into their folders, one pull request per target folder. | Mechanical once moves 2–4 have settled the boundaries. | No behavior change; no module left in `src/` except `cli.ts` and `index.ts`. |
| 6 | Invert the `plugins` dependencies: layers declare interfaces, `plugins` implements them, the run layer wires them. | The largest change; needs moves 3 and 5. | No folder-level cycle remains; the ratchet from move 0 is set to zero. |
| 7 | Build-vs-buy items: `node:util` `parseArgs`, the TypeBox pilot, RFC 8785 vectors for `canonicalJson`. | Independent; the Ajv consolidation already landed in move 2. | Per the table above. |

Phase 2's strict-null work goes faster after move 4, because most strict errors sit in types that move.
