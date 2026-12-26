# API Documentation Validator

**Register multiple sources for the same API and investigate where they disagree.** No source is authoritative by default. You can [register](#configured-sources) documentation sites, OpenAPI or Swagger files, Postman collections, and manual contracts, including multiple versions of the same source. Live API responses are evidence too.

For example, the reference guide might say that `limit` defaults to `20`, while the OpenAPI specification says `50`. The validator records the disagreement in `source-conflicts.json` so you can trace both claims, test a request without `limit`, and check which default the API is meant to provide.

- **Every reported fact can be traced** to the source or request behind it.
- **Gaps are reported, not guessed.** Documentation that cannot be read reliably is marked partial or unavailable.
- **Only read requests are sent by default,** and configured credentials are redacted from the output.
- **Plugins can extend it** through a documented, versioned API.

**Version 1.0.0** is the first public release. The npm package is `@parsimap/api-doc-validator`. The command is `api-doc-validator`. See the [changelog](CHANGELOG.md) for what’s included and the [versioning policy](CONTRIBUTING.md#versions) for compatibility guarantees.

**New here? Start with [Getting started](docs/getting-started.md)**, which runs a small example and shows how to validate your own API. This README is the reference.

- [Install](#install) and [configured sources](#configured-sources)
- [Output](#output), [readiness gates](#readiness-gates), and [exit status and CI](#exit-status-and-ci)
- [Safety](#safety) and the [security policy](SECURITY.md)
- [Plugins](#plugins) and the [extension API](docs/extension-api.md)
- [Contributing](CONTRIBUTING.md) and the [roadmap](ARCHITECTURE_AND_ROADMAP.md)

## Architecture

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

Declared JSON scalar types are applied to documented examples, defaults, bounds, and enum values before the normalized contract is used. For example, a documented boolean `false` and integer enum `0 | 1` are stored as `false` and `[0, 1]`, not as strings. The same normalization applies to documented response-field examples and manual overrides. Parameter-table `Minimum` / `Maximum` columns become the parameter's bounds and drive `documented-boundary` probes; a cell that says there is no bound (`-`, `n/a`, `none`, or empty) is left out, and text that is not a number of the declared type is kept as written. Only a finite numeric bound becomes a boundary probe; any other bound is listed under `omitted` in `probe-plan.json` for review and is never sent.

Sources such as Postman carry every query value as text. When every source that declares a parameter's type agrees on `integer`, `number` or `boolean`, reconciliation compares a value in its exact canonical text form (`"2"`, `"true"`) as the typed value, so it agrees with a documented `2` or `true`. Other text (`"02"`), genuinely different values, and conflicting type declarations remain source conflicts, and every evidence item keeps its original value.

### Conservative hierarchy resolution

Response hierarchy is now based on explicit documented paths and DOM/list structure. Documentation order by itself is never used as parent evidence. If a field has no explicit or structural hierarchy evidence, it is retained as:

```json
{
  "name": "status",
  "path": null,
  "pathConfidence": "unresolved"
}
```

Runtime evidence may later resolve an unresolved application-status field by a unique top-level field name, but the documented contract is not silently rewritten.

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


## Key behavior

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

For conditional assertions, `when.notEquals` is false when the named request parameter is missing; it only matches a present value that differs from the documented value.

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

Explicit response-field definitions outrank JSON examples. When the field definitions are complete, adding a response example never weakens comparison: the fields remain the basis for type checks and `undocumented-output` detection. If the example has paths the fields lack, or types they contradict, a `resolve-response-example-disagreement` decision lists them, and the schema is not changed. A container is documented when its contents are: `items[].id` documents `items[]`, and any documented field documents the response root `$`.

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

A Postman request that matches no documented operation is not dropped. Like any operation that a source identifies but no source supplies a contract for, it is listed, and a request is planned only when its evidence is safe to send; see [Operations without a contract](#operations-without-a-contract).

Each endpoint report's `postman` object tells the three cases apart:

| Case | `postman` |
|---|---|
| No collection supplied | `{ "available": false, "matched": false, "matchCount": 0 }` |
| Collection supplied, no request matched | `{ "available": true, "matched": false, "matchCount": 0 }` |
| Collection supplied and matched | `{ "available": true, "matched": true, "matchCount": 1, "matchedOperation": "GET /api/widgets", ... }` |

A matched summary also carries `rawPaths`, `resolvedPath` and any `parameterDifferences`.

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

### Operation corroboration

Every operation in `inventory.json` names the configured sources that supply its complete method-and-path identity. `corroboration` is `single-source` or `multiple-sources`, or `unattributed` when no configured source supplies one, such as an operation whose identity comes only from a manual override. Manual overrides are not configured sources: they neither corroborate an operation nor take part in operation-set comparison. `run-review.md` shows the same status and source IDs in the operations table.

When a run acquires at least two configured sources, `source-conflicts.json` records an entry in `operationSetConflicts` for an operation present in only part of that source set. Each entry names the supporting sources, the sources where the operation is absent, and the supporting identity evidence. The comparison uses configured sources, not provider snapshots, so two HTML pages from one documentation crawl do not count as two corroborating sources or disagree merely because each page documents a different endpoint. Before comparing, each operation is reduced to a route shape: its method, and its path with placeholder names erased, repeated slashes collapsed and any trailing slash removed, so `/users/{id}` and `/users/{userId}/` have the same shape. Each entry's `kind` says how the missing sources differ, judged against what they do document:

- `outside-coverage`: the route is outside what the missing source covers. Sources that each document part of an API differ this way, which says nothing against the operation. `requiresReview` is `false`, and the entry does not affect readiness.
- `missing-in-coverage`: the missing source declares coverage of the route (see below) but does not document the operation.
- `method-difference`: the missing source documents the route with other methods only, so the sources disagree about the methods it accepts.
- `spelling-difference`: the missing source documents the same method and route under another spelling. It is probably the same operation, but each spelling's contract is built without the other source's evidence.

A source covers the routes it documents unless it declares `coverage.paths`: globs over paths, such as `"coverage": { "paths": ["/orders/*"] }`, where `*` matches any run of characters and placeholder names do not matter. With a declaration, an operation on a covered route that the source lacks is `missing-in-coverage`, and one on a route outside the declaration is `outside-coverage`, even when the source documents nothing else on that route.

`relatedOperationIds` lists the missing source's operations on the same route. An operation that differs in more than one way gets one entry per kind. An entry with `requiresReview: true` makes that operation's `source-conflicts` readiness gate require review, and only those entries count toward `SOURCE_CONFLICTS` and the conflict counts in `discovery.json` and `manifest.json`. Disagreements about what one operation documents, such as a type or an enum the sources state differently, are claim-group conflicts in `sourceConflicts`, not operation-set conflicts.

### Pages that document several operations

A page can document several operations while its parameter and response sections belong to none of them alone, such as a page with GET and POST examples for one endpoint above a single parameter table. Every operation the page documents gets those sections, marked as shared:

- Without `html.endpointSelector`, a request example for the selected operation's path with another method makes that method an operation of the page. Each operation keeps only its own request examples. An example for another path stays excluded (`REQUEST_EXAMPLE_OPERATION_MISMATCH`), because the page may only refer to an operation documented elsewhere; it is listed as an operation without a contract. When each operation's request examples sit in an element of their own, such as one tab per method, that element is the operation's own section, so the response examples inside it stay with that operation. Request examples that are plain siblings leave the whole page shared.
- With endpoint blocks, each block also gets the page sections outside every block. A block's own parameter wins over a shared parameter with the same name and location, and its response field wins over a shared field at the same path. A parameter shown only in the block's example query string can take its type, required status, and description from a compatible shared parameter. The example supplies the value and can settle a location the table leaves unspecified. Parameters with different declared locations remain separate.
- Evidence from a shared section carries the metadata `html:section-scope: shared` in the evidence ledger.
- A parameter location can differ by method: one table may describe a query parameter for GET and a body field for POST. When several operations share a section, a location is taken only from the section itself, the operation's path template, or the operation's own request example. Otherwise it is recorded as unresolved instead of defaulting to `query`. Planning withholds an unresolved location, so no probe sends that parameter in an assumed place. Another source can settle it: when every claim from other evidence about the same operation and parameter name (a Postman request, an OpenAPI document, a contract file, an override, or an extension) states one location, and that claim's own group agrees, the parameter takes that location. The reconciliation basis records the rule `core:located-claim-settles-unknown-location` and the settling evidence, and the located claims' other facts fill in what the page leaves out. If those claims state different locations, or a located claim is itself in conflict, the location stays unresolved. A located fact that contradicts the page, such as a different type, stays unresolved too. Evidence IDs and claim groups do not change. A Postman request carries no claim for a JSON body field, so it can settle a query, header, or path location but not `body`.
- The info diagnostic `SHARED_PAGE_SECTIONS` counts the operations, the shared parameters and response fields, and the locations left unresolved.

## Requirements

- Node.js 22.19.0 or newer. For development, use a current patch of Node.js 22, 24, or 26.
- npm
- TypeScript is installed as a development dependency and compiled automatically by `npm start` and `npm test`.

## Install

Install the scoped package in your project and run its CLI. The unscoped npm package `api-doc-validator` belongs to a different project.

```bash
npm install --save-dev @parsimap/api-doc-validator
npm exec --no -- api-doc-validator --version
```

The examples below use a repository checkout. With the installed package, replace `npm start --` with `npm exec --no -- api-doc-validator`.

```bash
git clone https://github.com/parsimap/api-doc-validator.git
cd api-doc-validator
npm ci
cp validator.config.example.json validator.config.json
cp .env.example .env
```

Run `npm start -- --version` to print the validator version without loading a configuration. The same version appears in `manifest.json` under `tool.version` and in the default HTTP user agent.

The CLI loads `.env` by default. Use `--env <file>` to select another file:

```bash
npm start -- --config validator.config.json --env .env.staging
```

The default `.env` is optional and ignored when missing. A file named with `--env` must exist; a missing one stops the run with exit status 1 before any request is sent. Values already set in the process environment take precedence over the file.

**Breaking change:** `--env` replaces `--env-file`. Update existing commands. Node intercepts `--env-file` before the validator starts (including through `npm start` and the installed command), so the old spelling cannot be provided as a compatibility alias.

For an API-key-protected service:

```env
API_KEY=...
API_REFERER=...
```

Configured authentication values replace documented placeholders such as `YOUR_API_KEY` and are redacted from generated evidence. Every source records the example of a credential parameter (a sensitive name such as `key` or `token`, or a placeholder value such as `YOUR_API_KEY` or `{{apiKey}}`) as the same unresolved placeholder, `{{credential}}`. Placeholders from different sources therefore agree instead of conflicting, and no credential value is recorded as evidence. A parameter or header at a location the run's authentication writes (an `auth.query` or `auth.headers` name, an `api-key` name, `Authorization` for `bearer` and `basic`, or a plugin provider's `credentialNames`) is a credential parameter whatever it is called. A Postman collection that saves a literal credential there contributes only `{{credential}}`, takes no part in enum comparison, and the literal is redacted from every artifact like a configured credential.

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

## Configured sources

Simple configurations with `docsRoot`, `pages`, and `postmanCollection` keep working: they are read as one `documentation/html` source with ID `documentation` and one `collection/postman` source with ID `postman-collection`.

To register any number of sources, use a `sources` array instead. Each entry has a stable `id`, a namespaced `kind`, a `location`, and optional `label`, `revision`, `environment`, and `lineage` (`supersedes`, `derived-from`, …). Provider-specific settings stay on the source they configure. See [`validator.config.sources.example.json`](validator.config.sources.example.json).

| Kind | Provider | Location | Source-specific settings |
|---|---|---|---|
| `documentation/html` | `html-documentation` (adapter `html-semantic`) | Absolute documentation URL | `pages`, `maxPages`, `allow`, `deny`, `profile`, `html`, `adapter`, `openapiDiscovery`, `openapi` |
| `openapi/document` | `openapi-document` | Swagger 2.0 or OpenAPI 3.0/3.1 JSON or YAML file, or http(s) URL | `openapi` |
| `collection/postman` | `postman-collection` | Collection JSON file | — |
| `manual/contract` | `manual-contract` | Contract JSON file | — |
| `<vendor>/<kind>` | A [plugin](#plugins) evidence provider | File or http(s) URL, read by the core | — |

Any number of sources of the same kind may be configured, for example two collection exports or two specification releases; each keeps its own identity and content hash, and none outranks another.

`sources` cannot be combined with `docsRoot`, `pages`, or `postmanCollection`, nor with `--docs` or `--postman`; the validator stops with a migration message instead of guessing. Top-level `maxPages`, `allow`, and `deny` act as defaults for documentation sources.

Each `allow` and `deny` entry matches a crawled URL as plain text, unless it is written between slashes (`"/\\/v[12]\\//"`), in which case it is a case-insensitive regular expression. An invalid regular expression stops the run with a configuration error.

Configuration is layered deterministically:

```text
built-in defaults
  < selected profiles (in `extends` order)
  < configuration file
  < command-line overrides (--page, --all, --max-pages, --source)
```

Configuration order never implies evidence authority. Preferring one source over another is only possible through explicit reconciliation policies.

Use `--source <id>` (repeatable) to run a subset of configured sources. `--page` then applies to the single selected documentation source. Unselected sources that a selected source reaches through `lineage` stay registered in `sources.json` so lineage always resolves. They are not acquired, and without a configured `revision` they record a `not-acquired` revision; the manifest lists them under `configuration.referencedSources`.

Every configured source becomes a stable entry in `sources.json` under its configured ID, with its revision label (or a hash of its members), environment, and lineage. Each fetched page or collection snapshot links to it through `member-of` lineage.

## Configuration validation and migration

Configuration files are validated against a published schema before any page is fetched. Errors list every problem with its path:

- Unknown fields fail with a closest-name suggestion (`dryrun` → `dryRun`).
- Renamed fields fail with migration guidance instead of being ignored:

  | Old field | Use instead |
  |---|---|
  | `postman`, `postmanCollectionPath` | `postmanCollection` |
  | `overrides` | `manualOverrides` |
  | `docs`, `docsUrl`, `documentationRoot` | `docsRoot` |
  | `api`, `apiBase`, `baseUrl` | `apiBaseUrl` |
  | `out`, `output` | `outputDir` |
  | `probes`, `requests`, `authentication`, `page` | `probe`, `request`, `auth`, `pages` |
  | source `url`/`path`, `type`, `name`, `version`, `selectors` | `location`, `kind`, `label`, `revision`, `html` |

- Duplicate source IDs, unknown kinds or providers, invalid lineage, settings on the wrong source kind, missing files, invalid explicit contract files, missing or cyclic profiles, and invalid CSS selectors are rejected before acquisition.

## Site profiles and HTML settings

A profile is a declarative bundle of HTML settings. It cannot execute code and never bypasses contract validation. Built-in profiles:

| Profile | Applies to | What it configures |
|---|---|---|
| `generic` | Semantic HTML | Built-in defaults |
| `docusaurus` | Static Docusaurus v2/v3 pages | Article content root; ignores navbar, sidebar, breadcrumbs, table of contents, pagination, heading anchors, copy buttons |
| `mkdocs-material` | Material for MkDocs | `md-content` root; ignores header, tabs, sidebars, footer, heading permalinks, clipboard buttons |
| `gitbook` | Static GitBook pages | `main` root; ignores header, sidebar, navigation, page outline, footer; selects the `gitbook-openapi` structured-field reader |

Each built-in profile is backed by sanitized fixtures under `test/fixtures/profiles/`.

Define your own profiles under `profiles` and build on another with `extends`; built-in names are reserved. Set `profile` on a documentation source, and add source-level `html` settings on top. Selectors in a later layer replace earlier ones; ignored regions and aliases accumulate.

| `html` setting | Purpose |
|---|---|
| `contentSelector` | Content root; extraction ignores everything outside it |
| `ignoreSelectors` | Regions removed before extraction (text, links, code, tables, status literals) |
| `endpointSelector` | Containers that each describe one operation on multi-operation pages; sections outside every container are shared by them (see [Pages that document several operations](#pages-that-document-several-operations)) |
| `attributes.method`, `attributes.path` | Attributes that declare an endpoint container's method and path (default `data-method`, `data-path`); declared identities outrank request examples |
| `headings.request`, `.requiredParameters`, `.optionalParameters`, `.responseSchema` | Extra heading names for these sections |
| `tableColumns.<role>` | Extra parameter-table header names (`name`, `type`, `required`, `description`, `example`, `default`, `allowed`, `location`, `min`, `max`) |
| `responseTableColumns.<role>` | Extra response-table header names (`name`, `path`, `type`, `required`, `description`, `example`) |
| `selectors.sections.<role>` | Selector-first request, required/optional parameter, and response-schema section roles |
| `selectors.tables.<role>` | Selector-first `parameters`, `responseFields`, and `applicationStatuses` table roles |
| `selectors.columns.parameters.<role>`, `selectors.columns.responseFields.<role>` | Header-cell selectors that assign parameter and response-field column roles |
| `structuredFields` | Built-in readers for a renderer's structured schema markup, in order. `gitbook-openapi` is the default. Set `[]` to disable built-in readers |
| `structuredFieldSelectors` | A profile or source can define `endpoint` selectors (`container`, `method`, `path`) and `parameters` or `responseFields` selectors (`row`, `name`, and optional `type`, `required`, `optional`, `description`, `example`). Parameter rows also accept `location`. Nested response rows inherit the parent field path, including `[]` for arrays |
| `requestExampleSelector`, `responseExampleSelector` | Restrict which code blocks count as request or response examples. A selector may match the `<pre>`, a container around it, or the `<code>` inside it |

Role selectors run inside each configured endpoint container, or otherwise inside the content root. A selector that matches replaces text matching for that role; an unmatched selector emits a `*_SELECTOR_NOT_MATCHED` warning and falls back to configured aliases and built-in heuristics. If one element matches multiple roles, `HTML_ROLE_SELECTOR_OVERLAP` is emitted and that element is used for none of them. Existing `headings`, `tableColumns`, and `responseTableColumns` settings remain compatible text fallbacks.

Tables under response headings become response fields rather than request parameters. A response-section table with no field name, path, or type column whose first column is a status value (`Status`, `Status code`, `Code`, `Result`, `State`, `Value`), such as `Status | Description`, lists application statuses instead: it contributes no response fields and raises no `UNSUPPORTED_RESPONSE_TABLE_HEADERS` warning. A table row gets an explicit path only when it states one (`items[].id`, `$.status`); table order never invents a parent. Conditions, loops, transformations, and complex hierarchy reconstruction belong in a documentation adapter, not in configuration.

Request examples support cURL, explicit `METHOD URL`, and a conservative HTTPie subset. cURL options are read from one option table: short options accept attached values (`-XDELETE`, `-H'Accept: json'`) and may be grouped (`-sSL`); `--json` sets `POST`, the body, and JSON `Content-Type`/`Accept` headers unless `-H` gives them; `-F`/`--form` makes the request a `POST` without reproducing the multipart body; `-I`/`--head` sets `HEAD`. An option outside the table, such as `-T`, makes the example unparsed instead of being skipped. The HTTPie subset is: `http`/`https`, an optional method, a URL or HTTPie host shorthand, `Header:value`, `name==value` query items, and `name=value`/`name:=json` body items. Unsupported options, file uploads, shell expansion, and ambiguous tokens are rejected as unparsed examples. A code block containing only one URL or absolute path is inferred as `GET` only when it resolves to the configured `apiBaseUrl` origin (and a relative path stays under its base path); the normal placeholder, method, and origin safety gates still apply.

GitBook OpenAPI blocks are split into operation-local contracts and their structured parameter and response trees are read directly by the `gitbook-openapi` structured-field reader (`src/gitbook-structured-fields.ts`), which the generic extractor and endpoint-block segmenter reach only through `html.structuredFields`. When GitBook links its source OpenAPI file, normal OpenAPI discovery registers it if the URL is on the page origin or admitted by `openapiDiscovery.allow`; otherwise the link is reported as blocked and HTML extraction remains available.

A response section documents a binary body (`kind: binary`, `format: binary`, an `image/*` or `application/octet-stream` media type, and no JSON fields) when it shows an inline `Blob` or `binary` marker, or, if the page documents no JSON response fields or examples, when a sentence there names a binary representation (binary, blob, byte array, raw bytes) and says the body is that representation or is not JSON. Such a response contract is complete.

## Explicit contract files

A `manual/contract` source registers a hand-authored contract fragment as its own evidence source. It is the escape hatch for proprietary or unusual documentation that no adapter reads. See [`examples/manual-contract.example.json`](examples/manual-contract.example.json); the schema is published as `schemas/manual-contract.schema.json`.

Each operation declares its endpoint and any parameters, request examples, response examples, and response fields. Sections are reported as `partial` unless the operation states `completeness`. Contract operations:

- attach to the operation discovered from documentation with the same method and path, adding what the page lacks without overwriting its claims;
- rescue the page named by `documentationUrl` when the adapter could not recognize it; or
- stand alone when no page is associated.

Contract claims keep their manual source identity. When they disagree with documentation, the disagreement stays visible in `source-conflicts.json` until a reconciliation policy or human decision resolves it. Contract operations take part in planning, probes, comparison, reports, and readiness like any other operation.

## OpenAPI specifications

An `openapi/document` source imports an OpenAPI 3.0 or 3.1 document as declared evidence. Projects with a specification need no HTML scraping:

```json
{
  "apiBaseUrl": "https://api.example.test/v1/",
  "sources": [
    { "id": "spec", "kind": "openapi/document", "location": "./openapi.yaml", "revision": "2026.1" }
  ]
}
```

The provider maps operations, path/query/header/cookie parameters (type, format, requiredness, examples, defaults, enums, bounds, nullability), request bodies per media type, documented responses per status and media type, security requirement sets and schemes, servers, tags, summaries, descriptions, deprecation, and operation IDs. Every evidence item points into the specification (`#/paths/~1items/get/parameters/0`); facts reached through `$ref` keep their references in `openapi:refs` metadata, operation paths carry `path:declaration: route-template` (as contract-file paths do), and resolved schemas keep them in `x-source-ref`. Imported documents are checked with [`@seriousme/openapi-schema-validator`](https://github.com/seriousme/openapi-schema-validator). Violations, unsupported versions (including Swagger 2.0), and constructs the mapper cannot normalize become diagnostics instead of guesses. See the [format support matrix](docs/openapi-support.md).

`apiBaseUrl` is the runtime origin safety boundary. If an operation's effective OpenAPI server uses another origin, the run emits `SERVER_ORIGIN_MISMATCH`, keeps the proposed cases visible in `probe-plan.json`, and blocks them as `server-origin-mismatch`; validate that service in a separate source or run with its own `apiBaseUrl`.

A machine-readable source is not an authority. Its claims join the same claim groups as documentation pages, collections, contract files, and runtime observations; disagreements stay in `source-conflicts.json` until an explicit reconciliation policy or a human decision resolves them.

| `openapi` setting | Purpose |
|---|---|
| `pathPrefix` | `servers` (default) prefixes each operation path with the base path its effective servers share (`/v1`), so identities and probe URLs match documentation that shows full request paths. Operation servers take precedence over path-item servers, which take precedence over root servers; when one server list declares different base paths, its operations are not prefixed and `OPENAPI_AMBIGUOUS_SERVER_PATH` is reported; `none` keeps specification paths; a literal such as `/api` is used as is |
| `references.external` | `same-location` (default) loads external `$ref` targets only under the specification's directory (files) or URL directory (same origin); `none` loads none; `allow-list` also admits `references.allow` prefixes |
| `references.allow` | URL prefixes or absolute directories for `allow-list` |
| `references.maxDocuments`, `references.maxBytes`, `references.maxTotalBytes` | Bounds on how many documents, how many bytes per document, and how many bytes across the complete specification are read (defaults 500, 5 MB, and 50 MB) |

References are resolved with [`@apidevtools/json-schema-ref-parser`](https://github.com/APIDevTools/json-schema-ref-parser) behind a guard that applies these limits before anything is read. Every redirect hop is checked before it is requested: a remote specification may redirect only within its own origin (or to `references.allow` prefixes under `allow-list`), a discovered specification only within the page origin and `openapiDiscovery.allow`, and a reference only within the reference policy. References resolve against the location a document was finally served from. A remote specification can never reference local files. Circular references stay references and are diagnosed. YAML is parsed with the [`yaml`](https://eemeli.org/yaml/) core schema: duplicate keys and custom tags are rejected and alias expansion is bounded.

### Swagger UI and Redoc pages

Documentation sources discover the specification behind supported API-reference pages instead of scraping their rendered DOM:

| Front end | Recognized pattern |
|---|---|
| Swagger UI | `SwaggerUIBundle({ url })`, `urls: [...]`, embedded `spec: {...}`, `configUrl`, and literal `fetch(...)` promise bootstraps, inline or in `swagger-initializer.js`-style scripts |
| Redoc | `<redoc spec-url>`, `Redoc.init(url or spec)`, and bundled `__redoc_state` |
| Scalar | `#api-reference[data-url]`, `data-configuration`, `Scalar.createApiReference(...)`, legacy `initialize(...)`, `url`, `sources`, and embedded `content` |
| Docusaurus OpenAPI Docs | “Download OpenAPI spec” links and conventional `openapi.json`/`openapi.yaml` links on plugin-rendered pages |
| Any page (`generic`) | `<link rel="alternate">` whose `type` is an OpenAPI media type (`application/vnd.oai.openapi`, `+json` or `+yaml`, or `application/openapi+json`/`+yaml`, parameters allowed); and same-origin links to a file named `openapi` or `swagger` with a `.json`, `.yaml` or `.yml` extension. A file-name link is used only when the document maps as OpenAPI with at least one operation and no error; otherwise it is reported as `OPENAPI_DISCOVERY_CANDIDATE_REJECTED` and the page is extracted as HTML. A renderer's own candidate for the same URL takes precedence. The page only links to such a specification, so its HTML is still extracted and it records no `generated-from` lineage. |

Bootstrap scripts are parsed with [acorn](https://github.com/acornjs/acorn), never executed. Values computed in the browser (such as `window.location.origin + "/openapi.json"`) produce an `OPENAPI_DISCOVERY_UNRESOLVED` diagnostic that suggests configuring an `openapi/document` source. Several specifications on one page are each registered and reported as `OPENAPI_DISCOVERY_MULTIPLE_CANDIDATES`.

The page and each specification are related but distinct snapshots in `sources.json`: the page records `generated-from` lineage to the specification, and the specification records `discovered-from` lineage to the page. Both are members of the configured documentation source.

| `openapiDiscovery` setting | Purpose |
|---|---|
| `enabled` | `false` turns discovery off for the source |
| `allow` | URL prefixes besides the page origin from which scripts, configuration, and specifications may be fetched; entries match scheme, host, and whole path segments (`https://trusted.example` does not admit `https://trusted.example.evil.test`) |
| `extractHtml` | Also run HTML extraction on discovered pages, for prose and examples next to the specification |
| `maxSpecifications` | Upper bound on specifications read per page (default 5) |

## Reconciliation policies

Policies resolve claim groups for matching subjects without writing code:

```json
{
  "reconciliation": {
    "policies": [
      {
        "id": "contract-requiredness",
        "match": { "kind": "operation-parameter", "property": "required" },
        "prefer": { "sources": ["manual-contract-fragment"] }
      }
    ]
  }
}
```

Operation existence can be governed separately from fact selection. Reference sources use union
semantics: an operation is inside the reference set when any named source identifies it.

```json
{
  "reconciliation": {
    "operationExistence": [
      {
        "id": "documented-operations",
        "referenceSources": ["docs"],
        "outsideReferenceSources": "do-not-plan"
      }
    ]
  }
}
```

`list` keeps today's planning behavior, `do-not-plan` lists the operation with an
`OUTSIDE_REFERENCE_SOURCES` planning block, and `finding` adds an
`operation-outside-reference-sources` finding. The underlying operation-set conflict remains
visible for every disposition. At most one operation-existence policy may be configured.
`inventory.json` records its `config:<id>`, reference source IDs, disposition, and membership for
each operation. Policy runs use inventory schema `1.4.0`; runs without a policy retain schema
`1.3.0` and remain byte-for-byte unchanged.

For an operation outside the reference union, `do-not-plan` deliberately records
`OUTSIDE_REFERENCE_SOURCES` as the planning block even when another planning-safety rule would also
block it. A configured manual-contract source can put an operation inside the union; a standalone
manual override is not a configured source, so an operation identified only by that override is
outside every reference union.

Absence counts only after complete operation discovery. Partial results still identify operations
they contain. When no reference identifies an operation and discovery was incomplete for any
reference, including unavailable or deselected references, its membership is `membership-unknown`
and `inventory.json` lists `unexaminedReferenceSourceIds`.
`do-not-plan` then withholds the operation with a `REFERENCE_SOURCES_UNEXAMINED` planning block that
names those sources; `finding` raises no finding, because nothing shows the operation is missing.
Operation-set conflicts likewise report absence only for fully examined sources. Reference membership uses the same route shape, so a reference that documents `GET /orders/{id}` puts an observed `GET /orders/{orderId}` inside the set.

- `match` narrows by `subject` (glob over the subject ID), `operation` (glob over the operation ID), `kind`, and `property`.
- `prefer` names configured source IDs and/or evidence modalities (`declared`, `observed`, `decided`, `derived`).
- `stages` limits a policy to the `planning` or `resolved` projection.

A policy selects a value only when all of its preferred evidence agrees, and records itself as `config:<id>` in the projection's `reconciliationBasis`. Every contributing claim stays referenced and the conflict stays in `source-conflicts.json`. If preferred evidence is absent, the core rules apply; if preferred evidence disagrees, or two policies match one subject, the subject stays unresolved. Precedence is human decision, configured override, configured policy, then exact agreement. No rule falls back to source order.

Projections only claim what they contain: a selection whose subject has no place in the contract (for example an operation-level flag the contract does not model) is recorded as unresolved with an explanation, which keeps the operation out of `candidate-ready`. A container type implied by documented fields (the root `$` as `object` above `ok`, or `items[]` as `object` above `items[].id`) has a place, so an agreeing runtime observation of it is applied. An observed container with no documented contents stays unresolved.

The planning contract drives execution. Candidates for the same operation from several snapshots are merged into one operation, later snapshots only fill gaps, and probes and comparisons use the reconciled planning values. A fact the planning contract leaves unresolved is withheld from probe generation rather than taken from whichever source arrived first.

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

## Authentication

`auth` selects how requests are authenticated. Credentials are usually `${ENV_VAR}` references, and every credential value is redacted from all output.

| `auth.type` | Fields | Sends |
|---|---|---|
| `static` (default) | `headers`, `query` | The configured headers and query parameters |
| `bearer` | `token` | `Authorization: Bearer <token>` |
| `basic` | `username`, `password` | `Authorization: Basic <base64>` |
| `api-key` | `in` (`header` or `query`), `name`, `value` | The key in the named header or query parameter |
| `cookie` | `name`, `value` | `Cookie: <name>=<value>` |
| `plugin` | `provider` | A credential from a [plugin](#plugins) authentication provider, such as an OAuth token that expires |

A scheme whose credential is empty after interpolation sends nothing, like an empty static header. That applies to a variable that is set to an empty value. A `${VAR}` in `auth` that names an **unset** variable is an unresolved credential instead: the run warns on stderr, adds an `UNRESOLVED_CREDENTIALS` warning to `manifest.json`, and blocks every request as `unresolved-placeholder`, so nothing is sent unauthenticated by accident.

OpenAPI operations that declare `security` run only when one complete alternative can be satisfied. An empty `{}` alternative permits anonymous execution. Associate a specification's scheme names with the top-level credential, an operation-specific built-in credential, or a plugin provider under `auth.securitySchemes`:

```json
{
  "auth": {
    "type": "bearer",
    "token": "${PRIMARY_TOKEN}",
    "securitySchemes": {
      "primaryOAuth": "configured",
      "partnerKey": {
        "type": "api-key",
        "in": "header",
        "name": "X-Partner-Key",
        "value": "${PARTNER_KEY}"
      },
      "rotatingOAuth": { "plugin": "acme-token" }
    }
  }
}
```

When a specification declares exactly one security scheme, the validator may infer the mapping if the configured credential writes to that scheme's API-key header/query name or to `Authorization` for HTTP bearer/basic authentication. The inferred mapping is recorded in `probe-plan.json`; no inference is made when the specification declares several schemes.

Each satisfied alternative receives only the credential sources selected by its mappings. The top-level credential is included when a selected mapping is `"configured"` or inferred; a built-in or plugin mapping does not also send the top-level credential.

If no alternative is satisfiable, the operation is `not-run` with reason `security-unsatisfied` and its scheme names in `probe-plan.json`, `extraction-coverage.json`, and `release-readiness.json`. Set `probe.unauthenticatedNegatives` to `true` to send only the documented baseline as a negative authentication check; rejection is then expected, while a 5xx remains indeterminate.

## Acceptance classifiers

`acceptance.classifier` decides whether a response was accepted, rejected, or unknown:

| Classifier | Behavior |
|---|---|
| `application-status` (default) | HTTP failure rejects; otherwise the documented or configured application-status field decides (see [application-status classification](#application-status-classification)) |
| `http-status` | HTTP 2xx accepts, anything else rejects; application fields are ignored |
| `boolean-field` | `acceptance.booleanField.path` holds a boolean; `acceptedValue` (default `true`) accepts and the opposite rejects |
| A plugin classifier | Project-specific logic, with the same accepted/rejected/unknown vocabulary and compact evidence |

Whatever the classifier says, an HTTP 5xx never **confirms** an expected rejection: a server failure is not evidence that the API validated its input. Negative probes (`required-omission`, `invalid-enum`) that receive a 5xx record `expectation: not-tested` and are `indeterminate`. A positive probe that receives a 5xx still fails.

## Plugins

Plugins add project-specific behavior without forking the validator: documentation adapters for proprietary markup, evidence providers for new source kinds, request builders for unusual serialization, authentication providers, acceptance classifiers, and bounded probe providers. A plugin is a local JavaScript module built against the public [extension API](docs/extension-api.md):

```json
{
  "plugins": [
    {
      "module": "./plugins/acme/plugin.mjs",
      "options": { "tokenUrl": "https://auth.acme.example/token" },
      "allowNetwork": true,
      "secrets": { "ACME_CLIENT_SECRET": "${ACME_CLIENT_SECRET}" }
    }
  ],
  "auth": { "type": "plugin", "provider": "acme-token" },
  "acceptance": { "classifier": "acme-envelope" }
}
```

- **Loading is explicit and local.** Only `plugins[]` entries are loaded, by relative or absolute file path. URLs, `data:` modules, and package names are refused; nothing found in documentation can cause code to run.
- **A plugin is trusted code.** It runs with the validator's privileges. Review it like any dependency. See the [trust model](docs/extension-api.md#trust-model).
- **Problems stop the run before acquisition.** An incompatible extension API version, invalid options, a missing `allowNetwork` or secret grant, contributions that do not match declared capabilities, and name collisions are configuration errors.
- **Plugin output is validated, and core safety still applies.** Dry-run mode, write-method blocking, placeholder detection, probe caps, and redaction cover plugin requests and probes; a request builder cannot target another origin.
- **Recoverable failures are isolated.** A failing extension is recorded in `plugins.json`, counted in the manifest's `PLUGIN_FAILURES` warning, and added as a pending decision to each affected endpoint report; the run continues.

The [Acme example plugin](examples/plugins/acme/) contributes one extension of every kind. The [extension API reference](docs/extension-api.md) documents every export, contract, and conformance helper.

## Inspect a documentation source

`inspect` explains what extraction recognized without running a validation:

```bash
npm start -- inspect --config validator.config.json --page /reference/widgets/list
```

```text
Source ID: docs-release-a
Input: https://docs.example.test/reference/widgets/list
Detected kind: documentation/html
Selected provider: html-documentation
Selected adapter: builtin/html-semantic
Configured profile: none
Likely profile: docusaurus (generator meta tag mentions "docusaurus")
Extraction completeness: partial
Operation: GET /v1/widgets
  Endpoint identity: detected
  Request examples: 2 detected, 1 parsed
  Parameters: 4 detected (complete)
  Response schema: unavailable
Suggested actions:
  - PROFILE_AVAILABLE: Set "profile": "docusaurus" on source docs-release-a (generator meta tag mentions "docusaurus").
  - RESPONSE_SCHEMA_UNAVAILABLE: Configure response field selectors (html.headings.responseSchema or html.responseTableColumns) or create an adapter.
```

Inspection is read-only: it fetches documentation pages, the specifications they expose, and local source files, never sends runtime API requests, and never writes a validation package. Configured and discovered OpenAPI documents are listed as their own inputs. Every known extraction failure class has a catalogued corrective action.

- `--report <file>` writes a machine-readable report (`schemas/inspection-report.schema.json`).
- `--save-fixtures <dir>` opts into sanitized copies of the inspected pages for issue reports. Scripts, frames, forms, and event handlers are removed and the files pass through the shared redaction boundary. Fixtures are unstable debug output.

## Output

```text
validation-output/
├── manifest.json                 run entry point: versions, sources, providers, warnings, artifact references
├── sources.json                  configured sources and their page/collection snapshots
├── evidence-ledger.json
├── claim-groups.json
├── source-conflicts.json          claim disagreements and operation-set differences
├── inventory.json                operation catalog with links to every endpoint artifact
├── discovery.json                per-source acquisition, provider/adapter/profile selection, diagnostics
├── extraction-coverage.json      concrete extraction coverage per source, input, and operation
├── findings.json                 every finding of the run, with operation context
├── decisions.json                every review decision of the run, with operation context
├── plugins.json                  loaded plugins, their extensions, and recoverable plugin failures (with plugins only)
├── release-readiness.json
├── run-review.md                 human starting point for the run
├── index.json                    compatibility index during the migration period
├── schemas/                      published JSON schemas for every artifact above
├── openapi/                      optional candidate specification (openapiOutput / --openapi-output)
│   ├── generated.yaml
│   ├── provenance.json
│   └── unresolved.json
└── endpoints/
    └── get-catalog-item/
        ├── planning-contract.json
        ├── resolved-contract.json
        ├── probe-plan.json       reviewable pre-execution plan, also in dry-run mode
        ├── source-map.json       contract facts → evidence, sources, and reconciliation rules
        ├── response-catalog.json documented and observed response variants
        ├── openapi-input.json
        ├── report.json
        ├── review.md
        ├── evidence/
        │   ├── index.json
        │   └── <execution-id>.json
        └── debug/
            └── source.json       unstable parser provenance
```

In `findings.json` and `decisions.json` (catalog schema 2.0.0), `id` is unique across the run: `<endpointSlug>/<reportId>`. `reportId` is the item's ID inside its endpoint `report.json`, which is unique only within that operation, so join catalog items to reports on `endpointReport` and `reportId`.

`probe-plan.json` lists the redacted baseline request, each planned case with the parameter it changes, its expectation and supporting evidence, whether the safety policy lets it run (`executable`, or `blocked` for dry-run, unresolved placeholders, or write methods), the cases left out by bounded selection, and disabled probe families. Planning and execution share one safety decision, so the plan states exactly which requests a run sends. Each plan is written before any of its requests is sent.

`source-map.json` maps every fact of the operation's planning and resolved contracts, by JSON pointer, to the ledger evidence behind it, that evidence's source snapshot and configured source, its modality and pointer into the source, and the reconciliation rules applied. Consumers should use it instead of `debug/source.json`.

`extraction-coverage.json` reports parameter and response completeness, explicit, structural, and unresolved response paths, request examples, reproducible baselines, tested claims, extraction warnings, and the configuration or provider each gap needs, for every source, input, and operation. It deliberately has no aggregate quality score.

`response-catalog.json` keeps two lists apart. `documented` holds the response variants sources declare (status code, range, `default`, or `unspecified` for prose), with media types, schema or fields, a compact sample, and ledger evidence IDs. `observed` holds what executions returned, grouped by HTTP status, acceptance class (`accepted`, `application-error`, `rejected`, `unknown`), media type, and application status, with the observed structure, conditional fields, a compact sample, and links to execution evidence. An observation names a documented variant only when its status and media type fall within it. The summary lists documented-only and observed-only statuses. Large payloads appear only as structure and bounded samples.

With `"openapiOutput": { "enabled": true }` (optional `title` and `version`) or `--openapi-output`, the run also writes a candidate OpenAPI 3.1 package projected from the resolved contracts:

- `openapi/generated.yaml` is labeled a candidate in its header and `info`. It contains only selected facts. Requiredness comes only from documented evidence, and documented response statuses are written as declared; prose documentation without a status becomes a `2XX` response.
- `openapi/provenance.json` gives every operation, parameter, request body, response, and security requirement (by JSON pointer) its ledger evidence, the reconciliation rules that selected it, whether a human decision was involved, and any named deterministic projection rule.
- `openapi/unresolved.json` lists what was not projected: conflicting evidence, facts the contract cannot express, undocumented statuses observed at run time (with their executions), undeclared path parameters, missing responses, circular schemas, prose-only authentication, conflicting security schemes, and parameter enums whose values do not match the declared type.

`openapi-input.json` remains the primary interface for generators that apply their own projection rules. It is serialized without presentation whitespace and contains normalized operation/authentication facts, parameters, response fields, response variants, deviation-only response observations, conditional behavior, verified behavior, findings, source conflicts, decisions, and evidence references. Synthetic array-item records are collapsed into `itemsType` on their array field.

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

Each execution has one combined raw artifact under `evidence/`. Parsed JSON replaces duplicate JSON `bodyText`; non-JSON bodies retain `bodyText`. Stable fact-level provenance lives in `source-map.json`; `debug/source.json` keeps unstable parser details.

## Exit status and CI

The exit status says whether the run **completed**, not whether the API passed:

| Exit status | Meaning |
|---|---|
| `0` | The run completed and wrote the validation package, whatever its findings and readiness outcome (including `blocked`) |
| `1` | The run did not complete: invalid configuration or command-line arguments, or an unexpected error |

Validation results live in the package. To make a CI step fail on them, check `release-readiness.json` after the run; its `outcome` is `candidate-ready`, `review-required` or `blocked`:

```bash
api-doc-validator --config validator.config.json
node -e "const r = require('./validation-output/release-readiness.json'); if (r.outcome === 'blocked') { console.error('release readiness: ' + r.outcome); process.exit(1); }"
```

Use `r.outcome !== 'candidate-ready'` instead to also fail on `review-required`.

## Safety

- GET/read-oriented requests remain the default execution boundary.
- Only the safe methods `GET`, `HEAD`, `OPTIONS`, and `TRACE` run by default. Every other method, including ones the validator does not recognize (a manual contract may name any method), is treated as a write and blocked unless `allowWriteMethods` is set.
- Probes are deterministic and bounded.
- No authentication-bypass testing is generated.
- No broad fuzzing or random high-volume combinations are generated.
- Per-host pacing and low default concurrency limit accidental load.
- Documentation pages are read only from the documentation origin: a page that redirects to another origin is recorded as a fetch failure and the target is never contacted. Runtime requests and OpenAPI documents follow the same rule for their own boundaries.
- Unresolved credentials cause execution to be skipped, including `${VAR}` references to unset environment variables.
- Probes never remove or alter a configured or documented credential parameter.
- API keys, tokens, authorization values, cookies, and configured secrets are redacted. Every configured `auth.headers` and `auth.query` value counts as a credential at any length, whatever its name; only `Accept`, `Content-Type`, `Content-Length`, and `User-Agent` are not. Known secrets are also redacted in their URL-encoded forms, such as `%2B` for `+`, and in the escaped forms JSON encoders write inside strings (`\"`, `\\`, `\/`, and `ä`-style escapes), which matters when a body is not parseable JSON, for example after truncation. A credential an authentication plugin returns as `Bearer <token>` is known by its token alone too.
- Redaction depends on context. Captured content (request and response bodies, headers, examples, observed values, and URLs or timestamps an API returns), messages, and report text lose every known secret wherever it appears, even inside other text, in any URL encoding (percent escapes in any letter case). Validator metadata outside captured content (timestamps, run and evidence IDs, versions, content hashes, artifact references, pointers, and vocabulary such as readiness states), the scheme and host of URLs the validator builds, and relative artifact links in its reports keep their form when they merely contain a secret shorter than six characters, so a credential such as `7` cannot rewrite dates or break references. In report text, only the validator's own fixed wording (summary labels, headings, and empty-state notes) is protected the same way; a short secret inside text taken from documentation, Postman, or a response, such as a description, is redacted even inside a longer word. A value that equals a secret, or contains one of six or more characters, is redacted everywhere. Object keys follow the metadata rule: a key loses secrets of six or more characters anywhere, and inside captured content a key that equals a secret is replaced too, so a response that keys a map by a token does not keep it.
- JSON and text output is recursively sanitized at the shared serialization boundary, including credentials embedded in nested URLs, structured evidence entries, and serialized request bodies.
- Use `redaction.sensitiveNames` to add case-insensitive, whole-name matches for provider-specific credentials, for example `{"redaction":{"sensitiveNames":["proof","X-Provider-Proof"]}}`. Documented examples, defaults, and enum values of these names, including numbers and values nested in schemas, are then treated as known secrets and removed from the whole output, so do not list a name whose documented values are ordinary words or small numbers.
- Built-in checks judge a response before redaction, so masking a field such as `auth` does not change a verdict. Booleans are never masked by name, and a masked number keeps its observed type.
- Plugins load only from explicitly configured local files. Their requests and probes pass the same safety decision as built-in ones, and credentials they receive or acquire are redacted.

## Older/non-migrated pages

The migrated semantic-section parser remains one documentation adapter. Older table-based and generic pages continue through fallback extraction.

When fallback extraction cannot reconstruct a contract reliably, the result is marked partial/unavailable. The generic validation engine does not fabricate missing response paths or semantics.

`manualOverrides` remains available for known exceptions. For pages no adapter can read, prefer an [explicit contract file](#explicit-contract-files) or [profile and HTML settings](#site-profiles-and-html-settings); run [`inspect`](#inspect-a-documentation-source) to see which applies.

## Verification

```bash
npm run check
npm test
npm run test:serial
npm run test:coverage
npm run test:package
npm run test:leaks
```

`npm test` runs the suite with the runner's default concurrency; `test:serial` repeats it with one test at a time. `test:coverage` applies the source-mapped coverage gate. `test:package` installs the packed artifact into a clean consumer under a path containing spaces and non-ASCII characters, then verifies its CLI, runtime exports, declarations, plugin example, and generated output references. `test:leaks` repeats the isolated network cleanup test 20 times and checks for newly retained servers, sockets, or timers.

For a focused flake check, build once and run `node scripts/repeat-tests.mjs --file test/example.test.ts --count 20`; add `--test-name-pattern="pattern"` to select one test. `npm run test:mutation` runs the slower redaction and runtime-redirect mutation pilot used by the scheduled CI workflow.

The suite covers canonical array/container paths, nested documented response hierarchy, response diffs, generic semantic assertions, positive/negative probe generation, application-level acceptance, Postman operation matching, incomplete-documentation gating, redaction, page selection, curl request reconstruction, redirect containment, retry policy, configured concurrency, extension failures, package consumption, and resource cleanup.

## License

[Apache License 2.0](LICENSE)
