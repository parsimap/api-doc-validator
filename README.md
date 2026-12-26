# API Documentation Validator

**A command-line tool that compares your API's docs, OpenAPI specs, Postman collections, and live responses, and shows where they disagree.**

Most APIs are described in more than one place, and the descriptions drift apart. Your reference guide says `limit` defaults to `20`. Your OpenAPI file says `50`. Which one should a developer believe, and what does the API really do?

The validator reads every description you give it, sends a small set of safe requests, and reports each disagreement with the sources behind it:

```text
Source conflicts

- `limit` (query parameter), default
  - `20`: guide
  - `50`: openapi
- `items[].price` (response field), type
  - `"number"`: guide, openapi
  - `"string"`: API responses
```

It does not assume that any source is right, not even the live API. You get the evidence and decide what to fix.

## Try it

The repository includes a small shop API whose guide and OpenAPI file disagree on purpose. You need [Node.js](https://nodejs.org/) 22.19.0 or newer.

```bash
git clone https://github.com/parsimap/api-doc-validator.git
cd api-doc-validator
npm ci
node examples/quickstart/server.mjs
```

Leave the server running. In a second terminal, in the same folder:

```bash
npm start -- --config examples/quickstart/validator.config.json
```

Open `validation-output/run-review.md` and follow the link to the review of `GET /items`. It lists the two conflicts shown above. [Getting started](docs/getting-started.md) explains the rest of the report.

## Use it on your API

Install the package in your project:

```bash
npm install --save-dev @parsi_map/api-doc-validator
```

List the descriptions you have in `validator.config.json`. One source is enough to compare with the live API; add more to compare them with each other:

```json
{
  "apiBaseUrl": "https://api.example.com/",
  "sources": [
    {
      "id": "guide",
      "kind": "documentation/html",
      "location": "https://docs.example.com/",
      "pages": ["/reference/list-items/"]
    },
    {
      "id": "openapi",
      "kind": "openapi/document",
      "location": "./openapi.yaml"
    }
  ]
}
```

Start with a dry run, which plans the requests without calling the API. Then run it for real:

```bash
npx @parsi_map/api-doc-validator --config validator.config.json --dry-run
npx @parsi_map/api-doc-validator --config validator.config.json
```

Use the scoped name as shown. The unscoped npm package `api-doc-validator` belongs to a different project.

## How it works

1. **Read.** Each source is turned into facts about your operations: parameters, defaults, types, and responses. Every fact keeps a link to where it came from.
2. **Compare.** Facts about the same thing are put side by side. When they differ, the conflict is recorded instead of one source winning.
3. **Test.** The validator sends the documented example and a few variations, such as leaving out an optional parameter or using a documented limit.
4. **Report.** You get a readable review for each operation, JSON files for scripts, and, if you ask for it, a candidate OpenAPI document.

When documentation cannot be read reliably, the report says so rather than guessing. [How it works](docs/how-it-works.md) covers each step in detail.

| It reads | Notes |
|---|---|
| Documentation websites | Semantic HTML, with built-in profiles for Docusaurus, MkDocs Material, and GitBook |
| OpenAPI and Swagger | Swagger 2.0, OpenAPI 3.0 and 3.1, as files, URLs, or behind Swagger UI, Redoc, and Scalar pages |
| Postman collections | Exported JSON |
| Hand-written contracts | A JSON file, for anything the others cannot describe |
| Other formats | Through a [plugin](docs/extension-api.md) |

## Is it safe to run?

- Only read requests (`GET`, `HEAD`, `OPTIONS`, `TRACE`) are sent unless you allow others.
- Requests are few, paced, and predictable. A dry run lists them first.
- Configured credentials are redacted from the output. Response bodies are kept as evidence, so look through the output before you share it.

[Safety](docs/safety.md) has the full rules.

## When to use it

It fits when you publish API documentation and want to find what is out of date, when you maintain several descriptions of one API, or before you generate an SDK or specification from existing docs.

It is not a load tester, a fuzzer, or a security scanner, and it does not decide which source is correct. By default, a run that finds problems still exits with status `0`; see [Exit status and CI](docs/cli.md#exit-status-and-ci) to make a build fail on them.

## Documentation

| Page | Read it to |
|---|---|
| [Getting started](docs/getting-started.md) | Walk through the example, set up your API, and fix common problems |
| [Command line](docs/cli.md) | Look up commands and options, inspect a page, and use it in CI |
| [Configuration](docs/configuration.md) | Set up sources, authentication, and rules for resolving conflicts |
| [Output](docs/output.md) | Understand the report files and readiness gates |
| [How it works](docs/how-it-works.md) | Find out why a result came out the way it did |
| [Safety](docs/safety.md) | Check what is sent and what is redacted |
| [OpenAPI support](docs/openapi-support.md) | See which formats and features are supported |
| [Extension API](docs/extension-api.md) | Write a plugin |

## Project

See the [changelog](CHANGELOG.md) for releases and the [versioning policy](CONTRIBUTING.md#versions) for what may change between them. To contribute, read [CONTRIBUTING.md](CONTRIBUTING.md); for where the project is heading, see the [roadmap](ARCHITECTURE_AND_ROADMAP.md). Report security problems as described in [SECURITY.md](SECURITY.md).

Licensed under the [Apache License 2.0](LICENSE).
