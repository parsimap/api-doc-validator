# API Documentation Validator

A conservative Node.js crawler and evidence collector for validating API documentation against observed runtime behavior. Documentation, Postman, and runtime responses are treated as evidence sources, not automatic contract truth.

## Version 0.4.0 architecture

The validator is split into two boundaries:

```text
HTML / docs format
      ↓
format-specific extraction
      ↓
Normalized EndpointContract
      ↓
generic probes + runtime execution
      ↓
acceptance classification
      ↓
canonical response observation
      ↓
baseline-relative structural diff
      ↓
optional machine-readable semantic assertions
      ↓
evidence report for human review / OpenAPI generation
```

Nothing below the normalized contract layer needs to know whether an endpoint belongs to catalog, billing, search, notifications, or another service.

Declared JSON scalar types are applied to documented examples, defaults, bounds, and enum values before the normalized contract is used. For example, a documented boolean `false` and integer enum `0 | 1` are stored as `false` and `[0, 1]`, not as strings. The same normalization applies to documented response-field examples and manual overrides.

### Conservative hierarchy resolution

Response hierarchy is now based on explicit documented paths and DOM/list structure. Documentation order by itself is never used as parent evidence. If a field has no explicit or structural hierarchy evidence, it is retained as:

```json
{
  "name": "status",
  "path": null,
  "pathConfidence": "unresolved"
}
```

Runtime evidence may later resolve an unresolved application-status field by a unique/top-level field name, but the documented contract is not silently rewritten.

### Application-status classification

The generic acceptance engine supports configurable application-status vocabularies:

```json
{
  "acceptance": {
    "applicationStatus": {
      "fieldNames": ["status"],
      "successValues": ["OK"],
      "failureValues": ["UNAUTHORIZED", "ERROR"]
    }
  }
}
```

A returned application status is classified as `known-success`, `known-failure`, or `unknown-status`. Unknown literals remain evidence and produce an indeterminate validation result instead of being treated as success or failure.

Successful-response semantic assertions are evaluated only after a request is classified as accepted. Expected negative probes such as required-parameter omission can therefore be confirmed without evaluating unrelated success-response assertions against error payloads.

### Overall execution result

The overall result vocabulary is:

```text
pass
fail
indeterminate
execution-error
```

`acceptance: unknown` can no longer produce `pass`.

### Compact semantic observations

Semantic assertions retain only compact evidence such as match counts, observed types, array lengths, and small scalar samples. Full response arrays/objects remain in the raw response archive rather than being duplicated into `report.json`.


## Key v0.4.0 behavior

### Canonical response paths

Array containers and array items are now different paths:

```text
items                       array
items[]                     object
items[].groups                array
items[].groups[]              object
items[].groups[].details        array
items[].groups[].details[]      object
```

This prevents false type conflicts caused by treating `items[]` as both the array itself and an item inside the array.

Documented response fields also carry `pathConfidence` and structured `pathSegments` metadata. Example values are never used to construct paths.

### Three validation layers

Every probe is processed through three independent layers.

1. **Generic contract checks**
   - request executed or failed;
   - HTTP response received;
   - application-level acceptance/rejection;
   - JSON parse/basic documented response checks.

2. **Structural observations**
   - added response paths;
   - removed response paths;
   - type changes;
   - array-length changes;
   - scalar value-path changes;
   - absolute per-execution array cardinalities.

   Structural differences are observations only. They are not interpreted as semantic correctness by themselves.

3. **Semantic assertions**
   - evaluated only when documentation can be normalized into a conservative machine-readable assertion;
   - assertion engine is generic and does not know endpoint semantics.

Supported assertion operations currently include:

```text
fieldAbsent
fieldPresent
equals
notEquals
typeEquals
valueIn
valueNotIn
arrayLengthEquals
arrayMinLength
arrayMaxLength
```

### Generic probes

The baseline is the documented example. Additional bounded probes are generated only from normalized documented evidence:

- optional parameter omission → expected accepted;
- required parameter omission → expected rejected;
- boolean documented values → expected accepted;
- documented enum values → expected accepted;
- deterministic invalid enum value → expected rejected (same-type out-of-range values for numeric parameters, a string sentinel otherwise);
- documented minimum/maximum values → expected accepted.

Probe selection is fair across probe families before applying the configured per-endpoint cap, so one large enum or optional-parameter set cannot starve boundary/negative probes.

### Rich execution state

Reports no longer rely on a single `pass` value. Each execution records independent states such as:

```json
{
  "execution": {
    "result": "completed",
    "httpStatus": 200,
    "jsonParsed": true
  },
  "acceptance": {
    "result": "accepted"
  },
  "expectation": {
    "result": "confirmed",
    "expected": "accepted",
    "observed": "accepted"
  },
  "basicContract": {
    "result": "confirmed"
  }
}
```

A required-parameter omission can therefore be a successful validation probe when the server correctly rejects it.

### Structural comparison

Every accepted JSON probe is compared to the accepted baseline. Example evidence:

```json
{
  "baseline": "documented-example-1",
  "completed": true,
  "sameStructure": false,
  "removedPaths": [
    "items[].groups[].details"
  ],
  "addedPaths": [],
  "typeChanges": [],
  "arrayLengthChanges": [],
  "changedValuePaths": []
}
```

The validator records this without claiming why the field changed.

Absolute array cardinality observations are also retained, so a probe such as `limit=2` can record an observed item count without assuming an exact semantic relationship.

### Conservative documentation completeness

The extracted contract contains:

```json
{
  "sourceCompleteness": {
    "parameters": { "status": "complete" },
    "responses": { "status": "complete" },
    "semantics": { "status": "partial" }
  }
}
```

If response-path extraction is incomplete, `undocumented-output` findings are suppressed rather than inferred from incomplete documentation.

