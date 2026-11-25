# OpenAPI format support matrix

This matrix describes what the `openapi-document` provider imports today. Anything not listed as supported is
either diagnosed or ignored as noted; nothing unsupported is silently approximated. Fixture suites live in
`test/fixtures/openapi/` (OpenAPI 3.0 and 3.1) and `test/fixtures/discovery/` (Swagger UI and Redoc).

## Document versions

| Version | Status | Notes |
|---|---|---|
| OpenAPI 3.1.x | Supported | JSON Schema 2020-12 type arrays, `examples` arrays, and `$ref` siblings are honored |
| OpenAPI 3.0.x | Supported | `nullable`, `example`, and 3.0 `$ref` semantics (siblings ignored) |
| Swagger / OpenAPI 2.0 | Supported | Converted to OpenAPI 3.0 before mapping and reported as `OPENAPI_CONVERTED_FROM_SWAGGER2` (info); evidence and diagnostics point into the original Swagger document. See [Swagger 2.0 conversion](#swagger-20-conversion) |
| Other Swagger versions or missing `openapi` field | Not supported | `OPENAPI_UNSUPPORTED_VERSION` |

Documents are also checked against the official OpenAPI schemas with `@seriousme/openapi-schema-validator`.
Violations are reported as `OPENAPI_SCHEMA_VIOLATION` warnings and extraction continues. A Swagger 2.0 document is
validated against the Swagger 2.0 schema as written, not after conversion.

## Swagger 2.0 conversion

| Swagger 2.0 construct | Converted to |
|---|---|
| `host`, `basePath`, `schemes` | One server per `http`/`https` scheme. Without `schemes`, the scheme the document was fetched with, or `https` for a local file (noted in `OPENAPI_CONVERTED_FROM_SWAGGER2`). Without `host`, `basePath` as a relative server. Server facts point at `/host` (or `/basePath`) |
| `definitions` | `components.schemas`; `x-nullable` becomes `nullable`, a string `discriminator` becomes `propertyName`, `type: file` becomes a binary string |
| Reusable `parameters` (`path`, `query`, `header`) | `components.parameters`, with type keywords moved into `schema`; `x-example` becomes `example`; `collectionFormat` `csv`, `multi`, `ssv`, `pipes` become `style`/`explode` |
| `in: body` parameters | `requestBody` with one entry per `consumes` media type (default `application/json`); `x-examples` become media examples |
| `in: formData` parameters | One object schema under the form media types of `consumes` (`multipart/form-data` when a parameter is a file, otherwise `application/x-www-form-urlencoded`) |
| `responses` (operation and reusable) | Response `content` for each `produces` media type (operation level overrides document level), `examples` per media type, and `headers` with schemas |
| `securityDefinitions` | `basic` becomes `http`/`basic`; `apiKey` is kept; `oauth2` flows `implicit`, `password`, `application`, `accessCode` become 3.0 flows |

Evidence pointers translate back to the Swagger location: a request body points at its `in: body` (or first
`in: formData`) parameter, `content/<media type>/schema` points at the response's `schema`, and references such as
`#/parameters/limit` or `x-source-ref: #/definitions/Pet` keep their Swagger form.

Constructs the conversion cannot represent are reported as `OPENAPI_SWAGGER2_UNSUPPORTED` warnings and make the
import partial: `collectionFormat: tsv` and other serializations OpenAPI 3.0 cannot express, non-HTTP schemes,
operation-level `schemes`, more than one body parameter or a body mixed with form parameters, parameter and response
references to other documents, path item `$ref`s, unknown security types, and unknown OAuth2 flows. Documents
reached through external references are read as they are and are not converted.

## Input formats

| Format | Status |
|---|---|
| JSON | Supported |
| YAML 1.2 (core schema) | Supported; duplicate keys, custom tags, and unbounded alias expansion are rejected |
| Local file | Supported |
| http(s) URL | Supported; GET only, with timeout and size bound; redirects stay on the same origin unless `references.allow` admits the target |

## Mapped constructs

| Construct | Status | Normalized as |
|---|---|---|
| Paths and HTTP methods (`get`…`trace`) | Supported | Operation identity `METHOD path`, with the base path of the operation's effective servers (operation, then path item, then root) unless `openapi.pathPrefix` says otherwise |
| Path-level and operation-level parameters | Supported | Operation parameters override path parameters with the same name and location |
| `in: path`, `query`, `header`, `cookie` | Supported | Parameter location; path parameters are always required |
| Parameter `schema` | Supported | Type, format, enum (or `const`), default, minimum, maximum, array item type, nullability |
| Parameter `content` | Partial | Schema of the first media type; `OPENAPI_PARAMETER_CONTENT` |
| `example`, `examples` | Supported | First example value (parameter, media type, or schema) |
| `minLength`, `maxLength`, `pattern`, `multipleOf`, `exclusiveMinimum/Maximum` | Partial | Kept in request-body and response schemas; not imported for parameters, reported as `OPENAPI_PARAMETER_CONSTRAINT_NOT_IMPORTED` |
| `requestBody` | Supported | Required flag, description, and resolved schema and example per media type (JSON, form, multipart, text) |
| `responses` with status codes, ranges (`4XX`), and `default` | Supported | Documented response variants with resolved schema and example per media type |
| Success response fields | Supported | Lowest documented `2xx` JSON schema flattened into canonical field paths (`items[].id`) |
| Binary success responses | Supported | Documented binary response with its media types |
| `security` (root and operation), empty `security: []` | Supported | Alternative requirement sets; `[]` records anonymous access. Operations with no satisfiable configured alternative are `not-run` as `security-unsatisfied` unless negative auth probing is enabled. |
| `apiKey`, `http` security schemes | Supported | Type, location, name, HTTP scheme |
| `oauth2`, `openIdConnect`, `mutualTLS` schemes | Partial | Scheme name, type, and scopes; flows are not normalized |
| `servers` (root, path, operation) with variables | Supported | Variables use their defaults; relative URLs resolve against a remote specification; an effective origin different from `apiBaseUrl` is diagnosed and blocked as `server-origin-mismatch` |
| `operationId`, `summary`, `description`, `tags`, `deprecated` | Supported | Operation metadata |
| `callbacks`, `links` | Not validated | `OPENAPI_UNSUPPORTED_FEATURE` (info) |
| `webhooks` (3.1) | Not validated | `OPENAPI_UNSUPPORTED_FEATURE` (info) |

## Schemas and composition

| Construct | Status |
|---|---|
| `type`, `properties`, `required`, `items`, `enum`, `format`, `description` | Supported |
| 3.0 `nullable`, 3.1 `type: [T, "null"]`, `anyOf`/`oneOf` of one schema and `null` | Supported as nullable |
| `allOf` of plain object schemas | Merged when members do not redefine a property differently; otherwise `OPENAPI_UNSUPPORTED_COMPOSITION` |
| `oneOf`, `anyOf` with alternative shapes | Kept in schemas; fields beneath are not flattened; `OPENAPI_UNSUPPORTED_COMPOSITION` |
| `not`, `if`/`then`/`else`, `patternProperties`, `prefixItems`, `dependentSchemas`, `unevaluated*`, `contains`, `$dynamicRef` | Kept in schemas; `OPENAPI_UNSUPPORTED_KEYWORD` and partial completeness |
| `additionalProperties` schema (maps) | Kept; entries cannot be listed as fields; `OPENAPI_UNSUPPORTED_KEYWORD` |
| `discriminator`, `xml` | Kept in schemas; not interpreted |

## References

| Reference | Status |
|---|---|
| Local `#/components/...` and nested references | Supported; resolved nodes carry `x-source-ref` |
| Circular references | Kept as `x-circular-ref` markers; `OPENAPI_CIRCULAR_REFERENCE` |
| Missing targets | `OPENAPI_MISSING_REFERENCE` / `OPENAPI_UNRESOLVED_REFERENCE`; the `$ref` is kept |
| External files under the specification directory | Supported by default (`same-location`) |
| External URLs on the specification's origin and directory | Supported by default (`same-location`) |
| Other files or URLs | Only with `references.external: "allow-list"` and a matching `references.allow` entry |
| Local files referenced from a remote specification | Never loaded |
| Redirects leaving the allowed locations | Refused before the target is requested; references resolve against the final served location |
| Non-JSON-pointer fragments (`#Pet` anchors) | `OPENAPI_UNSUPPORTED_REFERENCE` |

## Discovery from documentation pages

| Front end | Pattern | Status |
|---|---|---|
| Swagger UI | `SwaggerUIBundle({ url })` inline | Supported |
| Swagger UI | `urls: [{ url, name }]` | Supported; every entry registered; `OPENAPI_DISCOVERY_MULTIPLE_CANDIDATES` |
| Swagger UI | `spec: {...}` embedded literal | Supported |
| Swagger UI | `configUrl` JSON (`url`, `urls`) | Supported |
| Swagger UI | Configuration in `swagger-initializer.js`-style scripts | Supported |
| Redoc | `<redoc spec-url>` | Supported |
| Redoc | `Redoc.init("url" or {spec}, ...)` | Supported |
| Redoc | Bundled `__redoc_state` (redoc-cli) | Supported |
| Any (`generic`) | `<link rel="alternate">` with an OpenAPI media type | Supported |
| Any (`generic`) | Same-origin link to `openapi`/`swagger` `.json`/`.yaml`/`.yml` | Used only when the document maps as OpenAPI; otherwise `OPENAPI_DISCOVERY_CANDIDATE_REJECTED`. The page's HTML is still extracted |
| Any | Values computed at run time | `OPENAPI_DISCOVERY_UNRESOLVED` with a suggested `openapi/document` source |
| Any | Scripts or specifications on another origin | Only with `openapiDiscovery.allow`; otherwise `OPENAPI_DISCOVERY_BLOCKED` |
| Any | Rendered Swagger/Redoc DOM | Not scraped unless `openapiDiscovery.extractHtml` is set |

## Generated candidate specification

The optional `openapi/generated.yaml` is OpenAPI 3.1.0. It is validated in tests with
`@seriousme/openapi-schema-validator`, and re-importing it reproduces the normalized operation identities and
parameters of the imported specification.

A parameter enum that contains a value its declared type cannot hold, such as an ambiguous numeral kept
verbatim in an `integer` enum, is omitted whole rather than trimmed, so the candidate never rejects a documented
value. The omission is listed in `openapi/unresolved.json` as `enum-type-mismatch` with the values and evidence.
