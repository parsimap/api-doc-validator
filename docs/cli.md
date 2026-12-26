# Command line

How to run the validator and what each command and option does. For the settings in `validator.config.json`, see [Configuration](configuration.md).

- [Run it](#run-it)
- [Options](#options)
- [Choose which pages to read](#choose-which-pages-to-read)
- [Dry run](#dry-run)
- [Add a Postman collection](#add-a-postman-collection)
- [Environment file](#environment-file)
- [Inspect a documentation source](#inspect-a-documentation-source)
- [Exit status and CI](#exit-status-and-ci)

## Run it

| Where the validator is | Command |
|---|---|
| Installed in your project | `npx @parsi_map/api-doc-validator --config validator.config.json` |
| In a package script of that project | `api-doc-validator --config validator.config.json` |
| In a clone of the repository, after `npm ci` | `npm start -- --config validator.config.json` |

Use the scoped name with `npx`. The unscoped npm package `api-doc-validator` belongs to a different project.

## Options

| Option | Purpose |
|---|---|
| `--config <file>` | JSON configuration file |
| `--docs <url>` | Documentation root URL, instead of configured sources |
| `--api <url>` | Base URL of the API |
| `--source <id>` | Use only this configured source; repeatable |
| `--page <url-or-path>` | Read only this documentation page; repeatable |
| `--all` | Crawl the whole site even if the configuration lists pages |
| `--max-pages <number>` | Page limit for a crawl |
| `--postman <file>` | Add a Postman collection |
| `--env <file>` | Environment file (default: `.env`, if present) |
| `--out <dir>` | Output directory (default: `validation-output`) |
| `--dry-run` | Read the sources and plan requests without calling the API |
| `--openapi-output` | Also write a [candidate OpenAPI document](output.md#candidate-openapi-document) |
| `--report <file>` | `inspect` only: write a machine-readable report |
| `--save-fixtures <dir>` | `inspect` only: write sanitized copies of the pages |
| `--version`, `--help` | Print the version or the help and exit |

Options override the configuration file. `--docs` and `--postman` cannot be combined with a `sources` array.

## Choose which pages to read

Without selected pages, a documentation source is crawled from its root. To read only some pages, repeat `--page` with a full URL or a path:

```bash
npx @parsi_map/api-doc-validator \
  --config validator.config.json \
  --page "/docs/Catalog%20APIs/item/" \
  --page "/docs/Catalog%20APIs/categories/"
```

If the configuration lists pages and you want the whole site once, add `--all`.

## Dry run

```bash
npx @parsi_map/api-doc-validator --config validator.config.json --dry-run
```

A dry run reads the sources and plans the requests, but sends none to the API. It still fetches documentation. [Getting started](getting-started.md#read-a-dry-run) explains how to read the result.

## Add a Postman collection

With the shorter `docsRoot` configuration, add a collection on the command line:

```bash
npx @parsi_map/api-doc-validator \
  --config validator.config.json \
  --postman ./api.postman_collection.json
```

With a `sources` array, add a `collection/postman` source instead. See [Configured sources](configuration.md#configured-sources).

## Environment file

Keep credentials out of the configuration file and refer to them as `${NAME}`. The validator loads `.env` from the current directory when it exists. Use `--env <file>` to select another file:

```bash
npx @parsi_map/api-doc-validator --config validator.config.json --env .env.staging
```

A file named with `--env` must exist; a missing one stops the run with exit status 1 before any request is sent. Values already set in the process environment take precedence over the file.

The option is not called `--env-file` because Node.js handles that one itself before the validator starts.

## Inspect a documentation source

`inspect` explains what extraction recognized without running a validation:

```bash
npx @parsi_map/api-doc-validator inspect --config validator.config.json --page /reference/widgets/list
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

## Exit status and CI

The exit status says whether the run **completed**, not whether the API passed:

| Exit status | Meaning |
|---|---|
| `0` | The run completed and wrote the validation package, whatever its findings and readiness outcome (including `blocked`) |
| `1` | The run did not complete: invalid configuration or command-line arguments, or an unexpected error |

Validation results live in the package. To make a CI step fail on them, check `release-readiness.json` after the run; its `outcome` is `candidate-ready`, `review-required` or `blocked`:

```bash
npx @parsi_map/api-doc-validator --config validator.config.json
node -e "const r = require('./validation-output/release-readiness.json'); if (r.outcome === 'blocked') { console.error('release readiness: ' + r.outcome); process.exit(1); }"
```

Use `r.outcome !== 'candidate-ready'` instead to also fail on `review-required`.
