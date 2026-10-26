# Phase 4 migration: stable public extension API

This document tracks the migration from the Phase 3 machine-readable providers to the Phase 4 goals described in
[`ARCHITECTURE_AND_ROADMAP.md`](../ARCHITECTURE_AND_ROADMAP.md#phase-4-stable-public-extension-api).
It records what Phase 3 already provides, what Phase 4 still needs, and the order in which the work lands.

## Phase 3 baseline

| Capability | Phase 3 state | Phase 4 relevance |
|---|---|---|
| Evidence-provider interface | `EvidenceProvider` and `DocumentationAdapter` in `src/sources/contracts.ts`; inputs are a closed union of built-in shapes | Becomes public; gains a generic `document` input for plugin source kinds |
| Provider registry | `DeterministicHandlerRegistry` with `registered`, `built-in-format`, and `fallback` tiers; only built-ins are registered | Plugin providers and adapters register at the `registered` tier |
| Source kinds | Fixed `SOURCE_KIND_PROVIDERS` map; unknown kinds are configuration errors | Plugin providers declare the kinds they claim |
| Provider-boundary validation | `assertValidExtractionBoundary` checks source and evidence shape | Extended to candidates, diagnostics, provenance, and identity for every plugin result |
| Request materialization | `materializeRequest` for ordinary REST requests; no extension point | Request builders select per operation; the built-in builder stays the default |
| Authentication | Static `auth.headers` and `auth.query` | Built-in bearer, basic, API-key, and cookie schemes; plugin providers with run-scoped caching |
| Acceptance | `classifyAcceptance` with HTTP status and the application-status policy | Named classifiers: `application-status` (default), `http-status`, `boolean-field`, and plugin classifiers |
| Probes | Six built-in families with fair selection under `maxGeneratedPerEndpoint` | Plugin probe families join fair selection, bounded and deduplicated |
| Package entry point | None; `package.json` has no `exports` | A documented package root |
| Plugin loading | Not possible | Explicit, local-only, version-checked before any network activity |

## Gap analysis

| Phase 4 feature | Gap before this migration |
|---|---|
| 1. Public package exports | No package root; extensions would import internal file paths |
| 2. Plugin manifest and compatibility | No manifest, API version, capability declaration, or configuration schema |
| 3. Evidence providers and documentation adapters | Interfaces exist but cannot be registered from outside; no helpers for building sources and evidence |
| 4. Request builders | Not implemented |
| 5. Authentication providers | Only static header and query credentials |
| 6. Acceptance classifiers | One hard-coded classifier; no boolean-field classifier |
| 7. Probe providers | Not implemented |
| 8. Plugin loading and trust model | Not implemented or documented |
| 9. Plugin participation in canonical artifacts | Source descriptors carry no plugin identity; no plugin registry artifact; failures would abort the run |

## Design decisions

- **One package root, one API version.** `src/index.ts` is the only supported import path. `EXTENSION_API_VERSION`
  follows semantic versioning. A plugin declares the API version it was built against; it is compatible when the
  major versions match and the plugin's minor version is not newer than the validator's.
- **Named boundaries, no hooks.** Plugins contribute documentation adapters, evidence providers, request builders,
  authentication providers, acceptance classifiers, and probe providers. There is no generic hook, no access to the
  output directory, and no access to report or comparison internals.
- **A plugin is a manifest plus `setup`.** The manifest declares name, version, API version, provided capabilities,
  network and secret requirements, and an optional JSON Schema for options. `setup` receives validated options and
  only the secrets it declared, and returns its contributions. Contributions must match the declared capabilities.
- **Loading is explicit and local.** Only `plugins[]` entries in configuration are loaded, by local file path. URLs,
  `data:` modules, and bare package names are rejected. Incompatible or misconfigured plugins fail configuration
  validation before crawling or execution. A plugin that needs network access must be enabled with
  `allowNetwork: true`; a plugin that needs secrets receives them only through its configuration entry.
- **Plugin output is validated before core processing.** Provider results go through the same boundary validation as
  built-ins plus provenance and identity checks. Built requests, classifications, and probes are validated against
  typed contracts. Invalid output is treated like an exception.
- **Plugins never outrank core safety.** Write-method blocking, placeholder detection, dry-run, probe caps, and
  redaction apply to plugin-built requests and plugin probes exactly as to built-in ones.
- **Plugin identity travels with evidence.** Plugin-provided source descriptors carry a `plugin` field (source
  descriptor schema 1.2.0); plugin probes, classifications, and diagnostics name their plugin and extension. Canonical
  artifacts stay core-owned; a new `plugins.json` lists loaded plugins, their extensions, and diagnostics.
- **Recoverable failures are isolated.** A failing adapter falls back to built-in extraction for that page; a failing
  provider skips its source; a failing builder blocks that operation's plan; a failing authentication provider skips
  that operation's requests; a failing classifier yields `unknown`; a failing probe provider contributes no probes.
  Each failure is a diagnostic in `plugins.json`, a manifest warning, and a pending decision in the affected endpoint
  report, so the run completes and says what was affected.

## Implementation order

Each step lands as its own conventional commit with tests.

1. **Public package root** — `src/index.ts`, `package.json` exports, extension API version and compatibility rules,
   `define*` helpers with structural validation, and source/evidence construction helpers.
2. **Plugin manifest and loading** — `plugins[]` configuration, explicit local loading, option-schema validation,
   network and secret gating, duplicate-name detection, and source-kind/adapter registration before source resolution.
3. **Plugin evidence providers and adapters** — registered-tier registration, generic document inputs for plugin
   source kinds, output validation, plugin identity on source descriptors, and adapter fallback on failure.
4. **Request builders and authentication** — builder selection, request validation, built-in authentication schemes,
   plugin authentication with single-flight refresh, and redaction of acquired credentials.
5. **Acceptance classifiers** — named built-in classifiers, plugin classifiers, output validation, and failure isolation.
6. **Probe providers** — bounded, deduplicated plugin probes under fair selection and core safety.
7. **Plugin artifacts and failure isolation** — `plugins.json`, manifest plugin registry and warnings, endpoint-level
   decisions for plugin failures.
8. **Conformance helpers** — reusable checks for adapters, providers, builders, classifiers, and probe providers.
9. **Example plugin, end-to-end coverage, and documentation** — an external-style plugin run through dry-run and
   mocked execution, the public API reference, and the trust model.

## Status

- [x] Gap analysis and plan
- [x] Public package root — `feat(extension): publish a versioned package-root extension API`
- [x] Plugin manifest and loading — `feat(plugins): load explicitly configured plugins before source resolution`
- [x] Plugin evidence providers and adapters — `feat(sources): run plugin evidence providers and documentation adapters`
- [x] Request builders and authentication — `feat(requests): add request builders and authentication providers`
- [x] Acceptance classifiers — `feat(acceptance): select named acceptance classifiers`
- [x] Probe providers — `feat(probes): add bounded plugin probe providers`
- [x] Plugin artifacts and failure isolation — `feat(output): publish the plugin registry and isolate plugin failures`
- [x] Conformance helpers — `feat(examples): add an external-style Acme plugin`, `feat(extension): add reusable conformance helpers`
- [x] Example plugin, end-to-end coverage, and documentation — `test(plugins): run the example plugin through dry and mocked live runs`, [extension API reference](extension-api.md), README

### Schema version changes

| Schema | Before | After | Reason |
|---|---|---|---|
| Source descriptor | 1.1.0 | 1.2.0 | Optional core-stamped `plugin` identity |
| Manifest | 1.0.0 | 1.1.0 | Required `plugins` list; optional `artifacts.plugins`; `PLUGIN_FAILURES` warning |
| Probe plan | 1.0.0 | 1.1.0 | Optional per-case `origin` for plugin probes; specific omission reasons |
| Plugin registry (`plugins.json`) | — | 1.0.0 | New artifact |

Artifact paths are unchanged. `plugins.json` is written only when plugins are configured. The manifest's
`configuration` gains `acceptance.classifier` and `authentication.type`/`provider`; `discovery.json` gains
`pluginSources`.

Configuration gains `plugins[]`, built-in authentication schemes (`auth.type` with `token`, `username`,
`password`, `in`, `name`, `value`, `provider`), `acceptance.classifier` and `acceptance.booleanField`, and
`probe.maxProbesPerProvider`. Existing configurations keep their behavior: `auth.headers`/`auth.query` are the
`static` scheme and `application-status` remains the default classifier.

## Exit criteria

| Roadmap exit criterion | Evidence |
|---|---|
| A documented package-root extension API is published | `src/index.ts` behind `package.json` exports; [extension-api.md](extension-api.md) documents every export, and `test/public-api.test.ts` checks the documentation and the exports against each other |
| A third-party evidence provider passes the provider conformance suite alongside built-in HTML, OpenAPI, collection, and runtime providers | `test/conformance.test.ts` runs the Acme catalog provider with HTML, OpenAPI, Postman, and runtime results in one ledger, and runs the built-in providers through the same suite |
| At least one external-style example plugin passes all conformance suites | The [Acme plugin](../examples/plugins/acme/) imports only the package root and passes the adapter, provider, request-builder, classifier, and probe-provider suites |
| Compatibility behavior is tested across supported API versions | `test/extension-api.test.ts` covers older, equal, and newer minor versions, other majors, and malformed versions against several provided versions; `test/plugin-loading.test.ts` rejects incompatible plugins before acquisition |
| Plugin loading is always explicit | `test/plugin-loading.test.ts`: only `plugins[]` file paths load; URLs, `data:`, `file:` URLs, and package names are refused; source kinds and adapters are unknown until their plugin is configured |
| Security and trust implications are documented | [Trust model](extension-api.md#trust-model) and README |
| The core validator completes when a recoverable plugin error occurs and reports the affected operation | `test/example-plugin.test.ts` (failing token endpoint), plus adapter, provider, builder, classifier, and probe-provider isolation tests |
| Plugin-contributed facts pass artifact schema, reference-integrity, provenance, and redaction tests | End-to-end runs pass package integrity with plugin-attributed sources and diagnostics; `test/plugin-artifacts.test.ts` covers integrity failures and the redacted schema; no output file contains a plugin secret or an acquired credential |

## Known limitations carried into Phase 5

- Plugins run in the validator's process. `requires.network` and `requires.secrets` make intent explicit and gate
  configuration, but cannot stop a plugin from opening connections or reading the environment itself.
- Plugin modules are referenced by file path; package-name resolution is intentionally not supported.
- Request builders are synchronous and their requests must stay on the `apiBaseUrl` origin. Signatures that need I/O
  or must cover the final request belong in a per-request authentication provider.
- One acceptance classifier applies to a run; per-operation selection is left to the classifier's own logic.
- Plugins contribute findings indirectly, through evidence, executions, and classifications that core comparison
  evaluates; there is no direct finding contribution, and `decided` evidence stays reserved for explicit decisions.
- Probe plans list header names before authentication, so credentials a plugin provider adds do not appear in them.
- Request-body serialization strategies and stateful authentication flows beyond token acquisition remain Phase 5 items.
