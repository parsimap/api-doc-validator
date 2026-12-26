# API Documentation Validator: Architecture and Public Roadmap

## Purpose of this document

This document describes the project as it exists today and proposes a five-phase plan for turning it into a public, reusable API documentation validator.

The intended public promise is deliberately narrower than “understand every API documentation website automatically”:

> The validator works out of the box for common documentation formats, produces transparent partial results for unfamiliar formats, and provides stable configuration and extension points for project-specific behavior.

The project should remain conservative. When documentation cannot be interpreted reliably, the validator should report incomplete or unavailable evidence instead of fabricating a contract.

Its central reconciliation principle is:

> Any number of versioned evidence sources may contribute declared claims, observations, human decisions, and derived conclusions. No source is assumed to be universally authoritative, and every resolved contract fact must retain its provenance and resolution basis.

Documentation versions, Postman collections, OpenAPI descriptions, runtime environments, traffic captures, tests, SDK definitions, explicit contract fragments, and organization-specific systems are examples of evidence sources—not hard-coded architectural roles.

---

## Current project architecture

### End-to-end flow

```text
CLI arguments + configuration + environment variables
                         |
                         v
             Documentation acquisition
            (selected pages or site crawl)
                         |
                         v
                HTML extraction
     (endpoint, parameters, examples, responses)
                         |
                         v
             Normalized endpoint contract
                         |
             +-----------+-----------+
             |                       |
             v                       v
       Postman evidence        Manual overrides
             |                       |
             +-----------+-----------+
                         |
                         v
             Request and probe planning
                         |
                         v
                 Runtime execution
                         |
                         v
        Acceptance and contract evaluation
                         |
                         v
       Observation, structural diff, assertions
                         |
                         v
             Cross-source comparison
                         |
                         v
       JSON evidence + compact reports + review
```

### Layer 1: command-line interface and configuration

Primary modules:

- `src/cli.ts`
- `src/config.ts`
- `validator.config.example.json`

The CLI is the orchestration entry point. It parses command-line arguments, loads configuration, prepares the output directory, selects documentation pages, invokes extraction, generates probes, runs requests, evaluates responses, and writes reports.

Configuration currently supports:

- Documentation root URL and API base URL.
- Selected documentation pages or full-site crawling.
- Output location.
- Page limits and URL allow/deny filters.
- Request timeout, retry, concurrency, pacing, response-size, and user-agent settings.
- Dry-run mode.
- Protection against write-oriented HTTP methods unless explicitly enabled.
- Probe-family switches and per-endpoint probe limits.
- Query-parameter and header authentication values.
- Application-level success and failure status vocabularies.
- Manual contract overrides.
- An optional Postman collection.

Configuration values may contain environment-variable placeholders. A `.env` file can provide local secrets without committing them to the repository. Empty or unresolved authentication values are removed before execution.

Current limitation: documentation-format behavior is mostly compiled into the extractor. Structural HTML differences cannot yet be expressed cleanly through configuration.

### Layer 2: documentation acquisition and crawling

Primary module:

- `src/crawl.ts`

This layer retrieves documentation HTML in one of two modes:

1. **Selected-page mode** fetches only explicitly configured pages.
2. **Site-crawl mode** begins at the documentation root and follows eligible same-root links until the queue is empty or the configured page limit is reached.

The crawler:

- Resolves relative links.
- Removes URL fragments before deduplication.
- Rejects links outside the configured documentation root.
- Applies allow and deny patterns.
- Skips common asset and download extensions.
- Follows HTTP redirects.
- Enforces a fetch timeout.
- Records fetch failures and crawl truncation.
- Accepts HTML based on the response content type or recognizable HTML content.

Current limitations:

- It processes the server-returned HTML only; it does not execute browser JavaScript.
- It discovers pages through ordinary anchor links only.
- Authentication for protected documentation pages is not a dedicated feature.
- It cannot directly observe content revealed only after tab clicks, client-side routing, or asynchronous rendering.

### Layer 3: documentation extraction

Primary modules:

- `src/extract.ts`
- `src/request-parser.ts`

The extractor converts one fetched HTML page into a candidate normalized contract. It uses Cheerio for static DOM parsing and combines several evidence strategies:

- Page title extraction from the first `h1`, then `title`, then the page URL.
- Main-content extraction from `main`, falling back to `body`.
- Endpoint discovery from inline URL templates, executable request examples, or `METHOD /path` text.
- Request example parsing from cURL, `METHOD URL`, or bare URL code blocks.
- JSON response-example parsing from code blocks.
- Parameter extraction from recognizable tables.
- Parameter extraction from request, required-parameter, and optional-parameter sections.
- Response-field extraction from response-structure or response-schema sections.
- Binary response recognition for explicitly documented blob/binary responses.
- Authentication-related statement collection.
- Application-status literal collection.
- Behavioral-statement and referenced-URL collection.

The extractor records evidence provenance and assigns source-completeness states for parameters, responses, and machine-readable semantics.

Current structural assumptions include:

- A page generally represents one endpoint.
- Useful content appears in static `main` or `body` HTML.
- Request/response concepts are represented by recognizable headings.
- Parameters use recognizable table columns or adjacent inline-code tokens.
- Request examples resemble cURL, a direct HTTP method and URL, or a bare URL.
- Response hierarchy is expressed through explicit paths or nested list structure.

If an endpoint cannot be discovered, or no supporting parameter/request/response evidence exists, the page is not treated as an endpoint page.

### Layer 4: semantic normalization and canonical paths

Primary modules:

- `src/value-normalization.ts`
- `src/html-sections.ts`
- `src/path-model.ts`

This layer converts loosely documented values into consistent machine-readable representations. `src/value-normalization.ts` holds the source-neutral value helpers (digits, type expressions, examples, defaults, enums, and bounds) shared by HTML extraction, OpenAPI mapping, manual contracts, overrides, and output. `src/html-sections.ts` parses HTML semantic-token sections into parameters, response fields, and assertions, and only the HTML extractor imports it.

It normalizes:

- Boolean, integer, number, string, object, and array type expressions.
- Documented examples, defaults, enum values, and numeric bounds.
- Persian and Arabic digits.
- Quoted and unquoted union types.
- Nested array item types.
- Canonical response paths.
- The distinction between array containers and array items.

Response-field hierarchy is intentionally conservative. A path is accepted when it is explicitly documented or supported by DOM/list hierarchy. Field order alone is not used to invent a parent. Unresolved paths remain unresolved and carry an explicit confidence state.

This layer also derives a small set of generic semantic assertions when documentation is sufficiently explicit, such as a boolean request parameter controlling whether a response field is present.

### Layer 5: manual overrides and application-status policy

Primary orchestration:

- `src/cli.ts`

After initial extraction, configured manual overrides can be merged into a contract by:

- Documentation URL.
- Canonical `METHOD /path` identity.
- Endpoint path.

Documented values introduced by an override are normalized before use.

The configured application-status vocabulary can be applied when the contract already exposes a matching status field or status criterion. The policy classifies values into known success, known failure, or unknown status without silently treating unknown values as success.

Current limitation: endpoint pages are filtered before manual overrides are applied. Therefore, an override cannot currently rescue a page that the extractor failed to recognize as an endpoint.

### Layer 6: Postman evidence

Primary module:

- `src/postman.ts`

An optional Postman collection can provide an additional current evidence source. The project flattens collection requests and matches them to extracted documentation operations using HTTP method plus normalized path identity.

Matching supports:

- Different hosts.
- Query-string differences.
- Trailing-slash differences.
- Postman variables.
- One-segment wildcards for unresolved path variables.
- Concrete requests matched against documented path templates.

Postman parameter names, example values, and explicitly described value lists become supporting evidence. Conflicts with the documentation are reported rather than automatically resolved in favor of Postman.

### Layer 7: request materialization and probe planning

Primary modules:

- `src/http.ts`
- `src/probes.ts`

The request materializer converts a documented request or endpoint template into an executable HTTP request. It:

- Resolves relative request paths against the API base URL.
- Rewrites documentation-origin URLs to the configured API origin when appropriate.
- Adds configured authentication query parameters and headers.
- Replaces recognizable credential placeholders.
- Applies a default JSON `Accept` header and configured user agent.

The probe planner selects the first documented example as the preferred baseline. When an example is unavailable, it tries to construct a baseline from the endpoint path and documented parameter examples, defaults, or allowed values.

Generic probes are generated from documented evidence only:

- Optional-parameter omission.
- Required-parameter omission.
- Boolean alternatives.
- Documented enum values.
- Deterministic invalid enum values.
- Documented minimum and maximum values.

Probe selection is bounded and distributed fairly across probe families. The project does not perform broad fuzzing or generate arbitrary high-volume combinations.

Current limitations:

- Request construction is strongest for path and query parameters.
- Body schemas, multipart forms, cookies, API-specific array serialization, GraphQL, and signed requests do not yet have dedicated strategies.
- A reproducible baseline cannot always be generated from incomplete documentation.

### Layer 8: HTTP execution, safety, and redaction

Primary modules:

- `src/http.ts`
- `src/redact.ts`
- `src/util.ts`

The executor provides:

- Per-host pacing.
- Bounded concurrency.
- Timeouts and retries.
- Response-size limits.
- JSON parsing when possible.
- Selected response headers.
- Attempt history and completion timestamps.

Execution is skipped when:

- Dry-run mode is enabled.
- Required credentials or environment placeholders remain unresolved.
- The method is considered write-oriented and write methods are not explicitly allowed.

Redaction is applied to URLs, headers, nested objects, request bodies, evidence artifacts, and serialized text. Configured secrets and commonly sensitive key names are protected at the shared serialization boundary.

### Layer 9: execution and acceptance evaluation

Primary module:

- `src/contract-result.ts`

Each execution is evaluated across independent dimensions instead of being reduced immediately to a single boolean.

The evaluator records:

