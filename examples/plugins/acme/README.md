# Acme example plugin

An external-style plugin for a fictional Acme API. It imports only from the `@parsi_map/api-doc-validator` package root, as a
plugin published from its own repository would, and contributes one extension of every kind:

| Extension | Kind | What it does |
|---|---|---|
| `acme-docs` | documentation adapter | Reads `<article class="acme-operation" data-verb data-route>` blocks, including several operations per page, with `<dt data-*>` parameters and `<li data-path>` response fields |
| `acme-catalog` | evidence provider for `acme/catalog` | Reads catalog files with one operation per line: `GET /v1/path name:type name:type!` (`!` marks required) |
| `acme-requests` | request builder | Sorts query parameters and adds the required `x-acme-api-version` header to every `/v1/` request |
| `acme-token` | authentication provider | Exchanges `ACME_CLIENT_SECRET` at `options.tokenUrl` for a bearer token that expires |
| `acme-envelope` | acceptance classifier | Accepts `{"result":{"code":0}}`, rejects other codes, and reports anything else as unknown |
| `acme-locales` | probe provider | Probes `locale=en-US`, `fa-IR`, and `de-DE` on operations that document a `locale` parameter |

Because the token provider calls the token endpoint itself, the plugin declares `requires.network` and must be allowed
explicitly. It declares the one secret it needs.

```json
{
  "apiBaseUrl": "https://api.acme.example/",
  "sources": [
    { "id": "docs", "kind": "documentation/html", "location": "https://docs.acme.example/" },
    { "id": "catalog", "kind": "acme/catalog", "location": "./acme-catalog.txt" }
  ],
  "auth": { "type": "plugin", "provider": "acme-token" },
  "acceptance": { "classifier": "acme-envelope" },
  "plugins": [
    {
      "module": "./examples/plugins/acme/plugin.mjs",
      "options": { "tokenUrl": "https://auth.acme.example/token" },
      "allowNetwork": true,
      "secrets": { "ACME_CLIENT_SECRET": "${ACME_CLIENT_SECRET}" }
    }
  ]
}
```

The plugin is exercised by:

- `test/conformance.test.ts`, which runs every extension through the public conformance suites, and runs the catalog
  provider alongside built-in HTML, OpenAPI, collection, and runtime results.
- `test/example-plugin.test.ts`, which configures the plugin like a third-party plugin and runs the CLI against a
  local mock of the Acme documentation, token endpoint, and API: a dry run, a live run, and a run whose token endpoint
  fails.

See [docs/extension-api.md](../../../docs/extension-api.md) for the extension API it uses.
