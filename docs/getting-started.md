# Getting started

This guide runs a small example, explains its report, and then sets up the validator for your own API.

- [Try the example](#try-the-example)
- [Validate your own API](#validate-your-own-api)
- [Read a dry run](#read-a-dry-run)
- [Troubleshooting](#troubleshooting)

You need Node.js 22.19.0 or newer and npm.

## Try the example

[`examples/quickstart/`](../examples/quickstart/) has a small shop API described twice, by a reference guide and by an
OpenAPI file. Two things are wrong on purpose:

- The guide says `limit` defaults to `20`. The OpenAPI file says `50`.
- Both say `price` is a number. The API returns a string.

1. Get the repository:

   ```bash
   git clone https://github.com/parsimap/api-doc-validator.git
   cd api-doc-validator
   npm ci
   ```

2. Start the example server, which serves both the API and its guide. Leave it running:

   ```bash
   node examples/quickstart/server.mjs
   ```

3. In a second terminal, in the same folder, see what would be sent. A dry run sends no API requests:

   ```bash
   npm start -- --config examples/quickstart/validator.config.json --dry-run
   ```

   `validation-output/endpoints/get-items/probe-plan.json` lists four requests: the documented example, one without
   `limit`, and one for each documented bound of `limit`.

4. Run the validation:

   ```bash
   npm start -- --config examples/quickstart/validator.config.json
   ```

5. Open `validation-output/run-review.md`, then the review of `GET /items` that it links to. Under **Source conflicts**:

   > - **`limit` (query parameter), default**
   >   - `20`: guide
   >   - `50`: openapi
   > - **`items[].price` (response field), type**
   >   - `"number"`: guide, openapi
   >   - `"string"`: API responses

### Settle a conflict

The validator does not choose a side, but it collects what you need to. For `limit`, open
`validation-output/endpoints/get-items/evidence/omit-limit.json`, the request that left `limit` out. The API returned 20
items, so today it behaves as the guide says. Whether 20 is also what the API is *meant* to do is for you to decide; then
fix the source that is wrong.

### Why the result is `pass`

The operation's validation is `pass`, because every request was accepted as documented. The conflicts still need a person,
so readiness is `review-required`. The two answer different questions; `run-review.md` explains each term.

## Validate your own API

Install the package in your project:

```bash
npm install --save-dev @parsi_map/api-doc-validator
```

Create `validator.config.json` with the base URL of the API and at least one source. File locations are relative to the
directory you run the command from.

### From an OpenAPI or Swagger document

`location` is a JSON or YAML file or an http(s) URL. Swagger 2.0, OpenAPI 3.0, and OpenAPI 3.1 are supported; see the
[format support matrix](openapi-support.md).

```json
{
  "apiBaseUrl": "https://api.example.com/",
  "sources": [
    {
      "id": "spec",
      "kind": "openapi/document",
      "location": "https://docs.example.com/openapi.json"
    }
  ]
}
```

### From documentation pages

```json
{
  "apiBaseUrl": "https://api.example.com/",
  "sources": [
    {
      "id": "docs",
      "kind": "documentation/html",
      "location": "https://docs.example.com/",
      "pages": ["/reference/list-items/"]
    }
  ]
}
```

Start with one page. `inspect` shows what was recognized on it without calling the API:

```bash
npx @parsi_map/api-doc-validator inspect --config validator.config.json
```

Without `pages`, the whole site under `location` is crawled. If extraction is incomplete, set a
[site profile or selectors](configuration.md#site-profiles-and-html-settings), or describe the operation in an
[explicit contract file](configuration.md#explicit-contract-files).

### Several sources

List as many sources as you have, such as a specification, a documentation site, and a Postman collection. Where they
disagree, the disagreement is reported; no source wins because of its position in the list. See
[Configured sources](configuration.md#configured-sources).

### Run it

```bash
npx @parsi_map/api-doc-validator --config validator.config.json --dry-run
npx @parsi_map/api-doc-validator --config validator.config.json
```

Check the [dry run](#read-a-dry-run) before the real one.

### Credentials

Put secrets in `.env` and refer to them from the configuration:

```json
{ "auth": { "type": "bearer", "token": "${API_TOKEN}" } }
```

Configured credentials are redacted from every artifact. Before sharing an output directory, still look through it: a
secret the validator was never told about, under a name it does not know, cannot be recognized. Add such names to
`redaction.sensitiveNames`. See [Authentication](configuration.md#authentication) for the other schemes.

### Requests that change data

Only `GET`, `HEAD`, `OPTIONS`, and `TRACE` requests are sent. `allowWriteMethods` removes that limit; use it only
against an environment whose data you can lose.

## Read a dry run

A dry run reads the sources and plans requests, so it answers two separate questions:

| Question | Where to look |
|---|---|
| Was the documentation understood? | `extraction-coverage.json`, and the `Extraction coverage` section of `run-review.md` |
| Could the validator build a request for this operation? | `endpoints/<operation>/probe-plan.json` |

A successful import does not mean that a request can be planned, and a planned request is not a promise that it will be
sent. In `probe-plan.json`:

- `cases` lists the planned requests. In a dry run each one is `blocked` with the code `dry-run`, which is decided before the
  other safety checks. A real run can still block a planned case, for example a `POST` with `write-method-blocked`.
- `blockedReason` says why no request could be planned.
- `notRun` names the credentials that a specification requires and the configuration does not supply.

## Troubleshooting

| What you see | Meaning | What to do |
|---|---|---|
| `OPENAPI_DISCOVERY_UNRESOLVED` | A Swagger UI or similar page builds its specification URL in the browser, so the URL could not be read from the page | Use the specification's own URL or a downloaded file as an `openapi/document` source |
| `OPENAPI_UNSUPPORTED_VERSION` | The document is not Swagger 2.0, OpenAPI 3.0, or OpenAPI 3.1 | Convert the document to a supported version |
| `security-unsatisfied` | The specification requires credentials that the configuration does not supply | Configure `auth`, and map the scheme with `auth.securitySchemes` when the specification declares several |
| `unresolved-placeholder` | The request still contains a placeholder such as `{id}` or `{{token}}`, or a `${VAR}` that is not set | Document an example value, or set the variable |
| `server-origin-mismatch` | The documentation names a server on another origin than `apiBaseUrl` | Set `apiBaseUrl` to the documented server |
| `CONCRETE_PATH` | A documented path contains what looks like a real value, such as `/items/42` | Document the path as a template, or declare the route in a contract file |
| `PARAMETER_VALUE_UNKNOWN` | No source gives a value for a required parameter | Document an example, a default, or allowed values |
| `RESPONSE_SCHEMA_UNAVAILABLE` | No response fields were found on the page | Run `inspect` and follow its suggested actions |
| Exit status `0`, but the API has problems | The exit status says whether the run completed, not whether the API passed | Check `release-readiness.json`; see [Exit status and CI](cli.md#exit-status-and-ci) |

To add support for a format or API behavior of your own, see the [extension API](extension-api.md).
