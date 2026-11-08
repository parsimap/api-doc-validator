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
- **Operation identity includes the server base path.** Each operation uses its effective servers: its own, else its
  path item's, else the root list. When those servers share one base path (for example `/v1`), the operation path
  includes it, so identities and probe URLs match documentation that shows full request paths. Servers at different
  scopes can therefore give operations different prefixes. A server list whose entries declare different base paths
  leaves its operations unprefixed and reports `OPENAPI_AMBIGUOUS_SERVER_PATH`. The `openapi.pathPrefix` source
  setting overrides this for every operation.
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

### Reuse of existing tools

Generic problems use maintained libraries; project code covers only what is specific to the evidence model:

| Problem | Tool | Project code |
|---|---|---|
| YAML parsing | [`yaml`](https://eemeli.org/yaml/) core schema | Rejecting custom tags and duplicate keys |
| Loading external documents and resolving `$ref` pointers | [`@apidevtools/json-schema-ref-parser`](https://github.com/APIDevTools/json-schema-ref-parser) | A guard resolver that applies the reference policy, document limit, size bound, and redirect check |
| Validating imported and generated OpenAPI | [`@seriousme/openapi-schema-validator`](https://github.com/seriousme/openapi-schema-validator) | Turning violations into diagnostics |
| Reading Swagger UI and Redoc bootstrap scripts | [`acorn`](https://github.com/acornjs/acorn) and `acorn-walk` | Recognizing bootstrap calls and literal arguments |
| Writing the candidate specification | `yaml` | Projection, provenance, and unresolved catalogs |

Swagger 2.0 was first pointed at existing converters (such as `swagger2openapi`). It is now converted in `src/openapi/swagger2.ts` (#133), because a general converter cannot report where each converted construct came from, and evidence must point into the document the user configured. The supported subset is listed in [`openapi-support.md`](openapi-support.md#swagger-20-conversion).

## Status

- [x] Gap analysis and plan
- [x] Blocked plans instead of crashes — `fix(probes): block plans when no request URL can be built`
- [x] OpenAPI documents and references — `feat(openapi): parse specifications and resolve references safely`
- [x] Contract model extension — `feat(contracts): carry request bodies, response variants, and security`
- [x] OpenAPI provider — `feat(sources): import OpenAPI 3.0 and 3.1 documents as declared evidence`
- [x] Swagger UI and Redoc discovery — `feat(discovery): read specifications behind Swagger UI and Redoc pages`
- [x] Collection provider coverage — `test(sources): cover multiple collections as ordinary providers`
- [x] Response catalog — `feat(output): publish per-operation response catalogs`
- [x] Candidate OpenAPI package — `feat(output): generate an optional candidate OpenAPI package`
- [x] End-to-end coverage and documentation — `test(cli): discover a specification from documentation end to end`, README, [format support matrix](openapi-support.md)

### Schema version changes

| Schema | Before | After | Reason |
|---|---|---|---|
| Endpoint contract projection | 1.0.0 | 1.1.0 | Optional `metadata`, `requestBody`, `response.variants`, `security`, `servers`, parameter `format` and `nullable` |
| Inspection report | 1.0.0 | 1.1.0 | `specification` endpoint identity |
| Response catalog, OpenAPI provenance, OpenAPI unresolved | — | 1.0.0 | New artifacts |

Inventory gains an optional `responseCatalog` link; the manifest gains optional `openapiCandidate*` references and
`discovery.json` gains a `specifications` list. Existing artifact paths are unchanged. Configuration gains the
`openapi/document` source kind, per-source `openapi` and `openapiDiscovery` settings, and top-level `openapiOutput`.

## Exit criteria

| Roadmap exit criterion | Evidence |
|---|---|
| OpenAPI 3.0 and 3.1 fixture suites pass | `test/openapi-provider.test.ts` maps the same API from `catalog-3.0.yaml` and `catalog-3.1.json`; both fixtures pass the independent validator |
| Swagger UI and Redoc discovery work for documented supported patterns | `test/openapi-discovery.test.ts` covers inline, initializer-script, embedded, `configUrl`, `spec-url`, `Redoc.init`, and bundled-state fixtures, ambiguity, cross-origin, and client-only cases; `test/openapi-end-to-end.test.ts` discovers and runs a specification from a crawl |
| External references have explicit safety controls | `test/openapi-references.test.ts` covers `same-location`, `none`, `allow-list`, document limits, redirects, and remote-to-local refusal |
| Unsupported OpenAPI constructs produce structured diagnostics | Composition, keyword, version, syntax, schema-violation, undeclared-parameter, and webhook diagnostics are asserted in the reference and provider suites |
| The documentation contains an accurate feature-support matrix | [docs/openapi-support.md](openapi-support.md) |
| Generated OpenAPI, provenance, unresolved decisions, and response catalogs pass schema and reference-integrity tests | `test/openapi-candidate.test.ts` (independent validation, provenance coverage, unresolved conflicts, runtime-only observations, round trip), `test/response-catalog.test.ts`, and package integrity in both end-to-end suites |

## Known limitations carried into Phase 4

- Body parameters extracted from HTML (`location: body`) are not projected into generated request bodies; they are
  listed in `openapi/unresolved.json`.
- `oauth2` and `openIdConnect` schemes keep their names, types, and scopes, but their flows are not normalized, so the
  generated specification omits them and lists them as unresolved.
- Parameter-level `minLength`, `maxLength`, and `pattern` are not imported as facts.
- Discovery reads only literal bootstrap values; pages that compute the specification URL in the browser need an
  explicit `openapi/document` source. Browser-backed rendering remains a Phase 5 item.
- `openapi-input.json` still carries the legacy `authorityOrder` field, which ranks documentation above Postman.
  Reconciliation never uses it, but generator authors should ignore it; removing it needs a schema version change.
