# Phase 2 migration: configuration profiles and diagnostic usability

This document tracks the migration from the Phase 1 evidence foundation to the Phase 2 goals described in
[`ARCHITECTURE_AND_ROADMAP.md`](../ARCHITECTURE_AND_ROADMAP.md#phase-2-configuration-profiles-and-diagnostic-usability).
It records what Phase 1 already provides, what Phase 2 still needs, and the order in which the work lands.

## Phase 1 baseline

Phase 1 delivered the boundaries that Phase 2 configures:

| Capability | Phase 1 state | Phase 2 relevance |
|---|---|---|
| Provider and adapter registry | `DeterministicHandlerRegistry` with explicit, registered, built-in, and fallback tiers | Sources select providers/adapters by configuration |
| `html-semantic` adapter | Wraps `extractDocumentationPage`; splits `data-method`/`data-path` blocks | Selectors, aliases, and profiles parameterize it |
| Evidence ledger, claim groups, conflicts | Implemented and persisted | Policies resolve claim groups by subject |
| Planning and resolved projections | Implemented; resolution rules are code-only | Configured subject-sensitive policies join the rule set |
| Manual overrides | URL, `METHOD /path`, and path keys; URL rescue | Explicit contract files become a separate `manual/contract` source |
| `run-review.md` | Implemented | Kept; extended with coverage and probe-plan links |
| `release-readiness.json` | Implemented with fixed gates | Gates and approved exceptions become configurable |
| `discovery.json` | Extraction diagnostics per page | Adds per-source acquisition and adapter/profile selection |
| Configuration | Flat `docsRoot`/`postmanCollection`; unknown fields silently ignored | Validated, layered `sources[]` model with migration messages |

## Gap analysis

| Phase 2 feature | Gap before this migration |
|---|---|
| 1. Layered source configuration | No `sources` array; one documentation root and one optional Postman file; precedence undocumented |
| 2. Reusable site profiles | None; extraction assumes `main`/`body` and fixed heading/table vocabulary |
| 3. Selector and alias support | Hard-coded content root, headings, table-column aliases, code-block handling, and endpoint attributes; response tables are parsed as request parameters |
| 4. `inspect` command | None; diagnosing a page requires reading `discovery.json` or source code |
| 5. Explicit contract files | Only inline `manualOverrides`; no file-backed `manual/contract` source |
| 6. Configuration validation | No schema; typos and renamed fields are ignored silently |
| 7. Extraction coverage and source maps | Neither `extraction-coverage.json` nor `source-map.json` exists; provenance requires `debug/source.json` |
| 8. Review and planning artifacts | `run-review.md` exists; `probe-plan.json` does not; discovery lacks source/profile selection |
| 9. Reconciliation and readiness configuration | Policies and readiness gates are fixed in code |

## Implementation order

Each step lands as its own conventional commit with tests.

1. **Configuration validation and migration messages** — JSON-schema validation of configuration files before any
   network activity, unknown-field errors with suggestions, and explicit guidance for renamed fields.
2. **Configured sources** — a `sources[]` model with per-source provider settings, legacy-field synthesis,
   documented precedence (built-in defaults < profiles < configuration file < command line), configured source IDs as
   stable root descriptors, and lineage from page snapshots to their configured source.
3. **HTML selectors and aliases** — content root, endpoint containers, ignored regions, heading aliases, parameter
   and response table-column aliases, request/response example selectors, and method/path attributes. Response
   tables are no longer misclassified as request parameters.
4. **Declarative profiles** — built-in `generic`, `docusaurus`, `mkdocs-material`, and `gitbook` profiles backed by
   sanitized fixtures, user-defined profiles with `extends`, and generator detection for inspection.
5. **Explicit contract files** — a `manual/contract` provider validated against a published schema, contributing
   declared evidence under its own source identity and attaching to the intended documentation page.
6. **Probe plans** — `endpoints/<operation>/probe-plan.json` in every mode with selected, omitted, and blocked cases.
7. **Extraction coverage and source maps** — run-level `extraction-coverage.json` with concrete completeness
   dimensions and per-operation `source-map.json` linking contract facts to ledger evidence and rules.
8. **Configured reconciliation policies** — subject-pattern policies that prefer source IDs or modalities, validated
   separately from acquisition settings, never falling back to source order.
9. **Configured readiness gates** — enable/severity settings per gate and explicit, evidence-linked exceptions.
10. **`inspect` command** — read-only page diagnostics with actionable suggestions, an optional machine-readable
    report, and opt-in sanitized fixtures.
11. **Documentation** — README configuration, artifact, and inspection reference.

## Status

- [x] Gap analysis and plan
- [x] HTML selectors and aliases — `feat(extraction): support configurable HTML selectors and aliases`
- [x] Configuration validation and migration messages — `feat(config): validate configuration before acquisition`
- [x] Configured sources — `feat(config): register configured evidence sources`
- [x] Declarative profiles — `feat(profiles): ship declarative documentation profiles`
- [x] Explicit contract files — `feat(sources): load explicit contract files`
- [x] Probe plans — `feat(output): publish endpoint probe plans`
- [x] Extraction coverage and source maps — `feat(output): report extraction coverage and operation source maps`
- [x] Configured reconciliation policies — `feat(reconciliation): apply configured subject policies`
- [x] Configured readiness gates — `feat(output): evaluate configured readiness gates`
- [x] `inspect` command — `feat(cli): add read-only inspect command`
- [x] Documentation — README configuration, profile, contract, policy, readiness, inspection, and output reference

Selectors and aliases landed before configuration because the extractor had to honor settings before
configuration could supply them.

### Defects found and fixed along the way

Building fixtures and end-to-end runs for Phase 2 exposed Phase 1 defects, each fixed in its own commit:

- `fix(extraction): normalize defaults and example path templates` — "Default: 20." kept the period, and
  example-derived paths stayed percent-encoded (`%7Bid%7D`), which also mislocated path parameters.
- `fix(extraction): keep endpoint block attribute identity authoritative` — declared `data-method`/`data-path`
  identities lost to concrete request-example URLs.
- `fix(evidence): compare claim subjects in serialized form` — providers that omit an undefined optional
  subject field could not share claim groups with the HTML adapter.
- `fix(http): block percent-encoded unresolved placeholders` — `{{TOKEN}}` in a request example was encoded
  by URL materialization and escaped the unresolved-placeholder safety check.

### Schema version changes

| Schema | Before | After | Reason |
|---|---|---|---|
| Source descriptor / registry entries | 1.0.0 | 1.1.0 | Optional `label` |
| Release readiness | 1.0.0 | 1.1.0 | `excepted` outcome, gate configuration, unused exceptions |
| Probe plan, extraction coverage, source map, manual contract, inspection report | — | 1.0.0 | New artifacts |

Inventory gains optional `probePlan` and `sourceMap` artifact links; the manifest gains an optional
`extractionCoverage` reference. Existing artifact paths are unchanged.

### Review follow-up (PR #7)

The Phase 2 review found five issues; each is fixed with regression tests:

- `fix(cli): drive probe execution from reconciled planning contracts` — execution used unreconciled candidates,
  so configured policies did not affect probes; duplicate snapshots kept whichever candidate arrived first.
- `fix(reconciliation): materialize only selections the contract can express` — selected descriptions were not
  applied, and selections for subjects the contract cannot model were reported as resolved.
- `fix(output): keep missing runtime proof mandatory for readiness` — disabling `runtime-validation` or adding
  an exception could make an untested operation candidate-ready.
- `fix(config): keep source lineage resolvable under source selection` — `--source` could leave dangling
  lineage in `sources.json`; integrity checks now reject dangling lineage.
- `fix(cli): persist probe plans before sending requests` — plans were written after execution.

## Exit criteria

| Roadmap exit criterion | Evidence |
|---|---|
| At least three representative profiles backed by sanitized fixtures | `docusaurus`, `mkdocs-material`, `gitbook` (plus `generic`) in `test/fixtures/profiles/`; `test/profiles.test.ts` checks every shipped profile has fixtures and that fixtures reference only `example.test` hosts |
| `inspect` explains all common extraction failure classes covered by the test suite | `test/inspect.test.ts` requires a catalogued action for each failure class and snapshots the human-readable output |
| Explicit contract files complete an end-to-end dry run | `test/cli-end-to-end.test.ts` multi-source run attaches, rescues, and reports contract operations |
| Configuration precedence and schema are documented | `docs/configuration.md` "Configured sources" and "Configuration validation" |
| Extraction coverage, source maps, run review, and probe plans are generated and documented | End-to-end tests check references resolve, counts agree, and dry-run plans block every case; README "Output" |
| Inspection fixtures and debug files are sanitized and opt-in | `test/inspect.test.ts` checks fixtures appear only with `--save-fixtures`, contain no secrets or scripts, and are marked `unstable-debug` |
| Reconciliation policies and readiness gates are schema-validated, visible, and tested | `test/reconciliation-policies.test.ts`, `test/release-readiness.test.ts`, and the multi-source end-to-end run |

## Known limitations carried into Phase 3

- Built-in profiles are structural only; they do not add heading aliases, so they never upgrade completeness
  claims. Sites whose headings differ from the built-in vocabulary still need `html.headings` aliases.
- Contract projection facts without a subject-specific evidence item (request examples, behavioral statements)
  still cite all of the candidate's evidence, so their source-map entries are broad.
- Readiness exceptions are matched by operation and gate at run time; exceptions for operations that were not
  discovered are reported as unused rather than rejected during configuration.
