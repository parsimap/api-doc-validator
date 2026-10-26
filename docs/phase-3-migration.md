# Phase 3 migration: common machine-readable evidence providers

This document tracks the migration from the Phase 2 configuration and diagnostics work to the Phase 3 goals described
in [`ARCHITECTURE_AND_ROADMAP.md`](../ARCHITECTURE_AND_ROADMAP.md#phase-3-common-machine-readable-evidence-providers).
It records what Phase 2 already provides, what Phase 3 still needs, and the order in which the work lands.

## Phase 2 baseline

| Capability | Phase 2 state | Phase 3 relevance |
|---|---|---|
| Configured sources | `sources[]` with `documentation/html`, `collection/postman`, and `manual/contract` kinds | `openapi/document` joins as a kind; discovered specifications register as sources |
| Provider registry | `DeterministicHandlerRegistry` with HTML, Postman, and manual-contract providers | An OpenAPI provider registers as a built-in format provider |
| Contract-shaped candidates | Manual contracts produce operation candidates and attach to documentation pages | OpenAPI operations use the same association path, so OpenAPI-only projects need no HTML |
| Contract model | Parameters, response fields, examples, binary response, application status | Has no slot for operation metadata, request bodies, documented response variants, security, or servers |
| Postman | Already behind the provider interface; one source per configured collection | Needs proof that multiple collections and revisions stay distinct and conflict through claim groups |
| `openapi-input.json` | Evidence-enriched generator input with runtime response variants | Stays; the candidate OpenAPI package is a separate optional projection |
| Response variants | Embedded in `openapi-input.json` and `report.json`; no documented variants | Formalized as `response-catalog.json` with documented and observed variants kept apart |
| YAML | Not supported | Required for OpenAPI input and generated output |

## Gap analysis

| Phase 3 feature | Gap before this migration |
|---|---|
| 1. OpenAPI input adapter | No OpenAPI provider; the contract model cannot hold request bodies, response variants, security, servers, or operation metadata |
| 2. Reference resolution | No `$ref` handling at all |
| 3. Swagger UI discovery | Swagger UI pages are crawled as HTML and yield nothing |
| 4. Redoc discovery | Redoc pages are crawled as HTML; pre-rendered Redoc DOM could be scraped badly |
| 5. Discovered-source registration | No relation between a page and a specification it exposes |
| 6. Format support matrix | Not documented |
| 7. Collection provider | Implemented, but multi-collection identity and conflict behavior are untested |
| 8. Candidate OpenAPI package | Not implemented |
| 9. Response catalog | Not implemented as an artifact |

A latent defect also surfaced while planning: an operation with no request example and no `apiBaseUrl` made probe
planning throw instead of producing a blocked plan. OpenAPI-only dry runs hit this constantly.

## Design decisions

- **Imported specifications are declared evidence.** The OpenAPI provider emits `declared` evidence under its own
  source identity. It never outranks HTML, collections, or manual contracts; only explicit reconciliation policies
  select between disagreeing sources.
- **Pure providers, bounded acquisition.** Reading files, fetching URLs, and loading external `$ref` targets happen
  during acquisition under explicit limits. The provider maps an already loaded document set and does no I/O.
- **References keep provenance.** Resolved schemas carry an `x-source-ref` annotation for every reference they came
  through. Circular references stay as references and produce a diagnostic; nothing is flattened by invention.
- **Unsupported constructs are diagnosed.** `oneOf`, `anyOf`, `not`, conflicting `allOf` members, and other
  constructs the mapper cannot normalize produce structured diagnostics and reduce completeness.
- **Operation identity includes the server base path.** When every declared server shares one base path (for
  example `/v1`), operation paths include it, so identities match documentation that shows full request paths. The
  `openapi.pathPrefix` source setting overrides this.
- **Discovered specifications are related, distinct sources.** A Swagger UI or Redoc page is recorded as an HTML
  snapshot with `generated-from` lineage to the discovered specification, which carries `discovered-from` lineage back
  to the page. HTML extraction is skipped for such pages unless `openapiDiscovery.extractHtml` is set.
- **Generated OpenAPI is a candidate.** It is projected only from resolved contracts. Unresolved facts are left out and
  listed in `openapi/unresolved.json`; runtime-only observations never become documented requirements.

## Implementation order

Each step lands as its own conventional commit with tests.

1. **Blocked plans instead of crashes** — probe planning reports a blocked baseline when no request URL can be built.
2. **OpenAPI documents and references** — JSON/YAML parsing with safe defaults, version detection, local and
   external reference resolution with cycle detection, provenance, and explicit external-reference controls.
3. **Contract model extension** — operation metadata, request bodies, documented response variants, security
   requirements, servers, and richer parameter facts in the internal contract, the endpoint contract projection
   (schema 1.1.0), contract facts, candidate merging, and source maps.
4. **OpenAPI provider** — `openapi/document` sources (file or URL), OpenAPI 3.0 and 3.1 mapping into declared
   evidence and operation candidates, structured diagnostics, and fixture suites.
5. **Swagger UI and Redoc discovery** — static bootstrap detection, linked and embedded specifications, referenced
   initializer scripts and configuration URLs, ambiguity and client-only diagnostics, origin restrictions, lineage,
   and inspection output.
6. **Collection provider coverage** — multiple collections and revisions with distinct identities and claim-group
   conflicts.
7. **Response catalog** — per-operation `response-catalog.json` separating documented and observed variants.
8. **Candidate OpenAPI package** — optional `openapi/generated.yaml`, `openapi/provenance.json`, and
   `openapi/unresolved.json`, validated with an independent OpenAPI validator in tests.
9. **End-to-end coverage and documentation** — discovery-to-dry-run runs, README, format support matrix.

## Status

- [x] Gap analysis and plan
- [ ] Blocked plans instead of crashes
- [ ] OpenAPI documents and references
- [ ] Contract model extension
- [ ] OpenAPI provider
- [ ] Swagger UI and Redoc discovery
- [ ] Collection provider coverage
- [ ] Response catalog
- [ ] Candidate OpenAPI package
- [ ] End-to-end coverage and documentation
