# Configuration

The settings of `validator.config.json`, by topic. If you have not run the validator yet, start with [Getting started](getting-started.md). For command-line options, see [Command line](cli.md).

- [Configured sources](#configured-sources)
- [OpenAPI specifications](#openapi-specifications)
  - [Swagger UI and Redoc pages](#swagger-ui-and-redoc-pages)
- [Site profiles and HTML settings](#site-profiles-and-html-settings)
- [Explicit contract files](#explicit-contract-files)
- [Reconciliation policies](#reconciliation-policies)
- [Authentication](#authentication)
- [Acceptance classifiers](#acceptance-classifiers)
- [Plugins](#plugins)
- [Configuration validation](#configuration-validation)

## Configured sources

List every source in the `sources` array. Each entry has a stable `id`, a namespaced `kind`, a `location`, and optional `label`, `revision`, `environment`, and `lineage` (`supersedes`, `derived-from`, …). Provider-specific settings stay on the source they configure. See [`validator.config.sources.example.json`](../validator.config.sources.example.json).

| Kind | Provider | Location | Source-specific settings |
|---|---|---|---|
| `documentation/html` | `html-documentation` (adapter `html-semantic`) | Absolute documentation URL | `pages`, `maxPages`, `allow`, `deny`, `profile`, `html`, `adapter`, `openapiDiscovery`, `openapi` |
| `openapi/document` | `openapi-document` | Swagger 2.0 or OpenAPI 3.0/3.1 JSON or YAML file, or http(s) URL | `openapi` |
| `collection/postman` | `postman-collection` | Collection JSON file | — |
| `manual/contract` | `manual-contract` | Contract JSON file | — |
| `<vendor>/<kind>` | A [plugin](#plugins) evidence provider | File or http(s) URL, read by the core | — |

Any number of sources of the same kind may be configured, for example two collection exports or two specification releases; each keeps its own identity and content hash, and none outranks another.

For a single documentation site and collection, the shorter fields `docsRoot`, `pages`, and `postmanCollection` also work. They are read as one `documentation/html` source with ID `documentation` and one `collection/postman` source with ID `postman-collection`.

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

## OpenAPI specifications

An `openapi/document` source imports a Swagger 2.0, OpenAPI 3.0, or OpenAPI 3.1 document as declared evidence. Projects with a specification need no HTML scraping:

```json
{
  "apiBaseUrl": "https://api.example.test/v1/",
  "sources": [
    { "id": "spec", "kind": "openapi/document", "location": "./openapi.yaml", "revision": "2026.1" }
  ]
}
```

The provider maps operations, path/query/header/cookie parameters (type, format, requiredness, examples, defaults, enums, bounds, nullability), request bodies per media type, documented responses per status and media type, security requirement sets and schemes, servers, tags, summaries, descriptions, deprecation, and operation IDs. Every evidence item points into the specification (`#/paths/~1items/get/parameters/0`); facts reached through `$ref` keep their references in `openapi:refs` metadata, operation paths carry `path:declaration: route-template` (as contract-file paths do), and resolved schemas keep them in `x-source-ref`. Imported documents are checked with [`@seriousme/openapi-schema-validator`](https://github.com/seriousme/openapi-schema-validator). Violations, unsupported versions, and constructs the mapper cannot normalize become diagnostics instead of guesses. See the [format support matrix](openapi-support.md).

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
| `endpointSelector` | Containers that each describe one operation on multi-operation pages; sections outside every container are shared by them (see [Pages that document several operations](how-it-works.md#pages-that-document-several-operations)) |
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

A `manual/contract` source registers a hand-authored contract fragment as its own evidence source. It is the escape hatch for proprietary or unusual documentation that no adapter reads. See [`examples/manual-contract.example.json`](../examples/manual-contract.example.json); the schema is published as `schemas/manual-contract.schema.json`.

Each operation declares its endpoint and any parameters, request examples, response examples, and response fields. Sections are reported as `partial` unless the operation states `completeness`. Contract operations:

- attach to the operation discovered from documentation with the same method and path, adding what the page lacks without overwriting its claims;
- rescue the page named by `documentationUrl` when the adapter could not recognize it; or
- stand alone when no page is associated.

Contract claims keep their manual source identity. When they disagree with documentation, the disagreement stays visible in `source-conflicts.json` until a reconciliation policy or human decision resolves it. Contract operations take part in planning, probes, comparison, reports, and readiness like any other operation.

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

`list` plans the operation as usual, `do-not-plan` lists the operation with an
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

The example value of a credential parameter is never recorded as evidence. Every source stores it as the same unresolved placeholder, `{{credential}}`, so placeholders from different sources agree instead of conflicting. A parameter counts as a credential when it has a sensitive name such as `key` or `token`, a placeholder value such as `YOUR_API_KEY` or `{{apiKey}}`, or a location the run's authentication writes: an `auth.query` or `auth.headers` name, an `api-key` name, `Authorization` for `bearer` and `basic`, or a plugin provider's `credentialNames`. A Postman collection that saves a literal credential there contributes only `{{credential}}`, takes no part in enum comparison, and the literal is redacted from every artifact like a configured credential.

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
| `application-status` (default) | HTTP failure rejects; otherwise the documented or configured application-status field decides (see [application-status classification](how-it-works.md#application-status-classification)) |
| `http-status` | HTTP 2xx accepts, anything else rejects; application fields are ignored |
| `boolean-field` | `acceptance.booleanField.path` holds a boolean; `acceptedValue` (default `true`) accepts and the opposite rejects |
| A plugin classifier | Project-specific logic, with the same accepted/rejected/unknown vocabulary and compact evidence |

Whatever the classifier says, an HTTP 5xx never **confirms** an expected rejection: a server failure is not evidence that the API validated its input. Negative probes (`required-omission`, `invalid-enum`) that receive a 5xx record `expectation: not-tested` and are `indeterminate`. A positive probe that receives a 5xx still fails.

## Plugins

Plugins add project-specific behavior without forking the validator: documentation adapters for proprietary markup, evidence providers for new source kinds, request builders for unusual serialization, authentication providers, acceptance classifiers, and bounded probe providers. A plugin is a local JavaScript module built against the public [extension API](extension-api.md):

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
- **A plugin is trusted code.** It runs with the validator's privileges. Review it like any dependency. See the [trust model](extension-api.md#trust-model).
- **Problems stop the run before acquisition.** An incompatible extension API version, invalid options, a missing `allowNetwork` or secret grant, contributions that do not match declared capabilities, and name collisions are configuration errors.
- **Plugin output is validated, and core safety still applies.** Dry-run mode, write-method blocking, placeholder detection, probe caps, and redaction cover plugin requests and probes; a request builder cannot target another origin.
- **Recoverable failures are isolated.** A failing extension is recorded in `plugins.json`, counted in the manifest's `PLUGIN_FAILURES` warning, and added as a pending decision to each affected endpoint report; the run continues.

The [Acme example plugin](../examples/plugins/acme/) contributes one extension of every kind. The [extension API reference](extension-api.md) documents every export, contract, and conformance helper.

## Configuration validation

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