This is especially important for older/non-migrated pages.

### Postman matching

Postman requests and documentation operations are matched by canonical operation identity:

```text
HTTP_METHOD + normalized pathname
```

These all match the same documented operation:

```text
GET https://api.example.test/catalog/item?details=true
GET {{baseUrl}}/catalog/item/
GET {{base-url}}/{{catalog}}/item
GET /catalog/item
```

Unresolved Postman path variables are treated as one-segment wildcards during matching, while HTTP method and segment count must still match. This avoids hard-coding service names into the matcher.

Postman query evidence is collected from both structured Postman URL data and raw URLs. Explicit literal lists in Postman parameter descriptions such as `Values: json, csv, xml` are also retained as supporting evidence. Parameter-set differences and Postman values outside documented enums are reported as source conflicts, not automatically treated as contract truth.

Reports distinguish `postmanSource.status = unavailable`, `supplied-unmatched`, and `matched`.

## Requirements

- Node.js 20+
- npm
- TypeScript is installed as a development dependency and compiled automatically by `npm start` and `npm test`.

## Install

```bash
npm install
cp validator.config.example.json validator.config.json
cp .env.example .env
```

For an API-key-protected service:

```env
API_KEY=...
API_REFERER=...
```

Configured authentication values replace documented placeholders such as `YOUR_API_KEY` and are redacted from generated evidence.

## Analyze selected pages

Single page:

```bash
npm start -- \
  --config validator.config.json \
  --page "https://docs.example.test/reference/example/"
```

Relative paths are supported:

```bash
npm start -- \
  --config validator.config.json \
  --page "/docs/Catalog%20APIs/item/"
```

Multiple pages:

```bash
npm start -- \
  --config validator.config.json \
  --page "/docs/Catalog%20APIs/item/" \
  --page "/docs/Catalog%20APIs/categories/"
```

## Analyze the whole documentation site

If no pages are selected, recursive site crawl remains the default:

```bash
npm start -- --config validator.config.json
```

If the config contains selected pages and a one-off whole-site run is needed:

```bash
npm start -- --config validator.config.json --all
```

## Dry run

```bash
npm start -- \
  --config validator.config.json \
  --page "/docs/Catalog%20APIs/item/" \
  --dry-run
```

Dry-run performs extraction and planning without runtime API calls.

## With Postman evidence

```bash
npm start -- \
  --config validator.config.json \
  --postman ./api.postman_collection.json
```

## Output

```text
validation-output/
├── index.json
├── discovery.json
└── endpoints/
    └── get-catalog-item/
        ├── openapi-input.json
        ├── report.json
        ├── review.md
        ├── evidence/
        │   └── <execution-id>.json
        └── debug/
            └── source.json
```

`openapi-input.json` is the primary interface for OpenAPI generation. It is serialized without presentation whitespace and contains normalized operation/authentication facts, parameters, response fields, response variants, deviation-only response observations, conditional behavior, verified behavior, findings, source conflicts, decisions, and evidence references. Synthetic array-item records are collapsed into `itemsType` on their array field.

Documented response fields carry a conservative `presence` classification: explicitly documented `required` or `optional`, documented `conditional`, runtime-only `always-observed`, or `unknown`. Runtime observations do not silently become OpenAPI requirements. Conditional parent classifications also apply to their descendants.

`responseVariants` summarizes response shapes discovered for accepted responses and for application errors returned with successful HTTP status codes. This lets an OpenAPI generator model HTTP-200 success/error bodies without loading raw probe evidence. `responseObservations` contains only deviations and conditional roots; it does not repeat the complete observed response-field inventory.

Application-error variants keep `documentedStatuses` separate from runtime `observedStatuses`. Their `observedSchema` is supported only by the listed evidence executions and must not be assumed for documented statuses that have not been observed.

When exactly one recognized credential parameter is documented in an OpenAPI-supported location, `authentication.scheme` normalizes it as an `apiKey` scheme with its source `in` and `name`. The parameter remains in the normalized parameter list as source evidence.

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

Report/index schema version is `6`; `openapi-input.json` schema version is `1`. Unknowns and human-review items use one canonical `decisions` collection. Resolved `humanDecisions` supplied by a matching `manualOverrides` entry take precedence in the compact contract, followed by runtime observations, documentation, and Postman evidence.

Each execution has one combined raw artifact under `evidence/`. Parsed JSON replaces duplicate JSON `bodyText`; non-JSON bodies retain `bodyText`. Full parser provenance remains available only in `debug/source.json`.

## Safety

- GET/read-oriented requests remain the default execution boundary.
- Write methods are blocked unless explicitly enabled.
- Probes are deterministic and bounded.
- No authentication-bypass testing is generated.
- No broad fuzzing or random high-volume combinations are generated.
- Per-host pacing and low default concurrency limit accidental load.
- Unresolved credentials cause execution to be skipped.
- API keys, tokens, authorization values, cookies, and configured secrets are redacted.
- JSON and text output is recursively sanitized at the shared serialization boundary, including credentials embedded in nested URLs, structured evidence entries, and serialized request bodies.

## Older/non-migrated pages

The migrated semantic-section parser remains one documentation adapter. Older table-based and generic pages continue through fallback extraction.

When fallback extraction cannot reconstruct a contract reliably, the result is marked partial/unavailable. The generic validation engine does not fabricate missing response paths or semantics.

`manualOverrides` remains available for known exceptions.

## Verification

```bash
npm run check
npm test
```

The unit suite covers canonical array/container paths, nested documented response hierarchy, response diffs, generic semantic assertions, positive/negative probe generation, application-level acceptance, Postman operation matching, incomplete-documentation gating, redaction, page selection, and curl request reconstruction.
