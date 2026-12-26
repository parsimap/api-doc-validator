# How it works

What the validator does with your sources, stage by stage: how it reads them, compares them, tests the API, and judges the responses. You do not need this page to use the validator; read it when you want to know why a result came out the way it did.

- [The pipeline](#the-pipeline)
- [Reading the sources](#reading-the-sources)
  - [Canonical response paths](#canonical-response-paths)
  - [Conservative hierarchy resolution](#conservative-hierarchy-resolution)
  - [Conservative documentation completeness](#conservative-documentation-completeness)
  - [Pages that document several operations](#pages-that-document-several-operations)
  - [Pages the default adapter cannot read](#pages-the-default-adapter-cannot-read)
- [Matching sources to operations](#matching-sources-to-operations)
  - [Postman matching](#postman-matching)
  - [Operation corroboration](#operation-corroboration)
  - [Operations without a contract](#operations-without-a-contract)
- [Testing the API](#testing-the-api)
  - [Generic probes](#generic-probes)
  - [Three validation layers](#three-validation-layers)
  - [Structural comparison](#structural-comparison)
  - [Compact semantic observations](#compact-semantic-observations)
- [Judging the result](#judging-the-result)
  - [Application-status classification](#application-status-classification)
  - [Rich execution state](#rich-execution-state)
  - [Overall execution result](#overall-execution-result)

## The pipeline

Each source format is read by its own extractor. Everything after that works on one normalized contract, so nothing below that layer needs to know which service or documentation format an endpoint came from.

```text
registered sources
      ↓
format-specific extraction
      ↓
claims, each linked to its evidence
      ↓
comparison and reconciliation across sources
      ↓
one normalized contract per operation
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

Declared JSON scalar types are applied to documented examples, defaults, bounds, and enum values before the normalized contract is used. For example, a documented boolean `false` and integer enum `0 | 1` are stored as `false` and `[0, 1]`, not as strings. The same normalization applies to documented response-field examples and manual overrides. Parameter-table `Minimum` / `Maximum` columns become the parameter's bounds and drive `documented-boundary` probes; a cell that says there is no bound (`-`, `n/a`, `none`, or empty) is left out, and text that is not a number of the declared type is kept as written. Only a finite numeric bound becomes a boundary probe; any other bound is listed under `omitted` in `probe-plan.json` for review and is never sent.

Sources such as Postman carry every query value as text. When every source that declares a parameter's type agrees on `integer`, `number` or `boolean`, reconciliation compares a value in its exact canonical text form (`"2"`, `"true"`) as the typed value, so it agrees with a documented `2` or `true`. Other text (`"02"`), genuinely different values, and conflicting type declarations remain source conflicts, and every evidence item keeps its original value.

## Reading the sources

### Canonical response paths

Array containers and array items are different paths:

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

### Conservative hierarchy resolution

Response hierarchy is based on explicit documented paths and DOM/list structure. Documentation order by itself is never used as parent evidence. If a field has no explicit or structural hierarchy evidence, it is retained as:

```json
{
  "name": "status",
  "path": null,
  "pathConfidence": "unresolved"
}
```

Runtime evidence may later resolve an unresolved application-status field by a unique top-level field name, but the documented contract is not silently rewritten.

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

Explicit response-field definitions outrank JSON examples. When the field definitions are complete, adding a response example never weakens comparison: the fields remain the basis for type checks and `undocumented-output` detection. If the example has paths the fields lack, or types they contradict, a `resolve-response-example-disagreement` decision lists them, and the schema is not changed. A container is documented when its contents are: `items[].id` documents `items[]`, and any documented field documents the response root `$`.

### Pages that document several operations

A page can document several operations while its parameter and response sections belong to none of them alone, such as a page with GET and POST examples for one endpoint above a single parameter table. Every operation the page documents gets those sections, marked as shared:

- Without `html.endpointSelector`, a request example for the selected operation's path with another method makes that method an operation of the page. Each operation keeps only its own request examples. An example for another path stays excluded (`REQUEST_EXAMPLE_OPERATION_MISMATCH`), because the page may only refer to an operation documented elsewhere; it is listed as an operation without a contract. When each operation's request examples sit in an element of their own, such as one tab per method, that element is the operation's own section, so the response examples inside it stay with that operation. Request examples that are plain siblings leave the whole page shared.
- With endpoint blocks, each block also gets the page sections outside every block. A block's own parameter wins over a shared parameter with the same name and location, and its response field wins over a shared field at the same path. A parameter shown only in the block's example query string can take its type, required status, and description from a compatible shared parameter. The example supplies the value and can settle a location the table leaves unspecified. Parameters with different declared locations remain separate.
- Evidence from a shared section carries the metadata `html:section-scope: shared` in the evidence ledger.
- A parameter location can differ by method: one table may describe a query parameter for GET and a body field for POST. When several operations share a section, a location is taken only from the section itself, the operation's path template, or the operation's own request example. Otherwise it is recorded as unresolved instead of defaulting to `query`. Planning withholds an unresolved location, so no probe sends that parameter in an assumed place. Another source can settle it: when every claim from other evidence about the same operation and parameter name (a Postman request, an OpenAPI document, a contract file, an override, or an extension) states one location, and that claim's own group agrees, the parameter takes that location. The reconciliation basis records the rule `core:located-claim-settles-unknown-location` and the settling evidence, and the located claims' other facts fill in what the page leaves out. If those claims state different locations, or a located claim is itself in conflict, the location stays unresolved. A located fact that contradicts the page, such as a different type, stays unresolved too. Evidence IDs and claim groups do not change. A Postman request carries no claim for a JSON body field, so it can settle a query, header, or path location but not `body`.
- The info diagnostic `SHARED_PAGE_SECTIONS` counts the operations, the shared parameters and response fields, and the locations left unresolved.

### Pages the default adapter cannot read

The default documentation adapter reads pages by their headings and sections. Table-based and generic pages that it does not recognize go through fallback extraction.

When fallback extraction cannot reconstruct a contract reliably, the result is marked partial/unavailable. The generic validation engine does not fabricate missing response paths or semantics.

`manualOverrides` handles known exceptions. For pages no adapter can read, prefer an [explicit contract file](configuration.md#explicit-contract-files) or [profile and HTML settings](configuration.md#site-profiles-and-html-settings); run [`inspect`](cli.md#inspect-a-documentation-source) to see which applies.

## Matching sources to operations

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

A Postman request that matches no documented operation is not dropped. Like any operation that a source identifies but no source supplies a contract for, it is listed, and a request is planned only when its evidence is safe to send; see [Operations without a contract](#operations-without-a-contract).

Each endpoint report's `postman` object tells the three cases apart:

| Case | `postman` |
|---|---|
| No collection supplied | `{ "available": false, "matched": false, "matchCount": 0 }` |
| Collection supplied, no request matched | `{ "available": true, "matched": false, "matchCount": 0 }` |
| Collection supplied and matched | `{ "available": true, "matched": true, "matchCount": 1, "matchedOperation": "GET /api/widgets", ... }` |

A matched summary also carries `rawPaths`, `resolvedPath` and any `parameterDifferences`.

### Operation corroboration

Every operation in `inventory.json` names the configured sources that supply its complete method-and-path identity. `corroboration` is `single-source` or `multiple-sources`, or `unattributed` when no configured source supplies one, such as an operation whose identity comes only from a manual override. Manual overrides are not configured sources: they neither corroborate an operation nor take part in operation-set comparison. `run-review.md` shows the same status and source IDs in the operations table.

When a run acquires at least two configured sources, `source-conflicts.json` records an entry in `operationSetConflicts` for an operation present in only part of that source set. Each entry names the supporting sources, the sources where the operation is absent, and the supporting identity evidence. The comparison uses configured sources, not provider snapshots, so two HTML pages from one documentation crawl do not count as two corroborating sources or disagree merely because each page documents a different endpoint. Before comparing, each operation is reduced to a route shape: its method, and its path with placeholder names erased, repeated slashes collapsed and any trailing slash removed, so `/users/{id}` and `/users/{userId}/` have the same shape. Each entry's `kind` says how the missing sources differ, judged against what they do document:

- `outside-coverage`: the route is outside what the missing source covers. Sources that each document part of an API differ this way, which says nothing against the operation. `requiresReview` is `false`, and the entry does not affect readiness.
- `missing-in-coverage`: the missing source declares coverage of the route (see below) but does not document the operation.
- `method-difference`: the missing source documents the route with other methods only, so the sources disagree about the methods it accepts.
- `spelling-difference`: the missing source documents the same method and route under another spelling. It is probably the same operation, but each spelling's contract is built without the other source's evidence.

A source covers the routes it documents unless it declares `coverage.paths`: globs over paths, such as `"coverage": { "paths": ["/orders/*"] }`, where `*` matches any run of characters and placeholder names do not matter. With a declaration, an operation on a covered route that the source lacks is `missing-in-coverage`, and one on a route outside the declaration is `outside-coverage`, even when the source documents nothing else on that route.

`relatedOperationIds` lists the missing source's operations on the same route. An operation that differs in more than one way gets one entry per kind. An entry with `requiresReview: true` makes that operation's `source-conflicts` readiness gate require review, and only those entries count toward `SOURCE_CONFLICTS` and the conflict counts in `discovery.json` and `manifest.json`. Disagreements about what one operation documents, such as a type or an enum the sources state differently, are claim-group conflicts in `sourceConflicts`, not operation-set conflicts.

### Operations without a contract

Any source can identify an operation by method and path without supplying its contract. A Postman request may match no documented operation. A documentation page may show a request example for a path it does not otherwise document, or an endpoint block may show an example for another operation. The same rule applies to every source kind: the operation is listed, not dropped, and its contract is projected from the reconciled evidence that describes it, such as the query parameters, examples, and allowed values in a Postman request.

A request is planned for such an operation only when that projection is safe to send. Otherwise the operation gets a `planningBlock`, and no request is planned or sent for it, even with `allowWriteMethods`:

| `planningBlock.code` | When |
|---|---|
| `CONCRETE_PATH` | A path segment looks like a concrete value rather than a template, such as `42`, a UUID, a hex ID, `:id` or `<id>`. This rule applies to every operation, documented ones included. Segments of the `apiBaseUrl` path, such as `2` in `https://api.example.com/2/`, and every segment of a route that an OpenAPI document or contract file declares, such as `/status/404`, are literal; a digit-only segment is not exempt by its position. `planning.concretePathSegmentPatterns` adds regular expressions that also mark a whole segment as concrete, for example `["^acct_[A-Za-z0-9]{8,}$"]` for prefixed record IDs; these patterns apply even to declared routes. |
| `PARAMETER_LOCATION_UNKNOWN` | The sources do not settle where a parameter goes, for example because two sources state different locations. |
| `NO_REQUEST_BODY_EVIDENCE` | The operation takes request-body fields or uses `POST`, `PUT`, or `PATCH`. No source supplies request-body evidence for an operation without a contract, and request bodies are not synthesized. |
| `PARAMETER_VALUE_UNKNOWN` | No evidence gives a value (an example, a default, or an allowed value) for a path template, such as `{id}`, or for a required parameter, so no reproducible request can be built. |
| `OPERATION_CONTRACT_UNAVAILABLE` | The evidence describes no parameters at all. |

For a blocked operation:

- `inventory.json` gives the code, the reason, and the IDs of the sources that identify it.
- `run-review.md` lists it under `Operations not planned`, with the code.
- Its probe plan has no cases, and its `blockedReason` gives the full reason.
- Its `planning-contract.json` and its entry in `discovery.json` say `executable: false`.
- Release readiness treats it like any operation that was not run: `review-required`.

A planned operation without a contract is executed like a documented one. `allowWriteMethods` still applies on its own, and its `corroboration` shows how many configured sources identify it.

An identity whose path is a concrete example of a documented template, such as `/items/42` for `/items/{id}`, belongs to that documented operation and is not listed separately. Other concrete paths are listed as written, never turned into templates. To validate a blocked operation, document it with its own parameter and response sections (for example, with `html.endpointSelector`), or supply a contract file for it.

## Testing the API

### Generic probes

The baseline is the documented example. When a source has no request example (an OpenAPI operation, for instance), the baseline is synthesized from the documented method, path, and parameters, and keeps the `documented-example-1` case ID. For a required body, the built-in request builder can fill a bodyless request from a documented JSON example that matches its `Content-Type`. When the header is absent, the builder sets it to the example's media type. The plan selects the first request that carries a body and reports a required-body block if none can be built. A page that shows a request example the extractor could not parse, or that names several candidate operations, gets no synthesized baseline: its plan is blocked with the reason, and no request is sent until a manual contract with `requestExamples`, `html.endpointSelector`, or an adapter identifies the request. Additional bounded probes are generated only from normalized documented evidence:

- optional parameter omission → expected accepted;
- required parameter omission → expected rejected;
- boolean documented values → expected accepted;
- documented enum values → expected accepted;
- deterministic invalid enum value → expected rejected (same-type out-of-range values for numeric parameters, a string sentinel otherwise);
- documented minimum/maximum values → expected accepted.

Probe selection is fair across probe families before applying the configured per-endpoint cap, so one large enum or optional-parameter set cannot starve boundary/negative probes.

Probes never remove or alter a credential. A parameter carries a credential when its name is a configured `auth.query` / `auth.headers` name (or one an authentication provider owns), or when its documented value is a placeholder such as `YOUR_API_KEY` or `{{apiKey}}`. Every built-in and plugin probe's actual request is compared with the baseline: a probe that removes, adds or changes a credential query parameter or header (for example a required-omission probe for `key`, or a plugin probe that drops `Authorization` while naming another parameter as its basis) is listed under `omitted` in `probe-plan.json` with the reason, and is never sent. Configured schemes count by the header or query parameter they resolve to. When the baseline still carries an unresolved placeholder, no probe that would drop it is planned either.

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

For conditional assertions, `when.notEquals` is false when the named request parameter is missing; it only matches a present value that differs from the documented value.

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

### Compact semantic observations

Semantic assertions retain only compact evidence such as match counts, observed types, array lengths, and small scalar samples. Full response arrays/objects remain in the raw response archive rather than being duplicated into `report.json`.

## Judging the result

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

Name-based status selection considers only top-level object fields. To use nested fields or fields in array items, set `acceptance.applicationStatus.fieldPaths`, for example `["[].status"]` or `["result.status"]`. Root-array paths also accept the `$[].status` spelling. These global paths apply only to endpoints with a matching documented field or response example. Endpoints without a match keep their existing status criterion or HTTP-only acceptance. For a matching endpoint, a missing runtime status or disagreeing observed values makes classification indeterminate.

Successful-response semantic assertions are evaluated only after a request is classified as accepted. Expected negative probes such as required-parameter omission can therefore be confirmed without evaluating unrelated success-response assertions against error payloads.

### Rich execution state

Each execution records independent states such as:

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

### Overall execution result

The overall result vocabulary is:

```text
pass
fail
indeterminate
execution-error
```

`acceptance: unknown` never produces `pass`.
