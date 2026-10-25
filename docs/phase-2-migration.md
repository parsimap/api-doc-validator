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
- [ ] Configuration validation and migration messages
- [ ] Configured sources
- [ ] HTML selectors and aliases
- [ ] Declarative profiles
- [ ] Explicit contract files
- [ ] Probe plans
- [ ] Extraction coverage and source maps
- [ ] Configured reconciliation policies
- [ ] Configured readiness gates
- [ ] `inspect` command
- [ ] Documentation