- Whether execution completed.
- HTTP status.
- Whether JSON parsing succeeded when relevant.
- Application-level acceptance or rejection.
- Whether the observed acceptance matches the probe expectation.
- Basic documented response-contract checks.
- Binary content-type and non-empty-body checks where applicable.

The overall result vocabulary is:

- `pass`
- `fail`
- `indeterminate`
- `execution-error`

An unknown application-status literal produces an indeterminate result rather than a false success.

### Layer 10: runtime observation, response diffing, and assertions

Primary modules:

- `src/observe.ts`
- `src/response-diff.ts`
- `src/assertions.ts`

Accepted JSON responses are converted into canonical shape observations containing paths, types, array cardinalities, and compact scalar evidence.

Each accepted probe can be compared with the accepted documented-example baseline. Structural comparison records:

- Added paths.
- Removed paths.
- Type changes.
- Array-length changes.
- Changed scalar-value paths.

These differences are observations, not domain-level conclusions. The validator does not claim that a changed response is incorrect merely because it differs structurally from the baseline.

Machine-readable semantic assertions are evaluated only when their request condition applies and the response has already been classified as accepted. Assertion operations include field presence, field absence, equality, inequality, type membership, value membership, and array-length constraints.

### Layer 11: cross-source comparison and findings

Primary module:

- `src/compare.ts`

This layer compares documentation, Postman, and runtime evidence. It creates structured findings, unknowns, conflicts, and decisions without treating any single source as unquestionable truth.

Examples include:

- Parameters present in Postman but missing from documentation.
- Documented enum values that disagree with Postman examples.
- Runtime-required parameters documented as optional.
- Observed response fields missing from a complete documented response schema.
- Documented versus observed type differences.

Completeness gates prevent strong findings when the source documentation was only partially extracted. For example, undocumented-output findings are suppressed when the documented response schema is incomplete.

### Layer 12: output projection and reporting

Primary modules:

- `src/output-model.ts`
- `src/report.ts`

The project writes a discovery summary and an endpoint-specific package containing:

- A normalized `openapi-input.json` intended for downstream OpenAPI generation.
- A compact `report.json` diagnostic summary.
- A human-readable `review.md`.
- Raw combined evidence artifacts for individual executions.
- Debug extraction provenance.
- A top-level index.

The output model intentionally separates compact machine-readable summaries from potentially large raw payloads. It includes response variants, response deviations, documented and observed status values, decisions, findings, source conflicts, evidence references, and conservative field-presence classifications.

The currently generated artifact set is:

| Artifact | Current role | Best current consumer |
|---|---|---|
| `index.json` | Run metadata, crawl state, endpoint inventory, counts, and links to endpoint artifacts | Automation and run-level triage |
| `discovery.json` | Crawl statistics, failures, endpoint pages, duplicates, and non-endpoint counts | Crawl and extraction diagnostics |
| `openapi-input.json` | Compact evidence-enriched input for downstream OpenAPI generation | OpenAPI tooling and bounded AI processing |
| `report.json` | Compact endpoint diagnostic result without full response payloads | Automated review, dashboards, and AI analysis |
| `review.md` | Readable endpoint contract, execution summary, findings, conflicts, decisions, and evidence guidance | Human review |
| `evidence/<execution-id>.json` | Detailed request, response, validation, observations, structural comparison, and semantic results | On-demand forensic review |
| `debug/source.json` | Extractor provenance and parser-oriented source details | Extractor development and debugging |

These files are useful, but their public roles are not yet formalized completely. Only some important fields are described in [Output](docs/output.md); complete schemas, consumer guidance, compatibility guarantees, and full linked examples are not yet published. The roadmap therefore treats outputs as versioned product interfaces rather than incidental files written by the CLI.

### Layer 13: orchestration

Primary module:

- `src/cli.ts`

The CLI currently owns the complete workflow:

1. Load configuration.
2. Fetch or crawl documentation.
3. Extract endpoint contracts.
4. Apply overrides and status policy.
5. Deduplicate operations.
6. Load and match Postman evidence.
7. Generate a bounded probe plan.
8. Execute or skip requests according to safety policy.
9. Evaluate each execution.
10. Compare accepted responses with the baseline.
11. Run semantic assertions.
12. Aggregate observed and documented shapes.
13. Compare all evidence sources.
14. Write endpoint reports and the top-level index.

This direct orchestration is understandable for the current project size, but the extraction, extension, and plugin boundaries need to become explicit before the project can offer a stable public API.

---

## Current strengths to preserve

- Conservative interpretation of incomplete documentation.
- Strong separation between normalized contracts and runtime validation.
- Bounded, deterministic, documentation-derived probes.
- Explicit execution, acceptance, expectation, and contract states.
- Evidence provenance and compact raw-evidence references.
- Canonical response paths with correct array container/item distinction.
- Safety defaults that block unresolved credentials and write-oriented requests.
- Redaction at shared output boundaries.
- Source conflicts reported for human review rather than silently resolved.
- A broad automated test suite covering core normalization, execution, comparison, reporting, and safety behavior.

## Current public-use limitations

These are the limits of the current release (Phases 1–4 delivered). Each phase guide's **Known limitations** section
is the detailed, authoritative list; this summary should change whenever one of those does.

- Client-rendered documentation is not supported. Static HTML that looks client-rendered is reported as
  `STATIC_HTML_LIKELY_INCOMPLETE`; browser-backed rendering is a Phase 5 item.
