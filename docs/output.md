# Output

Every file the validator writes and how to read it. Start with `run-review.md`, which links to a `review.md` for each operation. Scripts should start with `manifest.json`.

- [Files](#files)
  - [Run catalogs](#run-catalogs)
  - [Plans, provenance, and coverage](#plans-provenance-and-coverage)
  - [Candidate OpenAPI document](#candidate-openapi-document)
  - [Generator input](#generator-input)
  - [Endpoint report](#endpoint-report)
- [Readiness gates](#readiness-gates)

## Files

```text
validation-output/
├── manifest.json                 run entry point: versions, sources, providers, warnings, artifact references
├── sources.json                  configured sources and their page/collection snapshots
├── evidence-ledger.json          every claim, with the source or request behind it
├── claim-groups.json             claims about the same fact, grouped
├── source-conflicts.json         claim disagreements and operation-set differences
├── inventory.json                operation catalog with links to every endpoint artifact
├── discovery.json                per-source acquisition, provider/adapter/profile selection, diagnostics
├── extraction-coverage.json      concrete extraction coverage per source, input, and operation
├── findings.json                 every finding of the run, with operation context
├── decisions.json                every review decision of the run, with operation context
├── plugins.json                  loaded plugins, their extensions, and recoverable plugin failures (with plugins only)
├── release-readiness.json        gate results and the overall outcome
├── run-review.md                 human starting point for the run
├── index.json                    compatibility index for older consumers
├── schemas/                      published JSON schemas for every artifact above
├── openapi/                      optional candidate specification (openapiOutput / --openapi-output)
│   ├── generated.yaml
│   ├── provenance.json
│   └── unresolved.json
└── endpoints/
    └── get-catalog-item/
        ├── planning-contract.json    reconciled contract the requests were planned from
        ├── resolved-contract.json    the same contract with run-time evidence and decisions
        ├── probe-plan.json       reviewable pre-execution plan, also in dry-run mode
        ├── source-map.json       contract facts → evidence, sources, and reconciliation rules
        ├── response-catalog.json documented and observed response variants
        ├── openapi-input.json        input for OpenAPI generators
        ├── report.json               compact diagnostic summary
        ├── review.md                 human review of the operation, with its source conflicts
        ├── evidence/
        │   ├── index.json
        │   └── <execution-id>.json
        └── debug/
            └── source.json       unstable parser provenance
```

### Run catalogs

`source-conflicts.json` is the complete list of disagreements. `sourceConflicts` holds facts that sources, or a source and the API, state differently, with the evidence for each value. `operationSetConflicts` holds operations that only some sources document. The `review.md` of each operation shows its entries from `sourceConflicts` with the sources that state each value.

In `findings.json` and `decisions.json` (catalog schema 2.0.0), `id` is unique across the run: `<endpointSlug>/<reportId>`. `reportId` is the item's ID inside its endpoint `report.json`, which is unique only within that operation, so join catalog items to reports on `endpointReport` and `reportId`.

### Plans, provenance, and coverage

`probe-plan.json` lists the redacted baseline request, each planned case with the parameter it changes, its expectation and supporting evidence, whether the safety policy lets it run (`executable`, or `blocked` for dry-run, unresolved placeholders, or write methods), the cases left out by bounded selection, and disabled probe families. Planning and execution share one safety decision, so the plan states exactly which requests a run sends. Each plan is written before any of its requests is sent.

`source-map.json` maps every fact of the operation's planning and resolved contracts, by JSON pointer, to the ledger evidence behind it, that evidence's source snapshot and configured source, its modality and pointer into the source, and the reconciliation rules applied. Consumers should use it instead of `debug/source.json`.

`extraction-coverage.json` reports parameter and response completeness, explicit, structural, and unresolved response paths, request examples, reproducible baselines, tested claims, extraction warnings, and the configuration or provider each gap needs, for every source, input, and operation. It deliberately has no aggregate quality score.

`response-catalog.json` keeps two lists apart. `documented` holds the response variants sources declare (status code, range, `default`, or `unspecified` for prose), with media types, schema or fields, a compact sample, and ledger evidence IDs. `observed` holds what executions returned, grouped by HTTP status, acceptance class (`accepted`, `application-error`, `rejected`, `unknown`), media type, and application status, with the observed structure, conditional fields, a compact sample, and links to execution evidence. An observation names a documented variant only when its status and media type fall within it. The summary lists documented-only and observed-only statuses. Large payloads appear only as structure and bounded samples.

### Candidate OpenAPI document

With `"openapiOutput": { "enabled": true }` (optional `title` and `version`) or `--openapi-output`, the run also writes a candidate OpenAPI 3.1 package projected from the resolved contracts:

- `openapi/generated.yaml` is labeled a candidate in its header and `info`. It contains only selected facts. Requiredness comes only from documented evidence, and documented response statuses are written as declared; prose documentation without a status becomes a `2XX` response.
- `openapi/provenance.json` gives every operation, parameter, request body, response, and security requirement (by JSON pointer) its ledger evidence, the reconciliation rules that selected it, whether a human decision was involved, and any named deterministic projection rule.
- `openapi/unresolved.json` lists what was not projected: conflicting evidence, facts the contract cannot express, undocumented statuses observed at run time (with their executions), undeclared path parameters, missing responses, circular schemas, prose-only authentication, conflicting security schemes, and parameter enums whose values do not match the declared type.

### Generator input

`openapi-input.json` is the primary interface for generators that apply their own projection rules. It is serialized without presentation whitespace and contains normalized operation/authentication facts, parameters, response fields, response variants, deviation-only response observations, conditional behavior, verified behavior, findings, source conflicts, decisions, and evidence references. Synthetic array-item records are collapsed into `itemsType` on their array field.

Documented response fields carry a conservative `presence` classification: explicitly documented `required` or `optional`, documented `conditional`, runtime-only `always-observed`, or `unknown`. Runtime observations do not silently become OpenAPI requirements. Conditional parent classifications also apply to their descendants.

`responseVariants` summarizes response shapes discovered for accepted responses and for application errors returned with successful HTTP status codes. This lets an OpenAPI generator model HTTP-200 success/error bodies without loading raw probe evidence. `responseObservations` contains only deviations and conditional roots; it does not repeat the complete observed response-field inventory.

Application-error variants keep `documentedStatuses` separate from runtime `observedStatuses`. Their `observedSchema` is supported only by the listed evidence executions and must not be assumed for documented statuses that have not been observed.

When exactly one recognized credential parameter is documented in an OpenAPI-supported location, `authentication.scheme` normalizes it as an `apiKey` scheme with its source `in` and `name`. The parameter remains in the normalized parameter list as source evidence.

### Endpoint report

`report.json` is a compact diagnostic summary and does not embed response payloads. Important sections are:

```text
operation
applicationStatus
probeSummary
executions[].result
executions[].structuralChanges
executions[].evidenceRef
findings
sourceConflicts
decisions
responseObservations
responseVariants
evidenceIndex
```

`sourceConflicts` in `report.json` and `openapi-input.json` covers only differences between documentation and a Postman collection. Use `source-conflicts.json` for all of them.

Report/index schema version is `6`; `openapi-input.json` schema version is `1`. Unknowns and human-review items use one canonical `decisions` collection. Resolved `humanDecisions` supplied by a matching `manualOverrides` entry take precedence in the compact contract, followed by runtime observations, documentation, and Postman evidence.

Each execution has one combined raw artifact under `evidence/`. Parsed JSON replaces duplicate JSON `bodyText`; non-JSON bodies retain `bodyText`. Stable fact-level provenance lives in `source-map.json`; `debug/source.json` keeps unstable parser details.

## Readiness gates

`release-readiness.json` evaluates publication readiness separately from execution success: an operation whose probes all pass can still require review. Gates:

| Gate | Default when unmet |
|---|---|
| `resolved-contract` | review-required |
| `runtime-validation` | blocked for failures; review-required when untested or indeterminate |
| `high-severity-findings` | blocked |
| `pending-decisions` | review-required |
| `source-conflicts` | review-required |
| `response-extraction` | review-required |
| `reproducible-baseline` | review-required |

Configure gates under `readiness.gates` with `enabled` and `unmet` (`review-required` or `blocked`). `runtime-validation` cannot be disabled: untested or indeterminate runtime validation always requires review, and no exception waives it. An exception may waive a known runtime failure. Approved exceptions name the `operation` (`GET /path` or an operation ID), the `gate`, a `reason`, the approver (`approvedBy`), and at least one supporting reference:

```json
{
  "readiness": {
    "exceptions": [{
      "operation": "GET /v1/widgets/{id}/thumbnail",
      "gate": "response-extraction",
      "reason": "Binary response; the schema is documented in the media guide.",
      "approvedBy": "api-review-board",
      "references": ["https://tracker.example.test/API-42"]
    }]
  }
}
```

An excepted gate is reported as `excepted` with the exception and the outcome it would otherwise have had. Exceptions that match nothing are listed in `unusedExceptions` and raise a manifest warning. Release readiness schema version is `1.2.0`.