- HTML extraction is heuristic. On unfamiliar sites, parameter and response tables may need `html.tableColumns`,
  `html.responseTableColumns`, or `html.headings` aliases, and built-in profiles are structural only
  ([Phase 2 limitations](docs/phase-2-migration.md#known-limitations-carried-into-phase-3)).
- Request generation does not yet cover body-oriented or stateful APIs: HTML body parameters are not projected into
  request bodies, and request-body serialization strategies and stateful authentication beyond token acquisition remain
  Phase 5 items ([Phase 3](docs/phase-3-migration.md#known-limitations-carried-into-phase-4),
  [Phase 4](docs/phase-4-migration.md#known-limitations-carried-into-phase-5) limitations).
- OpenAPI import omits `oauth2`/`openIdConnect` flows and parameter-level `minLength`, `maxLength`, and `pattern`.
- Plugins run in the validator's process and are referenced by file path. Request builders are synchronous and stay on
  the `apiBaseUrl` origin, and one acceptance classifier applies per run.
- `index.json` is still written as a compatibility index during the migration period; new consumers should start from
  `manifest.json` and `inventory.json`.

Earlier versions of this list also named limitations that have since been delivered:

- Documentation adapters are formal: built-in HTML extraction is the `builtin/html-semantic` adapter, and
  `html.endpointSelector` with method/path attributes yields several operations from one page.
- Documentation structure is configurable through site profiles and `html` settings, including example selectors.
- `manual/contract` sources rescue a page named by `documentationUrl` that no adapter recognized.
- Normalized contracts and every core artifact have published versioned schemas, written to each run's `schemas/`
  directory, with a catalog and stability guidance in [Output](docs/output.md).
- A supported extension API with reusable conformance helpers is documented in
  [docs/extension-api.md](docs/extension-api.md).
- The read-only `inspect` command explains why a page was or was not recognized.
- `manifest.json` and `inventory.json` separate run and inventory responsibilities, and `source-map.json` carries
  stable fact-level provenance apart from the unstable `debug/source.json`.

---

## Planned generalized evidence model

The target architecture must not hard-code a fixed set such as “old documentation, new documentation, Postman, and runtime.” A caller may provide any number of sources, including multiple versions or environments of the same source kind.

### Source descriptors and snapshots

Every input is registered as an immutable source snapshot with:

- Stable source ID and human-readable label.
- Extensible namespaced kind such as `documentation/html`, `documentation/openapi`, `collection/postman`, `runtime/http`, `traffic/har`, `tests/contract`, `sdk/typescript`, `manual/contract`, or `custom/<provider>`.
- Evidence role or capabilities rather than product-specific core behavior.
- URI or local origin where appropriate.
- Revision/release label.
- Capture time and content hash.
- Provider name and version.
- Environment and scope metadata where applicable.
- Relationships such as `supersedes`, `derived-from`, `forked-from`, `same-release-as`, `generated-from`, or `valid-for-environment`.

Source kinds are extensible. The core should not require releases to add a new enum member merely because a new provider exists.

### Evidence modalities

All providers produce strict normalized evidence items. Each item has a stable ID, source reference, normalized subject, value, provenance, scope, and one modality:

- **Declared**: a source states that a contract fact is intended or documented.
- **Observed**: behavior was observed under specific request, environment, time, and execution conditions.
- **Decided**: a human explicitly resolved, rejected, or qualified competing evidence.
- **Derived**: the system reached a conclusion using a named deterministic rule and referenced input evidence.

Runtime observations are not timeless declarations of intended behavior. Human decisions are not rewritten as if they came from documentation. Derived conclusions must always identify their rule and inputs.

### Stable subjects and claim groups

Evidence is grouped by normalized subject rather than compared through every possible source pair. A subject might identify:

```text
operations.GET /route.parameters.alternatives.allowedValues
operations.GET /route.responses.200.fields.routes[].type
operations.GET /route.authentication.requirement
```

All evidence about a subject forms a claim group. Conflict detection, support classification, and reconciliation operate on the group regardless of how many sources contributed. This avoids pairwise-comparison growth and allows new provider kinds without changing reconciliation logic.

### Evidence-provider interface

The generalized provider boundary is:

```ts
interface EvidenceProvider {
  name: string;
  canHandle(input: EvidenceSourceInput): boolean | Confidence;
  collect(
    input: EvidenceSourceInput,
    context: EvidenceProviderContext
  ): Promise<EvidenceCollectionResult>;
}

interface EvidenceCollectionResult {
  source: SourceDescriptor;
  evidence: EvidenceItem[];
  diagnostics: Diagnostic[];
}
```

HTML documentation, OpenAPI, Postman, explicit contracts, runtime execution, and future plugins are built-in or third-party providers. Documentation adapters may remain as convenient specialized helpers, but their output must enter the same evidence model.

### Explicit reconciliation policy

There is no universal ordering such as runtime over documentation or documentation over Postman. Evidence strength depends on the subject:

- Runtime may demonstrate that a value was accepted in one environment and time, but not that it is intended or universally supported.
- Current editorial documentation may be the best source for descriptions, but not necessarily for verified requiredness.
- A negative runtime probe may support requiredness, but environment behavior can still drift.
- Deprecation intent normally requires an explicit declaration or human decision.

Reconciliation policy may prefer sources, modalities, or evidence combinations for specific subject patterns. Any selected value must retain conflicting claims, the applied policy/rule, and the evidence supporting the selection. A recommendation is not a silent resolution.

### Two-stage contract projection

Runtime validation creates a dependency cycle: executable requests need a contract-like plan, while runtime observations also help resolve the final contract. The target pipeline therefore uses two projections:

1. **Planning contract**: a conservative executable projection from available declared evidence and approved configuration. It retains ambiguity and exists only to support safe request planning.
2. **Resolved candidate contract**: a post-observation projection incorporating declared evidence, observations, explicit reconciliation policy, and human decisions.

Neither projection destroys the underlying evidence ledger. The resolved candidate is still a candidate until publication/readiness gates are satisfied.

### Publication and release readiness

The system should evaluate configurable readiness gates separately from endpoint validation results. Example gates include:

- No unresolved high-severity conflicts.
- Reproducible baseline or approved exception for every published operation.
- Authentication verified or explicitly marked unverified.
- Requiredness supported by policy-approved evidence or a human decision.
- Response extraction meets configured completeness requirements.
- Application success/error classification is known or explicitly unresolved.
- Every generated OpenAPI requirement has provenance.
- Pending decisions are resolved or accepted as documented limitations.

Readiness outcomes should use a vocabulary such as `candidate-ready`, `review-required`, and `blocked`, rather than treating a successful validator execution as publication approval.

---

## Planned output artifact model

The output package is a public interface. Its structure must make it clear where a user starts, which files are stable, which files are detailed evidence, and which files are optional views.

### Artifact reference hierarchy

```text
manifest
  -> source registry and evidence ledger
      -> claim groups, conflicts, and decisions
          -> planning and resolved candidate contracts
              -> endpoint reports and publication projections
                  -> evidence index
                      -> individual execution evidence
```

Higher-level conclusions must reference lower-level evidence. Large payloads should not be copied into every summary.

### Core artifacts generated by default

```text
validation-output/
|-- manifest.json
|-- sources.json
|-- evidence-ledger.json
|-- claim-groups.json
|-- source-conflicts.json
|-- inventory.json
|-- discovery.json
|-- extraction-coverage.json
|-- findings.json
|-- decisions.json
|-- release-readiness.json
|-- run-review.md
|-- index.json                         compatibility artifact during migration
`-- endpoints/
    `-- <operation>/
        |-- planning-contract.json
        |-- resolved-contract.json
        |-- openapi-input.json
        |-- report.json
        |-- review.md
        |-- probe-plan.json
        |-- response-catalog.json
        |-- source-map.json
        `-- evidence/
            |-- index.json
            `-- <execution-id>.json
```

#### `manifest.json`

The canonical entry point for a run. It should contain tool and schema versions, run identity, timestamps, sanitized configuration context, execution mode, selected providers/adapters and profiles, run status, statistics, warnings, and references or hashes for other artifacts.

#### `sources.json`

The registry of immutable source snapshots, including source IDs, kinds, labels, revisions, hashes, capture times, providers, environments/scopes, and lineage relationships. Multiple versions or environments of the same source kind remain distinct entries.

#### `evidence-ledger.json`

The canonical collection of normalized declared, observed, decided, and derived evidence items. Each item references a source, stable subject, provenance, scope, and—when derived—the rule and input evidence that produced it.

#### `claim-groups.json`

Evidence grouped by normalized subject. It shows agreements, disagreements, supporting observations, unresolved ambiguity, and any selected value without requiring pairwise source reports.

#### `source-conflicts.json`

The focused catalog of incompatible evidence within claim groups. Conflicts retain every contributing source and are not erased when a reconciliation policy recommends or selects a value.

#### `inventory.json`

A concise catalog of operations with method, path, title, contributing source references, validation result, evidence completeness, finding counts, pending-decision counts, readiness state, and references to endpoint artifacts.

#### `discovery.json`

The source-acquisition and discovery record. For HTML it should identify fetched and failed pages, redirects, exclusions, recognized endpoint pages, duplicates, adapter/profile selection, ambiguities, unsupported pages, and crawl truncation. Other provider kinds may contribute equivalent acquisition diagnostics.

#### `extraction-coverage.json`

A run-level account of what providers could and could not normalize: parameter completeness, response completeness, missing examples, unresolved paths, unsupported structures, untested claims, source coverage, and operations needing configuration or a provider. It should report concrete evidence coverage rather than reduce quality to an opaque score.

#### `findings.json`

A normalized run-level catalog of actionable findings with stable IDs, operation references, categories, severities, summaries, documented and observed evidence, status, and evidence references.

#### `decisions.json`

A normalized queue of questions requiring human judgment. Each decision should include a stable ID, reason, alternatives, evidence references, status, resolution, resolver, and the effect of a resolution on projected artifacts.

#### `release-readiness.json`

A separate evaluation of whether the resolved candidate is ready for publication. It records configured gates, outcomes such as `candidate-ready`, `review-required`, or `blocked`, unresolved exceptions, and the evidence or decisions needed to advance.

#### `run-review.md`

The human starting point for a run: overall status, endpoint counts, failures and indeterminate results, extraction gaps, high-severity findings, pending decisions, and links to endpoint reviews.

#### `planning-contract.json`

The conservative pre-execution projection used to construct safe requests and probes. It is derived primarily from declared evidence and approved configuration, retains ambiguity, and never replaces the evidence ledger.

#### `resolved-contract.json`

The post-observation candidate projection produced from declared evidence, observations, explicit reconciliation policy, and human decisions. Every resolved fact retains its evidence and resolution basis. This artifact is not automatically publication-ready.

#### `openapi-input.json`

The compact evidence-enriched projection used for OpenAPI generation. It is derived from the resolved candidate contract, response variants, findings, decisions, readiness state, and evidence references. It is not itself an OpenAPI document.

#### `report.json`

The canonical compact endpoint validation result for automation. It should describe completeness, probe and execution results, findings, conflicts, unknowns, decisions, observations, and evidence references without embedding large response payloads.

#### `review.md`

The human-readable endpoint review: documented contract, response fields, response variants, execution summary, verified behavior, structural observations, findings, conflicts, decisions, and instructions for retrieving evidence.

#### `probe-plan.json`

The pre-execution plan, available in dry-run mode. It should list the baseline, planned probes, parameter/value changes, expectations, supporting evidence, safety classifications, omitted probes, blocked requests, and selection counts.

#### `response-catalog.json`

A consolidated view of documented and observed response variants by HTTP status, application status, media type, acceptance class, schema, conditional fields, compact examples, and evidence references.

#### `source-map.json`

A stable mapping from planning/resolved contract facts and output projections to evidence-ledger items, source locations, providers, modalities, and resolution rules. This is a supported provenance interface; provider-specific debug files remain unstable.

#### `evidence/index.json`

A searchable list of executions with probe family, result, status, acceptance, latency, payload kind, structural or semantic observations, and path to detailed evidence.

#### `evidence/<execution-id>.json`

The detailed sanitized record for one execution: probe source and expectation, materialized request, attempts, response, validation, observations, structural comparison, and semantic results.

### Optional derived artifacts

Optional reporters or commands may generate:

```text
endpoints/
`-- <operation>/
    |-- reproduce.md
    `-- review-context.json

openapi/
|-- generated.yaml
|-- provenance.json
`-- unresolved.json

integrations/
|-- results.sarif
|-- results.junit.xml
`-- ci-summary.md

changes/
|-- changes.json
`-- changes.md

dashboard/
`-- index.html

debug/
|-- extraction.json
|-- source.html
`-- profile-suggestion.json
```

- Generated OpenAPI is a candidate specification, not automatic truth. Its provenance and unresolved decisions remain separate.
- SARIF, JUnit, and CI summaries are projections of canonical results, not independent sources of truth.
- Change reports exist only when a compatible baseline run is supplied and distinguish source drift, provider/configuration changes, runtime drift, and decision changes.
- The HTML dashboard is an optional static human interface.
- Debug artifacts are opt-in, may change between versions, and must never be required by ordinary consumers.

### Consumer guidance

| Consumer | Start with | Drill down into |
|---|---|---|
| Human reviewer | `run-review.md` and `release-readiness.json` | Endpoint `review.md`, decisions, conflicts, then evidence |
| Documentation writer | `extraction-coverage.json` and `findings.json` | Resolved contract, source map, claim groups, and conflicts |
| AI reviewer | `resolved-contract.json` plus `report.json`, or a bounded review projection | Claim groups and referenced evidence when a conclusion needs verification |
| OpenAPI generator | `openapi-input.json` | Resolved contract, provenance, unresolved decisions, readiness gates, and evidence |
| CI pipeline | `manifest.json`, `inventory.json`, and `findings.json` | Endpoint reports and reporter-specific projections |
| API developer | Endpoint `review.md` | Probe plan, evidence, and sanitized reproduction guidance |
| Provider/adapter developer | `discovery.json` and `extraction-coverage.json` | Source registry, source map, and opt-in debug artifacts |
| Governance team | `decisions.json`, `claim-groups.json`, and `source-conflicts.json` | Provenance and supporting evidence |
| Release reviewer | `release-readiness.json` and `changes.md` | Machine-readable changes, source drift, and affected endpoint reports |

### Canonical ownership and duplication rules

- Findings and decisions have one canonical internal model. Endpoint reports, run-level catalogs, Markdown reviews, OpenAPI input, and integrations are projections of the same stable IDs.
- `sources.json` owns source identity and lineage; individual outputs reference source IDs rather than duplicating or renaming sources.
- `evidence-ledger.json` owns normalized evidence. Claim groups, conflicts, contracts, reports, and projections reference ledger item IDs rather than rewriting evidence as their own facts.
- `planning-contract.json` is an executable provisional projection; `resolved-contract.json` is a reconciled candidate projection. Neither replaces or mutates the evidence ledger.
- `openapi-input.json` is an evidence-enriched generator input; it must not be confused with either contract projection or a generated OpenAPI specification.
- Summaries reference evidence rather than duplicating complete response bodies.
- Stable source mappings live in `source-map.json`; unstable parser internals live under `debug/`.
- Every persisted artifact passes through the shared redaction boundary.

### Schema and compatibility policy

- Source descriptors, evidence items, claim groups, contract projections, execution evidence, reports, manifests, inventories, readiness results, and integration formats have independent schema versions.
- Compatible releases may add optional fields. Removing fields, changing meanings, or changing required types requires an appropriate schema-version change.
- Consumers must ignore unknown optional fields unless a schema explicitly says otherwise.
- Artifact references must be relative, resolvable, and covered by referential-integrity tests.
- Current `index.json`, `openapi-input.json`, `report.json`, `review.md`, evidence paths, and debug paths remain available during a documented migration period.
- `index.json` may eventually become a compatibility pointer to `manifest.json` and `inventory.json`, but it should not disappear without a deprecation cycle.

### Documentation requirements

A dedicated output reference should document for every artifact:

- Purpose and intended consumers.
- Exact schema and schema version.
- Required and optional fields.
- Complete representative examples.
- Stable versus debug-only status.
- Relationships and references to other artifacts.
- Redaction and sensitivity considerations.
- Whether it exists in dry-run mode.
- Whether it requires runtime execution.
- Retention and compatibility guidance.

The README and the reference pages under `docs/` should describe only artifacts implemented by the current release. Planned artifact details belong in roadmap and architecture documentation until implemented.

---

# Planned public roadmap

## Phase 1: stabilize evidence, contract, and provider boundaries

### Objective

Turn the existing implicit extraction boundary into a documented, versioned evidence pipeline. This phase should support arbitrary source counts and kinds without materially changing current validation behavior.

### Features

#### 1. Versioned source descriptor

Define `SourceDescriptor` and immutable source snapshots with stable IDs, extensible kinds, revision/hash identity, capture time, provider metadata, scope/environment, and lineage relationships. Existing HTML, Postman, and runtime inputs become initial built-in source kinds rather than permanent special cases in reconciliation.

#### 2. Versioned evidence item and subject model

Define strict schemas and developer-facing types for:

- Stable normalized subjects.
- Declared, observed, decided, and derived evidence modalities.
- Source references and provenance.
- Temporal/environment scope.
- Derivation rules and referenced input evidence.
- Evidence support, contradiction, and unresolved states.

The model must allow provider-specific raw details through references or namespaced metadata without turning the normalized evidence item into an untyped data bag.

#### 3. Evidence-provider interface

Introduce the internal `EvidenceProvider` interface and provider registry. Providers accept source input and return a source descriptor, normalized evidence items, and diagnostics. HTML extraction, Postman ingestion, explicit contract loading, OpenAPI ingestion, and runtime execution can evolve behind the same boundary.

Provider selection must be explicit or deterministic and observable. Remote content must never cause provider/plugin code to be loaded automatically.

#### 4. Evidence ledger, claim groups, and conflict detection

Store normalized items in one evidence ledger and group them by stable subject. Detect conflicts within groups rather than implementing product-specific or pairwise comparison paths. Preserve every contributing item when a policy recommends or selects a value.

#### 5. Two-stage reconciliation

Introduce planning and resolution projections:

- A conservative planning contract constructed from available declared evidence and approved configuration.
- A resolved candidate contract constructed after observations, policies, and human decisions are available.

Reconciliation rules must be named, deterministic, evidence-referencing, and subject-sensitive. No default global source authority order is allowed.

#### 6. Versioned `EndpointContract` projections

Define the shared operation/contract projection model used by planning and resolved candidate contracts. It should include:

- Operation identity: method, path, and source evidence.
- Documentation URL and service/title metadata.
- Authentication evidence.
- Parameters with locations, types, examples, defaults, bounds, enums, requiredness, and provenance.
- Request examples.
- Response examples.
- Documented response fields and binary response declarations.
- Response-path confidence and canonical path segments.
- Application-status and success criteria.
- Semantic assertions.
- Evidence completeness and supporting evidence references.
- Behavioral statements and referenced URLs.
- Projection stage and reconciliation basis where applicable.

Publish both a machine-validatable schema and developer-facing types. The contract schema version must be independent of report and evidence schema versions.

#### 7. `ExtractionResult`

Replace the assumption that extraction returns one contract with a source-scoped result that supports zero or more operation candidates and normalized declared evidence items:

```ts
interface ExtractionResult {
  source: SourceDescriptor;
  operationCandidates: OperationCandidate[];
  evidence: EvidenceItem[];
  diagnostics: ExtractionDiagnostic[];
  completeness: 'complete' | 'partial' | 'unavailable';
}
```

This enables documentation pages containing multiple endpoint operations, preserves source identity before reconciliation, and gives unsuccessful extraction a structured result rather than a silent boolean rejection.

#### 8. Documentation adapter interface

Introduce an internal adapter contract:

```ts
interface DocumentationAdapter {
  name: string;
  canHandle(input: DocumentationInput): boolean | Confidence;
  extract(
    input: DocumentationInput,
    context: AdapterContext
  ): Promise<ExtractionResult>;
}
```

Move the current `extractDocumentationPage` behavior into a built-in `html-semantic` adapter. The adapter emits declared evidence through the provider boundary. At this stage, the specialized interface may remain internal while it stabilizes.

#### 9. Provider/adapter registry and deterministic selection

Add a registry that selects providers and specialized adapters using explicit and observable precedence:

1. User-selected adapter.
2. Installed or registered adapter.
3. Built-in format-specific adapter.
4. Generic HTML fallback.

The selected provider/adapter and selection reason must be recorded in diagnostics. Competing claims may coexist in the evidence ledger, but competing handlers for the same source input must not be selected nondeterministically.

#### 10. Explicit corrections and overrides as evidence

Move URL-targeted corrections early enough that users can provide missing endpoint identity and rescue a page that generic extraction cannot recognize. Represent corrections and overrides as an explicit configured/manual evidence source or human decision rather than silently mutating extracted claims. Continue supporting method/path and path-targeted matching after operation discovery.

#### 11. Structured provider and extraction diagnostics

Add diagnostic codes for conditions such as:

- No endpoint method/path found.
- Multiple ambiguous endpoint candidates.
- Request examples found but not parsed.
- Parameter table found with unsupported headers.
- Response section found but no hierarchy reconstructed.
- Static HTML appears incomplete.
- Multiple endpoint blocks discovered.

Diagnostics should contain evidence and suggested corrective actions without exposing secrets or full sensitive payloads.

#### 12. Versioned core artifact schemas

Define schemas for the Phase 1 core boundaries:

- Run manifest.
- Source registry and evidence ledger.
- Claim groups and conflicts.
- Endpoint inventory.
- Planning and resolved contract projections.
- Endpoint validation report.
- Finding and decision records.
- Release-readiness result.
- Execution evidence.
- Evidence index.
- Artifact references shared among them.

Schema versions must be independent. A contract-format change must not force an evidence or report version change unless that artifact actually changes.

#### 13. Artifact manifest, inventory, and compatibility projection

Introduce `manifest.json` as the run entry point and `inventory.json` as the operation catalog. Continue generating the existing `index.json` during a documented migration period from the same canonical projection, so the files cannot disagree.

Each manifest should record output schema versions, run status, sanitized configuration context, selected providers/adapters, source references, execution mode, artifact references, and warnings. The inventory should contain compact per-operation status, readiness state, contributing sources, and links rather than full reports.

#### 14. Stable source, contract, and evidence artifacts

Persist `sources.json`, `evidence-ledger.json`, `claim-groups.json`, `source-conflicts.json`, `planning-contract.json`, and `resolved-contract.json`; add `evidence/index.json`; and preserve individual execution evidence. Define `source-map.json` as the future stable provenance interface while retaining `debug/source.json` as explicitly unstable implementation detail until the stable source-map projection is complete in Phase 2.

### Implementation constraints

- Preserve the current CLI and configuration behavior where practical.
- Preserve existing report content unless a schema version explicitly changes.
- Do not expose internal Cheerio nodes in the public data model.
- Do not add browser rendering in this phase.
- Do not attempt to create a general-purpose selector language yet.
- Do not remove or silently repurpose current artifact names.
- Generate all artifacts from canonical internal models rather than maintaining duplicated mutable copies.
- Keep full response payloads out of manifests, inventories, compact reports, and Markdown summaries.
- Do not hard-code a finite source-kind enum into reconciliation logic.
- Do not collapse observations into declarations or decisions into extracted source claims.
- Do not apply an implicit global authority order while forming resolved candidates.

### Test suites

#### Contract-schema tests

- Validate representative contracts against the published schema.
- Reject invalid methods, parameter locations, path confidence states, and malformed source-completeness records.
- Verify compatibility rules for optional additions.
- Verify schema-version handling and useful validation errors.

#### Source and evidence-model tests

- Register arbitrary numbers of sources, including multiple snapshots of the same kind.
- Validate source hashes, revisions, scope, provider metadata, and lineage relationships.
- Validate declared, observed, decided, and derived evidence items.
- Reject derived conclusions without a named rule and valid input evidence references.
- Verify namespaced custom source kinds work without core source-type changes.
- Verify runtime observations retain environment and temporal scope.

#### Reconciliation tests

- Group evidence by normalized subject without pairwise source-specific logic.
- Preserve all conflicting evidence after a policy recommends or selects a value.
- Apply subject-specific policies deterministically.
- Confirm no default global source authority is used.
- Build a planning contract before execution and a resolved candidate after observations.
- Verify neither contract projection mutates or erases the evidence ledger.

#### Adapter-regression tests

- Run existing HTML fixtures through `html-semantic` and compare normalized output with the current behavior.
- Cover table-based, section-based, generic, binary-response, Persian/English, and incomplete pages.
- Verify that one page can return evidence for multiple operation candidates without identity collision.

#### Registry tests

- Verify explicit adapter selection.
- Verify deterministic automatic selection.
- Verify fallback behavior.
- Verify that ambiguous handler selection produces a diagnostic instead of nondeterministic execution.

#### Override tests

- Confirm that a URL-targeted configured evidence source can supply a missing endpoint and make a page eligible.
- Confirm that method/path-targeted corrections still apply after endpoint discovery.
- Confirm that corrected examples, enums, defaults, and bounds are normalized while original claims remain preserved.

#### End-to-end regression tests

- Run the existing CLI against captured documentation fixtures in dry-run mode.
- Compare endpoint counts, normalized contracts, and report summaries.
- Confirm that execution safety and redaction behavior remain unchanged.

#### Artifact-schema tests

- Validate representative manifests, source registries, evidence ledgers, claim groups, conflicts, inventories, planning/resolved contracts, reports, readiness results, evidence indexes, and execution evidence against their schemas.
- Verify independent schema-version handling and useful incompatibility errors.
- Verify that compatible optional additions do not break older consumers.
- Confirm dry runs and empty runs still generate structurally valid manifests and inventories.

#### Artifact reference-integrity tests

- Confirm that every manifest, inventory, report, and evidence reference resolves to an existing artifact.
- Confirm operation IDs, finding IDs, decision IDs, and evidence IDs remain consistent across projections.
- Confirm source IDs, subject IDs, claim-group IDs, reconciliation rule IDs, and contract facts resolve to canonical evidence.
- Confirm run-level findings and decisions are projections of the same canonical records used by endpoint reports.
- Confirm no secret appears in any JSON, Markdown, reference, or serialized error.

#### Output compatibility tests

- Preserve current `index.json`, `openapi-input.json`, `report.json`, `review.md`, and evidence paths during the compatibility period.
- Compare compatibility projections against the new manifest and inventory to ensure they cannot disagree.
- Test deprecation warnings and migration guidance before any current artifact is removed or redefined.

### Expected outcome

At the end of Phase 1:

- Extraction is a replaceable boundary rather than a special function wired directly into the CLI.
- Any number of source snapshots can contribute through a common provider/evidence boundary.
- A page may yield evidence for multiple endpoints.
- Every provider attempt explains its result.
- Source descriptors, evidence items, subjects, claim groups, and contract projections are documented, versioned, and validated.
- A later public plugin API can build on tested internal contracts.
- Every core machine-readable artifact has an explicit schema and version.
- Users have a canonical run entry point, source registry, evidence ledger, operation inventory, planning/resolved contracts, and indexed execution evidence.
- Existing output consumers retain a documented compatibility path.

### Exit criteria

- All existing tests pass or are intentionally migrated.
- New source, evidence, subject, reconciliation, contract-schema, provider/adapter, registry, diagnostic, and correction tests pass.
- The current fixture set produces no unexplained contract regressions.
- Evidence and contract schemas plus provider/adapter-selection rules are documented.
- The CLI no longer imports a single hard-coded page extractor directly.
- Core artifact schemas and their compatibility rules are documented and tested.
- All cross-artifact references pass referential-integrity tests.
- `manifest.json`, `sources.json`, `evidence-ledger.json`, `claim-groups.json`, `source-conflicts.json`, `inventory.json`, planning/resolved contracts, and `evidence/index.json` are produced for representative dry and executed runs.
- Existing artifact paths remain supported or emit an explicit documented deprecation notice.

---

## Phase 2: configuration profiles and diagnostic usability

> **Status:** implemented. See [docs/phase-2-migration.md](docs/phase-2-migration.md) for the gap analysis, delivery order, schema changes, exit-criteria evidence, and known limitations.

### Objective

Allow users to register arbitrary source snapshots, configure reconciliation, handle common structural differences without modifying source code, and make unsupported inputs understandable through a first-class inspection workflow.

### Features

#### 1. Layered source and documentation configuration

Accept an arbitrary source array. Provider-specific configuration remains scoped to each source:

```json
{
  "sources": [
    {
      "id": "docs-release-a",
      "kind": "documentation/html",
      "location": "https://docs.example.test/",
      "revision": "release-a",
      "profile": "docusaurus",
      "html": {
        "contentSelector": "main article",
        "endpointSelector": ".api-operation",
        "ignoreSelectors": ["nav", ".sidebar"],
        "headings": {
          "request": ["Request", "Request parameters"],
          "responseSchema": ["Response schema", "Response fields"]
        },
        "tableColumns": {
          "name": ["Parameter", "Field"],
          "type": ["Type", "Data type"]
        }
      }
    },
    {
      "id": "supporting-collection",
      "kind": "collection/postman",
      "location": "./sources/supporting.postman.json",
      "revision": "export-a"
    }
  ],
  "reconciliation": {
    "policies": []
  }
}
```

Configuration precedence should be documented and deterministic:

```text
built-in defaults
  < provider defaults and selected profiles
  < user configuration file
  < command-line overrides
```

Configuration order must not imply evidence authority. Source preference and reconciliation rules belong in explicit subject-sensitive policies, not general configuration precedence.

#### 2. Reusable site profiles

Ship profiles for common static documentation generators where stable structural conventions exist. Initial candidates include:

- Generic semantic HTML.
- Docusaurus.
- MkDocs/Material for MkDocs.
- GitBook.
- ReadMe-style static exports, if representative fixtures are available.

A profile should remain declarative. It may define selectors, ignored regions, heading aliases, table-column aliases, and endpoint containers, but it must not execute arbitrary code.

#### 3. Configurable selector and alias support

Support common structural variation through bounded configuration:

- Main content root.
- Endpoint block container for multi-operation pages.
- Elements to ignore.
- Heading aliases.
- Parameter-table column aliases.
- Response-table column aliases.
- Request-example selectors.
- Response-example selectors.
- Optional attribute-to-field mappings for method and path.

Avoid turning configuration into a programming language. Conditions, loops, arbitrary transformations, and complex hierarchy reconstruction should require an adapter.

#### 4. `inspect` or `doctor` command

Add a read-only command that fetches representative documentation pages and explains what the system recognized:

```text
Source ID: docs-release-a
Detected kind: documentation/html
Selected adapter: builtin/html-semantic
Likely profile: docusaurus
Endpoint identity: detected
Request examples: 2 detected, 1 parsed
Parameters: 12 detected
Response schema: unavailable
Suggested action: configure response field selectors or create an adapter
```

The command should optionally save sanitized extraction fixtures and a machine-readable diagnostic report for issue submissions.

#### 5. Explicit contract files

Allow users to register a hand-authored contract fragment as another explicit evidence source:

```json
{
  "sources": [
    {
      "id": "manual-contract-fragment",
      "kind": "manual/contract",
      "location": "./contracts/custom-endpoint.json",
      "revision": "review-draft-1"
    }
  ]
}
```

This provides a dependable escape hatch for proprietary or highly unusual sources without requiring a fork. Its claims retain their manual source identity and do not overwrite other evidence silently.

#### 6. Configuration validation and migration messages

Validate configuration before crawling. Unknown fields, invalid selectors, conflicting source modes, and malformed profiles should fail early with actionable messages. When configuration fields are renamed, provide migration guidance instead of ignoring them silently.

#### 7. Extraction coverage and stable source mapping

Generate `extraction-coverage.json` from provider results and diagnostics. It should summarize which sources and operations have complete parameters, response schemas, request examples, explicit response paths, reproducible baselines, tested claims, and unsupported structures, and which inputs need configuration or another provider.

Generate per-operation `source-map.json` files that map planning/resolved contract facts back to source descriptors, evidence-ledger items, provider locations, modalities, and reconciliation rules. This stable projection replaces the need for consumers to depend on provider-specific debug internals.

#### 8. Review and planning artifacts

Add:

- `run-review.md` as the human entry point for an entire run.
- `probe-plan.json` as the reviewable pre-execution plan, including in dry-run mode.
- Improved `discovery.json` fields for source/provider selection, adapter/profile selection where applicable, unsupported inputs, ambiguities, and exclusions.
- Optional sanitized extraction fixtures and debug artifacts produced by `inspect`, never by default.

The probe plan should make proposed network activity visible before execution and should explain blocked or omitted cases.

#### 9. Reconciliation and readiness configuration

Allow users to define subject-sensitive reconciliation policies and publication gates without writing code. Policies may prefer particular source IDs, source relationships, modalities, or evidence combinations for matched subject patterns, but every applied policy must remain visible in the resolved projection.

Generate `release-readiness.json` from configured gates. Readiness is separate from execution success and may remain `review-required` or `blocked` even when all executed probes pass.

### Implementation constraints

- Profiles must not contain executable code.
- Selector configuration should influence extraction but not bypass contract validation.
- Inspection must never issue runtime API requests unless separately and explicitly requested.
- Sanitized fixture generation must pass through the normal redaction boundary.
- Existing simple configuration files should continue to work or receive a clear migration error.
- Stable source maps must not expose raw DOM objects or parser-specific object graphs.
- Coverage artifacts must report concrete completeness dimensions rather than an unexplained aggregate quality score.
- Debug artifacts must be clearly marked unstable and remain opt-in.
- Source configuration order must not become an implicit authority order.
- Reconciliation policies must be validated separately from provider acquisition settings.

### Test suites

#### Configuration tests

- Validate precedence across defaults, profiles, user config, and CLI overrides.
- Register multiple arbitrary sources, including repeated kinds with distinct revisions and environments.
- Reject duplicate source IDs, invalid lineage, unknown providers, and malformed provider-specific settings.
- Verify useful errors for missing profiles and invalid selectors.
- Validate subject patterns and reconciliation policies without treating source list order as priority.
- Verify compatibility or migration behavior for existing configuration files.

#### Profile fixture tests

- Maintain sanitized HTML fixtures for every shipped profile.
- Verify title, endpoint identity, parameters, examples, responses, and completeness.
- Include navigation and unrelated tables to prove ignored regions do not contaminate extraction.
- Include multiple endpoints per page where the profile supports them.

#### Selector tests

- Verify custom content roots and endpoint containers.
- Verify custom heading and table-column aliases.
- Verify response tables are not misclassified as request parameters.
- Verify ignored elements are excluded from text, links, code examples, and status literals.

#### Inspection tests

- Snapshot human-readable diagnostics.
- Validate machine-readable diagnostic output.
- Confirm dry, read-only behavior.
- Confirm saved fixtures are sanitized.
- Test actionable recommendations for known failure modes.

#### Explicit-contract tests

- Load and validate a contract file.
- Associate it with the intended documentation page.
- Reject schema-incompatible contract files before runtime execution.
- Confirm that explicit contracts contribute declared evidence, retain source identity, and participate in planning, reconciliation, probes, comparisons, and reporting.

#### Artifact usability tests

- Verify extraction coverage totals against extracted contracts and diagnostics.
- Verify each source-map reference resolves to the fact and source location it describes.
- Verify `run-review.md` and machine-readable run artifacts report consistent statuses and counts.
- Verify `probe-plan.json` exists in dry-run mode and accurately records blocked, selected, and omitted probes.
- Verify inspection fixtures and debug artifacts are opt-in and sanitized.
- Verify ordinary consumers can review extraction provenance without loading unstable debug artifacts.

#### Reconciliation-policy and readiness tests

- Apply different policies to descriptions, requiredness, allowed values, response variants, and deprecation intent.
- Confirm policy recommendations preserve conflicting claims.
- Confirm no policy falls back to source order as authority.
- Verify readiness gates distinguish successful execution from publication readiness.
- Verify approved exceptions remain explicit and evidence-linked.

### Expected outcome

At the end of Phase 2:

- Users can adapt many static sites with configuration alone.
- Users can supply any number of versioned sources through one configuration model.
- Common generators have reusable profiles.
- Users can diagnose extraction failures without reading source code.
- Unsupported pages can be handled with explicit contract files.
- Issue reports can include safe, reproducible fixtures and structured diagnostics.
- The project has a clear boundary between declarative customization and code-based adapters.
- Source configuration and reconciliation policy are explicit, separate concerns.
- Users can see extraction coverage, planned network activity, and stable fact-level provenance without reading source code.
- Human reviewers have a run-level Markdown entry point in addition to endpoint reviews.
- Publication readiness is evaluated independently from validator execution success.

### Exit criteria

- At least three representative profiles are backed by sanitized fixtures.
- `inspect` explains all common extraction failure classes covered by the test suite.
- Explicit contract files complete an end-to-end dry run.
- Configuration precedence and schema are documented.
- Extraction coverage, source maps, run review, and probe plans are generated and documented.
- Inspection-generated fixtures and debug files are demonstrably sanitized and opt-in.
- Reconciliation policies and readiness gates are schema-validated, visible in outputs, and covered by tests.

---

## Phase 3: common machine-readable evidence providers

> **Status:** implemented. See [docs/phase-3-migration.md](docs/phase-3-migration.md) for the gap analysis, delivery order, reused tools, schema changes, exit-criteria evidence, and known limitations, and [docs/openapi-support.md](docs/openapi-support.md) for the format support matrix.

### Objective

Support common machine-readable inputs and documentation front ends through built-in evidence providers, without treating machine readability as proof of authority.

### Features

#### 1. OpenAPI input adapter

Add first-class import for OpenAPI 3.0 and 3.1 JSON/YAML documents. The provider should emit source-scoped declared evidence that can participate in the same subject groups and reconciliation process as HTML, collections, manual fragments, and observations.

Map at least:

- HTTP method and path.
- Operation title, summary, description, tags, and operation ID.
- Path, query, header, and cookie parameters.
- Requiredness, schema type, format, examples, defaults, enums, and numeric/string bounds.
- Request-body content types and schemas.
- Response status codes, content types, schemas, and examples.
- Security schemes and per-operation security requirements.
- Deprecated operations.
- Server URLs and server variables.

The adapter should retain OpenAPI references as provenance. It should not discard unsupported keywords silently; unsupported constructs should produce diagnostics.

#### 2. Reference resolution

Support local component references and carefully scoped external references. Detect cycles and retain provenance through resolved references. Network retrieval of external references must follow explicit security and root restrictions.

#### 3. Swagger UI discovery

Recognize common Swagger UI bootstrap patterns and locate the underlying OpenAPI document when its URL or embedded object is present in static HTML or referenced configuration scripts.

Discovery should record:

- The page where the specification was found.
- The resolved specification URL.
- Whether it was embedded or linked.
- Any ambiguity among multiple candidate specifications.

#### 4. Redoc discovery

Recognize common Redoc elements and configuration attributes that reference an OpenAPI document. Use the OpenAPI adapter after discovery rather than scraping rendered Redoc HTML.

#### 5. Discovered-source registration policy

When a rendered site exposes an underlying OpenAPI document, register the page and specification as related but distinct source snapshots. A reasonable default is:

1. Record the HTML page requested by the user.
2. Register the discovered specification with a `generated-from` or equivalent relationship.
3. Use the OpenAPI provider for machine-readable claims and the HTML provider for additional prose/examples when configured.
4. Preserve conflicts between the two sources.
5. Apply only explicit subject-sensitive reconciliation policy; never assume the specification is universally authoritative because it is machine-readable.

#### 6. Clear format support matrix

Document supported OpenAPI versions and intentionally unsupported features. Swagger/OpenAPI 2.0 may be added later or supported through a conversion path, but it should not be implied unless covered by tests.

#### 7. Formalize existing collection evidence as a provider

Move current Postman ingestion behind the general evidence-provider interface. Multiple collections and revisions may be supplied. Each collection contributes declared examples, parameter sets, descriptions, and value claims with its own source identity; it does not receive special authority or overwrite documentation claims.

#### 8. OpenAPI candidate output package

Preserve `openapi-input.json` as the evidence-enriched generator input and add an optional OpenAPI output package:

- `openapi/generated.yaml`: a complete candidate specification.
- `openapi/provenance.json`: the evidence, reconciliation policy, and human decisions behind generated facts.
- `openapi/unresolved.json`: ambiguities and decisions that prevent confident projection.

The generated specification must be labeled as a candidate supported by available evidence, not as automatic contract truth. Runtime-observed fields must not silently become required, and documented-but-unobserved statuses must remain distinguishable from observed variants.

#### 9. Response catalog

Formalize `response-catalog.json` as the per-operation view of documented and observed response variants by HTTP status, application status, media type, acceptance class, schema, conditional fields, compact samples, and evidence references.

This artifact should support OpenAPI generation and review without requiring every raw execution payload to be loaded.

### Implementation constraints

- Do not treat imported or generated OpenAPI as runtime or design truth; imported specifications remain declared evidence and generated specifications remain candidate projections.
- Preserve conservative source conflict handling.
- External `$ref` retrieval must be bounded and safe.
- Do not parse rendered Swagger or Redoc DOM structures when an underlying specification is available.
- YAML support must use a maintained parser with safe defaults.
- Unsupported schema composition must produce diagnostics rather than invented flattened schemas.
- Generated OpenAPI must retain provenance and unresolved decisions outside the specification where OpenAPI cannot represent them safely.
- OpenAPI import, normalized contracts, generator input, and generated OpenAPI must remain distinct artifacts with explicit roles.

### Test suites

#### OpenAPI mapping tests

- OpenAPI 3.0 and 3.1 operation extraction.
- Path, query, header, and cookie parameters.
- Request bodies across JSON, form, multipart, and text media types.
- Multiple response status codes and media types.
- Examples, defaults, enums, nullable values, bounds, and formats.
- Global and operation-level security requirements.
- Server URL resolution.

#### Reference tests

- Local component references.
- Nested references.
- Circular-reference detection.
- Missing reference diagnostics.
- External-reference allow/deny behavior.
- Provenance retention after resolution.

#### Discovery fixture tests

- Static Swagger UI configuration containing a specification URL.
- Embedded Swagger specification.
- Redoc `spec-url` discovery.
- Relative and absolute specification URLs.
- Multiple ambiguous specification candidates.
- Client-only bootstrap patterns that cannot be resolved statically, with an actionable diagnostic.

#### Cross-adapter parity tests

- Represent the same operation in HTML and OpenAPI fixtures.
- Confirm both produce compatible normalized operation identity and parameter types.
- Confirm source-specific evidence remains distinguishable.
- Confirm conflicts are reported rather than merged invisibly.
- Confirm the same source kind can be ingested multiple times with different snapshot identities.

#### End-to-end tests

- Discover an OpenAPI document from a documentation page.
- Extract multiple operations.
- Generate safe probes.
- Run in dry-run mode.
- Produce endpoint reports, source/evidence artifacts, manifest, and inventory.

#### Collection-provider tests

- Load multiple Postman collections and revisions in one run.
- Preserve each collection's source identity and content hash.
- Normalize collection evidence into stable subjects without special-case reconciliation.
- Report conflicting parameter sets and values through claim groups and source conflicts.

#### OpenAPI output tests

- Validate generated OpenAPI documents with an independent OpenAPI validator.
- Verify every generated operation and schema fact has provenance or a documented deterministic projection rule.
- Confirm unresolved conflicts remain in `unresolved.json` and are not silently selected.
- Confirm runtime-only observations do not become documentation requirements without a human decision or explicit policy.
- Verify imported OpenAPI and generated OpenAPI preserve normalized operation identity under a defined semantic-equivalence comparison.

#### Response-catalog tests

- Separate documented statuses from runtime-observed statuses.
- Separate accepted, application-error, rejected, and unknown variants.
- Verify every observed variant references supporting execution evidence.
- Verify large payloads are represented by schemas and compact samples rather than duplicated bodies.

### Expected outcome

At the end of Phase 3:

- OpenAPI-based projects work without HTML scraping.
- Swagger UI and Redoc deployments commonly work by discovering their source specification.
- Multi-operation documentation becomes a normal case.
- Rich body, response, and security evidence enters the normalized pipeline.
- HTML extraction remains available for documentation without a machine-readable specification.
- OpenAPI and Postman are built-in providers in an extensible evidence-source model rather than privileged truth sources.
- Users can optionally receive a candidate OpenAPI specification with explicit provenance and unresolved decisions.
- Response behavior is available as a compact evidence-linked catalog.

### Exit criteria

- OpenAPI 3.0 and 3.1 fixture suites pass.
- Swagger UI and Redoc discovery work for documented supported patterns.
- External references have explicit safety controls.
- Unsupported OpenAPI constructs produce structured diagnostics.
- The documentation contains an accurate feature-support matrix.
- Generated OpenAPI, provenance, unresolved decisions, and response catalogs pass their schema and reference-integrity tests.

---

## Phase 4: stable public extension API

> **Status:** implemented. See [docs/phase-4-migration.md](docs/phase-4-migration.md) for the gap analysis, delivery order, exit-criteria evidence, and known limitations, and [docs/extension-api.md](docs/extension-api.md) for the extension reference.

### Objective

Allow third parties to add project-specific behavior without forking the repository, while keeping the core engine deterministic, safe, and versionable.

### Features

#### 1. Public package exports

Expose supported entry points intentionally instead of requiring imports from internal file paths. Initial exports should include:

- `defineDocumentationAdapter`
- `defineEvidenceProvider`
- `defineRequestBuilder`
- `defineAcceptanceClassifier`
- `defineProbeProvider`
- Source, evidence, subject, claim-group, contract, and diagnostic types/schemas.
- Plugin conformance helpers.

Internal observation, diff, comparison, and output helpers should remain private until a demonstrated extension use case requires them.

#### 2. Plugin manifest and compatibility

Each plugin should declare:

- Name and version.
- Supported validator API version.
- Capabilities it provides.
- Optional configuration schema.
- Whether it requires network access or runtime secrets.

The validator should reject incompatible plugins with a clear message before crawling or execution.

#### 3. Evidence providers and documentation adapters

Public evidence providers should be able to claim an input, register one immutable source snapshot, emit normalized evidence and diagnostics, and use shared subject/value normalization helpers. Documentation adapters are specialized helpers for extracting declared evidence from document structures. Providers should not need to understand execution or report internals.

#### 4. Request builders

Allow custom request materialization for APIs with unusual serialization or signing requirements. Builders should receive the normalized contract, documented example, selected parameter values, and read-only configuration context, and should return a validated executable request.

Built-in request builders should remain the default for ordinary REST requests.

#### 5. Authentication providers

Provide built-ins for static API keys, bearer tokens, basic authentication, and cookies. Allow custom providers for OAuth token acquisition, expiring credentials, or signature generation.

Secret-bearing plugin results must pass through redaction and must never be persisted as plain diagnostic content.

#### 6. Acceptance classifiers

Allow project-specific response acceptance logic while providing built-in classifiers for:

- HTTP status only.
- Configured application-status field.
- Configured boolean success/error field.
- Custom plugin logic.

Classifier output must use the canonical accepted/rejected/unknown vocabulary and include compact supporting evidence.

#### 7. Probe providers

Plugins may add bounded domain-specific probes. Every probe provider must declare:

- Why the probe is generated.
- Which documented evidence supports it.
- Expected acceptance.
- Safety category.
- A stable probe identifier.

Core safety limits and write-method restrictions must still apply.

#### 8. Plugin loading and trust model

Document clearly that a JavaScript plugin is executable local code with the same process privileges as the validator. Loading a plugin must require explicit configuration. Remote plugin code must never be downloaded and executed implicitly from a documentation page.

#### 9. Plugin participation in canonical artifacts

Plugins may contribute source descriptors, normalized evidence, diagnostics, requests, probes, classifications, findings, and evidence-backed derivations. They should not write arbitrary files into the output package or create competing versions of canonical reports.

Core projections remain responsible for source registries, evidence ledgers, claim groups, planning/resolved contracts, manifests, inventories, reports, findings, decisions, source maps, evidence indexes, Markdown reviews, readiness results, and OpenAPI inputs. Every plugin-contributed item must retain plugin identity, source identity, modality, provenance, and compatibility metadata through these projections.

### Implementation constraints

- Use semantic versioning for the public extension API.
- Validate all plugin outputs before core processing.
- Plugins cannot bypass global execution safety unless the user explicitly enables the relevant capability.
- Plugins must not receive secrets they do not need.
- Plugin exceptions should become isolated diagnostics where recovery is possible.
- Avoid a universal hook system; expose only named, typed extension boundaries.
- Do not expose direct output-directory mutation as a general plugin capability.
- Do not allow plugins to bypass artifact schema validation or final redaction.

### Test suites

#### Public API tests

- Import every documented public symbol from the package root.
- Ensure undocumented internals are not required by sample plugins.
- Verify API-version compatibility handling.
- Test plugin configuration-schema validation.

#### Adapter conformance suite

Provide a reusable test helper that verifies:

- Deterministic extraction.
- Valid contract output.
- Multiple-contract support.
- Evidence provenance.
- Correct completeness and diagnostic behavior.
- No unsafe object or DOM leakage.

#### Evidence-provider conformance suite

- Stable and unique source identity.
- Valid normalized subjects and evidence modalities.
- Deterministic evidence output for fixed input.
- Valid provenance, scope, and derivation references.
- No implicit source authority or silent conflict resolution.
- Compatibility with arbitrary coexisting provider kinds.

#### Request-builder conformance suite

- Validate URL, method, headers, and body output.
- Verify placeholder resolution.
- Verify redaction coverage.
- Verify blocked methods remain blocked.
- Verify invalid requests are rejected before execution.

#### Authentication-provider tests

- Static credentials.
- Expired or failed credential acquisition.
- Secret redaction.
- No credential persistence in reports.
- Concurrency-safe refresh behavior where supported.

#### Classifier conformance suite

- Accepted, rejected, and unknown outcomes.
- Malformed and non-JSON responses.
- Compact evidence requirements.
- Deterministic behavior.
- Classifier failure isolation.

#### Probe-provider conformance suite

- Stable identifiers.
- Bounded output.
- Evidence provenance.
- Safety classification.
- Deduplication with built-in probes.
- Fair selection under the global endpoint cap.

#### Example plugin integration tests

Create at least one small example plugin that includes a documentation adapter and one custom runtime extension. Run it through a complete dry-run and mocked execution workflow.

#### Plugin artifact-integration tests

- Verify plugin evidence receives stable source identity, modality, provenance, and plugin identity in canonical artifacts.
- Verify plugin findings and decisions receive stable IDs and appear consistently in endpoint and run-level projections.
- Verify plugins cannot persist unvalidated or unredacted output through core APIs.
- Verify a recoverable plugin failure is represented in the manifest, inventory, diagnostics, and affected endpoint report without corrupting other artifacts.

### Expected outcome

At the end of Phase 4:

- Users can support proprietary documentation and API behavior without modifying core source files.
- Users can add arbitrary evidence-source kinds without changing reconciliation core logic.
- Extension authors have stable types, schemas, examples, and conformance tests.
- Plugin incompatibility and failures are understandable.
- Core safety, validation, provenance, and redaction guarantees still apply to plugin output.
- The project can develop an external adapter ecosystem without turning the core extractor into a collection of site-specific exceptions.
- Plugin contributions appear through the same canonical artifacts as built-in behavior rather than creating parallel output conventions.

### Exit criteria

- A documented package-root extension API is published.
- A third-party evidence provider passes the provider conformance suite alongside built-in HTML, OpenAPI, collection, and runtime providers.
- At least one external-style example plugin passes all conformance suites.
- Compatibility behavior is tested across supported API versions.
- Plugin loading is always explicit.
- Security and trust implications are documented.
- The core validator completes successfully when a recoverable plugin error occurs and clearly reports the affected operation.
- Plugin-contributed facts pass artifact schema, reference-integrity, provenance, and redaction tests.

---

## Phase 5: broader runtime and delivery support

### Objective

Expand the kinds of APIs and delivery environments the validator can handle after the contract, configuration, format, and extension foundations are stable. This phase should be demand-driven and may be delivered as independent subprojects.

### Features

#### 1. Request-body and serialization strategies

Add built-in request construction for:

- JSON request bodies.
- URL-encoded forms.
- Multipart forms and file placeholders.
- Plain-text and binary request bodies.
- Repeated, comma-separated, space-delimited, pipe-delimited, and deep-object query parameters.
- Cookie parameters.
- Header parameter serialization.

Prefer documented OpenAPI serialization rules where available. HTML adapters and explicit contracts should be able to specify equivalent strategies.

#### 2. Stateful and expiring authentication

Add optional support for:

- OAuth 2 client credentials.
- Refreshable bearer tokens.
- Session bootstrap flows.
- Signed requests through explicit authentication providers.

Credential acquisition should be isolated, cached only for the current run where appropriate, and redacted from all persisted output.

Every runtime environment used for validation must be registered as a source snapshot or scoped observational source. Observations retain environment, time, request/evidence reference, relevant configuration identity, and provider version rather than being promoted to timeless claims.

#### 3. GraphQL and RPC-oriented requests

Evaluate demand for a GraphQL request builder and a minimal RPC operation model. These should reuse core execution, redaction, evidence, and reporting facilities, but they may require distinct probe semantics.

GraphQL support should not be represented as ordinary REST path probing if doing so would produce misleading results.

#### 4. Additional reporters

Add reporter adapters for common automation environments:

- SARIF for code-scanning interfaces.
- JUnit XML for CI test results.
- GitHub Actions annotations or summary output.
- A stable machine-readable run summary.

Reporter output must reference evidence rather than duplicate sensitive response bodies.

#### 5. Historical change reports

When a compatible prior run is supplied, generate:

- `changes/changes.json`: machine-readable source, claim, operation, parameter, response, finding, completeness, runtime-behavior, reconciliation, and decision changes.
- `changes/changes.md`: a release-review-oriented human summary.

Change detection must distinguish source drift, source-lineage changes, provider/extraction changes, configuration/policy changes, runtime-environment drift, reconciliation changes, and output-schema incompatibility. It must refuse misleading comparisons when runs are not compatible.

#### 6. Optional static dashboard

Add an optional self-contained HTML dashboard for large runs. It may provide run overview, endpoint inventory, filters by result/severity/completeness, endpoint reviews, response variants, decision queues, and evidence links.

The dashboard must consume canonical projections, remain fully sanitized, and add no new source of truth.

#### 7. Reproduction and bounded AI review outputs

Optionally generate sanitized reproduction guidance for selected executions, including redacted cURL or protocol-specific instructions, required environment-variable names, expectations, evidence IDs, and safety warnings. Never emit real credentials, and do not make write-oriented reproductions readily executable unless the user explicitly opted in.

An optional bounded `review-context.json` may be provided for AI review if it materially reduces context compared with loading `resolved-contract.json` and `report.json`. It should contain selected resolved facts, claim-group summaries, findings, decisions, completeness, applied reconciliation policy, readiness state, and evidence references—not duplicate raw response payloads. If that distinction cannot be maintained, consumers should use the canonical resolved contract and report instead.

#### 8. Optional browser-backed documentation rendering

Add an opt-in browser acquisition mode only if real-world usage justifies its dependency and operational cost. It may support:

- Client-rendered documentation.
- SPA routes.
- Content revealed after deterministic tab selection.
- Capturing the final rendered DOM.

Browser execution must be isolated from runtime API probing, disabled by default, bounded by time and navigation limits, and subject to the same root and redaction policies. The preferred strategy should still be discovering an underlying OpenAPI or data source instead of scraping pixels or unstable rendered markup.

#### 9. Public release and maintenance foundations

Complete the operational work needed for a sustainable public release:

- Public package naming and licensing.
- Semantic versioning and changelog policy.
- Contribution guide and code of conduct.
- Security policy and private vulnerability-reporting path.
- Supported Node.js version policy.
- Reproducible example projects.
- CI across supported platforms and Node.js versions.
- Dependency update and vulnerability scanning.
- Performance budgets for crawl, extraction, execution, and report size.
- Deprecation policy for configuration, contracts, reports, and plugin APIs.

### Implementation constraints

- Each subfeature must be justified by representative fixtures or user demand.
- Write-oriented and state-changing requests remain disabled by default.
- Authentication flows cannot weaken secret-redaction guarantees.
- Browser mode must be optional and must not become a transitive requirement for static/OpenAPI users.
- Reporter failures should not erase completed evidence.
- New protocol support must use honest protocol-specific semantics rather than forcing everything into REST assumptions.
- Optional reporters and dashboards must never mutate canonical artifacts.
- Historical comparisons must verify schema and configuration compatibility before reporting changes.
- Reproduction and AI-review outputs must retain evidence references and pass the shared redaction boundary.

### Test suites

#### Serialization tests

- Every supported query and body encoding.
- Content-type selection.
- Required and optional body fields.
- Nested objects and arrays.
- Empty, null, and repeated values.
- OpenAPI style/explode combinations selected for support.
- Deterministic request generation.

#### Authentication integration tests

- Successful token acquisition.
- Expiration and refresh.
- Authentication failure reporting.
- Concurrent requests sharing a safe cached token.
- Zero secret leakage into logs, diagnostics, snapshots, evidence, or reports.

#### GraphQL/RPC tests

- Operation construction from an explicit contract.
- Variables and request-body serialization.
- Protocol-specific success and error classification.
- Safe, bounded probes.
- Reporting that does not falsely label protocol concepts as REST parameters.

#### Reporter tests

- Schema validation for SARIF and JUnit output.
- Stable mapping from validator results to reporter severity/outcome.
- Evidence links or references.
- Large-run output limits.
- Reporter failure isolation.
- Confirmation that optional reporters do not alter canonical manifests, reports, findings, decisions, or evidence.

#### Historical comparison tests

- Added, removed, and changed operations.
- Added, removed, superseded, and changed source snapshots.
- Claim-group agreement/conflict and resolution changes.
- Parameter, response, status, finding, completeness, and decision changes.
- Separation of source-content changes, provider/configuration changes, reconciliation-policy changes, and runtime-observation changes.
- Refusal or explicit migration behavior for incompatible schemas.
- Stable links from change records to affected endpoint artifacts.

#### Dashboard and reproduction tests

- Static dashboard rendering from canonical projections.
- Filtering and evidence links for large fixture runs.
- No secret leakage into HTML, embedded data, or reproduction commands.
- Write-oriented reproduction remains guarded by explicit user intent.
- `review-context.json`, when enabled, remains bounded and contains resolvable evidence references rather than raw payload duplication.

#### Browser acquisition tests

- A deterministic local SPA fixture.
- Navigation and timeout limits.
- Same-root restrictions.
- Rendered DOM extraction.
- Failure behavior when browser dependencies are unavailable.
- Confirmation that static/OpenAPI modes do not load browser dependencies.

#### Release-quality tests

- CI on supported operating systems and Node.js versions.
- Package installation from a clean directory.
- CLI smoke tests.
- Example-project execution.
- Backward-compatibility fixtures for configuration and output schemas.
- Performance and report-size regression checks.

### Expected outcome

At the end of Phase 5:

- The validator handles a wider range of REST request styles and authentication systems.
- Protocol-specific support can be added without weakening the core model.
- Results integrate cleanly into CI and security tooling.
- Client-rendered documentation has an explicit opt-in path when static discovery is insufficient.
- The repository has the governance, compatibility policy, automation, and examples expected of a sustainable public project.
- Compatible runs can produce evidence-linked change reports.
- Source lineage and cross-run drift remain visible instead of being collapsed into a generic contract diff.
- Users can opt into dashboards, sanitized reproduction guidance, and bounded AI-review contexts without changing canonical results.

### Exit criteria

- Every shipped runtime strategy has representative integration tests.
- No new feature bypasses global safety and redaction boundaries.
- At least one CI-oriented reporter is production-ready.
- Browser support, if shipped, is optional and isolated.
- Public installation and example workflows pass from a clean environment.
- Compatibility and deprecation policies are published.
- Historical comparison, dashboard, reproduction, and AI-context outputs—when shipped—pass schema, redaction, and reference-integrity tests.
- A complete output-artifact reference documents purposes, consumers, schemas, examples, stability, sensitivity, dry-run availability, and retention guidance.

---

## Roadmap sequencing summary

| Phase | Primary result | What becomes possible |
|---|---|---|
| 1. Evidence, contracts, and providers | Stable source, evidence, reconciliation, projection, and artifact boundaries | Arbitrary source snapshots, replaceable providers, planning/resolved contracts, versioned outputs, reliable diagnostics |
| 2. Configuration and inspection | Declarative source, reconciliation, and structural customization | Multiple sources work together; common static sites need no source edits; users receive coverage, source maps, probe plans, and readiness gates |
| 3. Machine-readable providers | OpenAPI/Postman providers, discovery, and candidate output | Common machine-readable sources contribute evidence without privileged authority and can produce provenance-aware specifications |
| 4. Public extension API | Supported third-party providers and plugins | Proprietary source kinds and behavior contribute through canonical evidence and artifacts without forks |
| 5. Runtime and delivery breadth | Broader protocols, reporters, and integrations | More request styles, authentication flows, CI outputs, change reports, dashboards, and optional browser rendering |

## Recommended release strategy

Do not wait for all five phases before making the repository public. A practical release progression is:

1. **Developer preview after Phase 1**: the source, evidence, reconciliation, contract-projection, and artifact interfaces are visible and feedback can influence them before they become stable.
2. **Public beta after Phase 2**: users have multi-source configuration, reconciliation/readiness policies, diagnostics, profiles, and explicit contract-source escape hatches.
3. **First stable release after Phase 3 or early Phase 4**: common machine-readable formats work and the core public contracts can receive semantic-versioning guarantees.
4. **Ecosystem releases during Phase 4**: adapters and runtime extensions can develop independently.
5. **Incremental capability releases during Phase 5**: each subfeature ships only when its tests, safety behavior, and documentation are complete.

## Definition of success

The project succeeds as a public tool when:

- Common evidence-source formats work with minimal setup.
- Any number of source snapshots can coexist without being silently merged or assigned implicit authority.
- Unfamiliar source kinds and formats fail transparently and diagnostically.
- Most layout differences can be handled through profiles and bounded configuration.
- Truly custom sources and structures can be supported through small providers/adapters rather than repository forks.
- Runtime-specific behavior can be extended without bypassing safety, evidence, validation, and redaction guarantees.
- The project makes clear distinctions among declared claims, scoped observations, human decisions, and derived conclusions regardless of source kind.
- Every resolved fact identifies its contributing evidence and applied reconciliation basis.
- Publication readiness remains distinct from extraction success, execution success, and contract resolution.
- Users can trust that “unknown” means unknown rather than inferred success.

The goal is not universal scraping or automatic truth selection. The goal is a dependable evidence-reconciliation and runtime-validation engine with useful built-in providers, honest uncertainty, traceable resolution, and well-designed escape hatches.
