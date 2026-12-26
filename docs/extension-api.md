# Extension API

The validator can be extended without forking it. A **plugin** is a local JavaScript module that contributes named,
typed extensions: documentation adapters, evidence providers, request builders, authentication providers, acceptance
classifiers, and probe providers. Everything a plugin contributes passes through the same validation, safety,
provenance, and redaction as built-in behavior, and appears in the same canonical artifacts.

The extension API is versioned separately from the tool. This document describes extension API **1.0**.

- [Stability and versioning](#stability-and-versioning)
- [Package root exports](#package-root-exports)
- [Writing a plugin](#writing-a-plugin)
- [Configuring a plugin](#configuring-a-plugin)
- [Trust model](#trust-model)
- [Extension contracts](#extension-contracts)
- [Plugins in the output package](#plugins-in-the-output-package)
- [Failure isolation](#failure-isolation)
- [Conformance helpers](#conformance-helpers)

The [Acme example plugin](../examples/plugins/acme/) contributes one extension of every kind and is run through the
conformance suites and end-to-end tests.

## Stability and versioning

Import only from the package root:

```js
import { definePlugin, defineDocumentationAdapter } from '@parsi_map/api-doc-validator';
```

The root is the only supported entry point. Every other module is internal and may change in any release. Internal
observation, diff, comparison, report, and output helpers are deliberately not exported.

`EXTENSION_API_VERSION` follows semantic versioning:

| Change | Version |
|---|---|
| A removed or changed export, field, or behavior a plugin relies on | major |
| A new optional capability, field, or export | minor |
| A fix that does not change the plugin contract | patch |

A plugin declares the extension API version it was built against as `apiVersion` (`"1.0"` or `"1.0.0"`). It is
compatible when the major versions match and the plugin's minor version is not newer than the validator's. An
incompatible plugin fails configuration validation, before any page is fetched, with a message that says whether to
upgrade the validator or use another plugin release. `checkApiCompatibility(declared, provided?)` applies the same rule.

## Package root exports

| Export | Kind | Purpose |
|---|---|---|
| `EXTENSION_API_VERSION` | constant | The extension API version this validator provides |
| `checkApiCompatibility` | function | Whether a declared `apiVersion` is compatible, with a reason and suggestion when not |
| `isSemanticVersion` | function | Whether a string is a semantic version |
| `definePlugin` | function | Validates and freezes a plugin manifest |
| `defineDocumentationAdapter` | function | Validates and freezes a documentation adapter |
| `defineEvidenceProvider` | function | Validates and freezes an evidence provider |
| `defineRequestBuilder` | function | Validates and freezes a request builder |
| `defineAuthenticationProvider` | function | Validates and freezes an authentication provider |
| `defineAcceptanceClassifier` | function | Validates and freezes an acceptance classifier |
| `defineProbeProvider` | function | Validates and freezes a probe provider |
| `ExtensionDefinitionError` | class | Raised by the `define*` helpers; `issues` lists every problem |
| `PLUGIN_CAPABILITIES` | constant | The capability names a plugin can declare in `provides` |
| `createSourceDescriptor` | function | Builds an immutable source snapshot with a stable ID and configured-source lineage |
| `createEvidenceItem` | function | Builds one evidence item with a stable ID |
| `declaredContractEvidence` | function | Turns a documented contract into declared evidence and an operation candidate, using built-in subject identities and value normalization |
| `subjects` | constant | Builders for operation, parameter, and response-field subject identities |
| `operationId` | function | The normalized operation identity (`operation:get:/items`) |
| `stableId` | function | A content-derived identifier |
| `sha256` | function | SHA-256 of a string, as a hexadecimal digest |
| `canonicalJson` | function | Key-sorted JSON used for identities and determinism checks; applies `JSON.stringify` normalization first; a root without a JSON representation (such as `undefined`) yields `undefined` |
| `validateProviderResult` | function | The core check every adapter and provider result passes before processing |
| `plainDataIssues` | function | Reports values that cannot cross an extension boundary (class instances, functions, cycles) |
| `validateSourceDescriptor` | function | Validates a source descriptor |
| `validateEvidenceItem` | function | Validates an evidence item |
| `validateEndpointContract` | function | Validates an endpoint contract projection |
| `sourceDescriptorSchema` | schema | JSON Schema for source descriptors |
| `evidenceItemSchema` | schema | JSON Schema for evidence items |
| `claimGroupSchema` | schema | JSON Schema for claim groups |
| `endpointContractSchema` | schema | JSON Schema for endpoint contract projections |
| `planningContractSchema` | schema | JSON Schema for planning contracts |
| `resolvedContractSchema` | schema | JSON Schema for resolved contracts |
| `extractionDiagnosticSchema` | schema | JSON Schema for provider and adapter diagnostics |
| `SOURCE_DESCRIPTOR_SCHEMA_VERSION` | constant | Source descriptor schema version |
| `EVIDENCE_ITEM_SCHEMA_VERSION` | constant | Evidence item schema version |
| `ENDPOINT_CONTRACT_SCHEMA_VERSION` | constant | Endpoint contract schema version |
| `checkDocumentationAdapterConformance` | function | Conformance suite for documentation adapters |
| `checkEvidenceProviderConformance` | function | Conformance suite for evidence providers |
| `checkRequestBuilderConformance` | function | Conformance suite for request builders |
| `checkAcceptanceClassifierConformance` | function | Conformance suite for acceptance classifiers |
| `checkProbeProviderConformance` | function | Conformance suite for probe providers |
| `assertConformance` | function | Throws with every failed check of a conformance report |

Types exported from the package root:

| Type | Describes |
|---|---|
| `ValidatorPlugin` | A plugin manifest with `setup` |
| `PluginCapability` | One of `PLUGIN_CAPABILITIES` |
| `PluginRequirements` | `requires`: network access and secret names |
| `PluginSetupContext` | What `setup` receives: API version, validated options, declared secrets |
| `PluginContributions` | What `setup` returns |
| `DocumentationAdapterDefinition` | A documentation adapter |
| `EvidenceProviderDefinition` | An evidence provider and the source kinds it claims |
| `RequestBuilderDefinition` | A request builder |
| `RequestBuildInput` | What a request builder receives |
| `RequestDraft` | What a request builder returns |
| `AuthenticationProviderDefinition` | An authentication provider |
| `AuthenticationContext` | What an authentication provider receives |
| `Credential` | What an authentication provider returns |
| `AcceptanceClassifierDefinition` | An acceptance classifier |
| `ClassificationInput` | What a classifier receives |
| `ClassifierResponse` | The bounded response view a classifier reads |
| `Classification` | What a classifier returns |
| `AcceptanceOutcome` | `accepted`, `rejected`, or `unknown` |
| `ProbeProviderDefinition` | A probe provider |
| `ProbeGenerationInput` | What a probe provider receives |
| `ProbeDefinition` | One probe |
| `ProbeChange` | How a probe changes the baseline request |
| `ProbeSafety` | `read-only` or `state-changing` |
| `OperationReference` | Operation ID, method, and path |
| `SourceDescriptorInput` | Input of `createSourceDescriptor` |
| `EvidenceItemInput` | Input of `createEvidenceItem` |
| `DeclaredContract` | Output of `declaredContractEvidence` |
| `ProviderResultExpectations` | Identity a result must carry for `validateProviderResult` |
| `ApiCompatibility` | Output of `checkApiCompatibility` |
| `ConformanceReport` | A conformance report |
| `ConformanceCheck` | One check of a conformance report |
| `DocumentationAdapterFixture` | One adapter conformance fixture |
| `EvidenceProviderConformanceOptions` | Inputs and coexisting results for provider conformance |
| `RequestBuilderCase` | One request-builder conformance case |
| `ClassifierSample` | One classifier conformance sample |
| `ProbeProviderCase` | One probe-provider conformance case |
| `SourceDescriptor` | An immutable source snapshot |
| `SourceScope` | Environment, service, and validity window of a source |
| `SourceLineage` | A relation to another source |
| `EvidenceItem` | One normalized claim, observation, decision, or derivation |
| `EvidenceSubject` | What an evidence item is about |
| `EvidenceSourceReference` | Where in its source an evidence item comes from |
| `EvidenceModality` | `declared`, `observed`, `decided`, or `derived` |
| `EvidenceState` | `supports`, `contradicts`, or `unresolved` |
| `ExtractionResult` | What adapters and providers return |
| `ExtractionCompleteness` | `complete`, `partial`, or `unavailable` |
| `ExtractionDiagnostic` | A structured diagnostic |
| `ExtractionDiagnosticSeverity` | `info`, `warning`, or `error` |
| `OperationCandidate` | One extracted operation and its supporting evidence |
| `ClaimGroup` | Evidence about one subject, grouped across sources |
| `ClaimGroupStatus` | `agreement`, `conflict`, or `unresolved` |
| `ClaimValue` | One distinct value within a claim group |
| `EndpointContractProjection` | A versioned endpoint contract |
| `ValidationIssue` | A validation problem with its path |
| `ContractValidationIssue` | An endpoint contract validation problem |
| `AdapterContext` | What a documentation adapter receives besides the page |
| `Confidence` | A `canHandle` score from 0 to 1 with a reason |
| `EvidenceProviderContext` | What an evidence provider receives besides its input |
| `EvidenceProviderResult` | Extraction result with optional runtime secrets for an operation-target provider |
| `SourceInput` | An evidence provider input |
| `SourceDocument` | A file or response the core read for a plugin source kind |
| `ConfiguredSourceReference` | The configured source an input belongs to |
| `DocumentationContract` | The documented contract of one operation |
| `DocumentationPage` | A fetched documentation page |
| `Endpoint` | Method and path |
| `Evidence` | Parser evidence attached to contract fields |
| `ParameterContract` | One documented parameter |
| `ResponseField` | One documented response field |
| `RequestInput` | A documented request example |
| `MaterializedRequest` | An executable request |
| `JsonValue` | Any JSON value |

## Writing a plugin

```js
import { definePlugin, defineAcceptanceClassifier } from '@parsi_map/api-doc-validator';

const envelope = defineAcceptanceClassifier({
  name: 'acme-envelope',
  version: '1.0.0',
  classify({ response }) {
    const code = response.json?.result?.code;
    if (typeof code !== 'number') return { result: 'unknown', classification: 'envelope-missing', reason: 'No result.code.', evidence: { httpStatus: response.status } };
    return code === 0
      ? { result: 'accepted', classification: 'envelope-success', reason: 'result.code is 0.', evidence: { code } }
      : { result: 'rejected', classification: 'envelope-failure', reason: `result.code is ${code}.`, evidence: { code } };
  },
});

export default definePlugin({
  name: 'acme-validator-plugin',
  version: '1.0.0',
  apiVersion: '1.0',
  provides: ['acceptance-classifier'],
  requires: { network: false, secrets: [] },
  configSchema: { type: 'object', additionalProperties: false },
  setup: ({ options, secrets }) => ({ acceptanceClassifiers: [envelope] }),
});
```

The module's default export (or a named `plugin` export) is the plugin. Its manifest declares:

| Field | Meaning |
|---|---|
| `name` | Package-style name, unique per run (`acme-validator-plugin`, `@acme/validator-plugin`) |
| `version` | Semantic version of the plugin |
| `apiVersion` | Extension API version it was built against |
| `provides` | The capabilities it contributes; must match what `setup` returns |
| `requires.network` | `true` when the plugin performs its own network requests (for example, token acquisition) |
| `requires.secrets` | Names of secrets it needs |
| `configSchema` | JSON Schema (draft 2020-12) for its options; without one, options are rejected |
| `setup(context)` | Receives `{ apiVersion, options, secrets }` and returns its contributions |

`options` are validated against `configSchema` and frozen. `secrets` holds values for exactly the secret names the
plugin declared, and nothing else.
Extension names must be lowercase identifiers, unique within their kind, and must not shadow built-ins.

## Configuring a plugin

Loading a plugin always requires an explicit `plugins[]` entry:

```json
{
  "plugins": [
    {
      "module": "./plugins/acme/plugin.mjs",
      "options": { "tokenUrl": "https://auth.acme.example/token" },
      "allowNetwork": true,
      "timeoutMs": 30000,
      "secrets": { "ACME_CLIENT_SECRET": "${ACME_CLIENT_SECRET}" }
    }
  ],
  "sources": [
    { "id": "docs", "kind": "documentation/html", "location": "https://docs.acme.example/", "adapter": "acme-docs" },
    { "id": "catalog", "kind": "acme/catalog", "location": "./acme-catalog.txt" }
  ],
  "auth": { "type": "plugin", "provider": "acme-token" },
  "acceptance": { "classifier": "acme-envelope" }
}
```

| Field | Meaning |
|---|---|
| `module` | A relative (`./`, `../`) or absolute path to the plugin's entry file. URLs, `data:` modules, and package names are refused. Install a packaged plugin and reference its entry file, such as `./node_modules/acme-validator-plugin/dist/plugin.js` |
| `options` | Plugin options, validated against its `configSchema` |
| `allowNetwork` | Must be `true` for a plugin that declares `requires.network` |
| `timeoutMs` | Positive integer limiting each documentation-adapter or evidence-provider `extract` call; defaults to 30,000 ms |
| `secrets` | Values for exactly the secret names the plugin declares, usually `${ENV_VAR}` references |

Once a plugin is loaded, its source kinds are valid in `sources[]`, its adapters are valid in `sources[].adapter`, its
authentication providers are valid in `auth.provider`, and its classifiers are valid in `acceptance.classifier`.
Plugin adapters, request builders, and probe providers apply automatically wherever they claim an input.

Every problem — an incompatible API version, invalid options, a missing grant, contributions that do not match the
declared capabilities, a name collision, a contested source kind, or a failing `setup` — is reported as a
configuration error before any documentation is fetched or any request is sent.

## Trust model

A JavaScript plugin is executable local code. It runs in the validator's process with the same privileges as the
validator: it can read files, open network connections, and read environment variables. The validator cannot sandbox
it. Review a plugin as you would any dependency, and pin the version you reviewed.

What the validator does guarantee:

- **Loading is explicit.** Only modules named in `plugins[]` are loaded, and only from local files. Nothing found in
  documentation, a specification, or a response can cause code to be downloaded or executed.
- **Declared requirements are enforced at the boundary.** A plugin that declares network use must be allowed
  explicitly. A plugin receives only the secrets it declared, and only through its configuration entry; undeclared
  secrets are refused rather than passed. These checks rely on the plugin's own declaration, so they make intent
  reviewable; they do not stop a malicious plugin from opening connections itself.
- **Plugin output is validated before core processing.** Results that fail validation are discarded and recorded.
- **Core safety still applies.** Dry-run mode, write-method blocking, unresolved-placeholder detection, per-host
  pacing, probe caps, and response-size limits apply to plugin-built requests and plugin probes. A request builder
  cannot send requests to an origin other than `apiBaseUrl`.
- **Secrets are redacted.** Plugin secrets and every credential an authentication provider returns join the run's
  redaction set, at any length, before any request uses them, and every persisted artifact passes final redaction.
- **Plugins cannot write output.** There is no output-directory access; plugins contribute only through the typed
  boundaries below, and core projections write every artifact.

## Extension contracts

Every extension object is passed through its `define*` helper by the loader, so a plugin may also export plain objects.
All inputs a plugin receives are frozen copies; mutating them throws.
Asynchronous documentation-adapter and evidence-provider extraction is bounded by that plugin entry's `timeoutMs`.
Synchronous hooks (`canHandle`, `canBuild`, `build`, `classify`, and `generate`) cannot be interrupted by a promise
timeout; bounding them would require worker isolation. Authentication acquisition remains bounded by the request
timeout because it is part of network request execution.

### Documentation adapters

```ts
{ name, version, canHandle(page): boolean | { score: 0..1, reason }, extract(page, context): Promise<ExtractionResult> }
```

Plugin adapters register ahead of the built-in `html-semantic` fallback, so an adapter should claim only the pages it
understands. `context` carries the capture time, the `html-documentation` provider identity, HTML settings, and the
configured source. The result must name that provider, set `provenance.adapter` to the adapter's name, use
`documentation/html` as its kind, and keep `member-of` lineage to the configured source; `createSourceDescriptor` and
`declaredContractEvidence` produce exactly that.

### Evidence providers

```ts
{ name, version, sourceKinds: ['vendor/kind'], requiresOperationTargets?: true, canHandle(input), extract(input, context): Promise<EvidenceProviderResult> }
```

A provider claims namespaced source kinds that no built-in or other plugin claims. The core reads the configured
file, or fetches the URL with GET, a timeout, a 10 MB bound, and same-origin redirects, and passes it as
`input.document` (`locator`, `revision` as SHA-256, `mediaType`, `text`). A provider performs no acquisition of its own
and only ever sees inputs of its declared kinds.

A provider with `requiresOperationTargets: true` runs after the core merges operation candidates. Its `input.operationTargets` contains the merged method and path pairs. It returns evidence with an empty `operationCandidates` array and may return credential literals in `runtimeSecrets`. The core adds those literals to run redaction before writing artifacts. During `inspect`, `operationTargets` is empty because inspection does not merge operations.

Every provider result is checked by `validateProviderResult`: a valid source descriptor naming the provider and the
claimed kind; evidence that references that source and provider; no `decided` evidence (decisions come from explicit
corrections and reviewers); no metadata in the reserved `validator:` namespace; derivations that reference evidence
in the same result; candidates whose IDs match their endpoints and whose evidence exists; `UPPER_SNAKE_CASE`
diagnostics; and plain JSON data only. The core stamps the plugin's identity on the source descriptor; a provider
cannot declare it. Provider claims are ordinary declared evidence: they join claim groups with every other source,
and only explicit reconciliation policies select between disagreeing sources.

### Request builders

```ts
{ name, version, canBuild(contract): boolean | Confidence, build(input): { method, url, headers?, body? } }
```

A plugin builder materializes the operations it claims; the built-in REST builder handles the rest. When two builders
claim an operation with equal precedence, the operation's probe plan is blocked and each competing builder is reported
(`PLUGIN_EXTENSION_AMBIGUOUS`); the core never guesses which serialization is right. `build` receives
the operation, the reconciled planning contract, the documented example being materialized (absent when the baseline
is synthesized), the selected parameter values, and `apiBaseUrl`, `docsRoot`, and the user agent. It is synchronous;
signing that needs I/O belongs in an authentication provider.

The built request must use a supported method, an absolute http(s) URL on the `apiBaseUrl` origin without embedded
credentials or unfilled path templates, single-line header values, and no body on GET or HEAD. The core then adds
the configured static credentials and removes documented values for names the authentication provider owns. Generated
probes are derived from the built baseline, and every request still passes the shared execution-safety decision.

### Authentication providers

```ts
{ name, version, credentialNames?: { headers?, query? }, perRequest?: boolean, authenticate(context): Credential | Promise<Credential> }
```

Select a plugin provider with `"auth": { "type": "plugin", "provider": "<name>" }`. Built-in schemes need no plugin:

| `auth.type` | Fields | Sends |
|---|---|---|
| `static` (default) | `headers`, `query` | The configured headers and query parameters |
| `bearer` | `token` | `Authorization: Bearer <token>` |
| `basic` | `username`, `password` | `Authorization: Basic <base64>` |
| `api-key` | `in` (`header` or `query`), `name`, `value` | The key in the named header or query parameter |
| `cookie` | `name`, `value` | `Cookie: <name>=<value>` |
| `plugin` | `provider` | What the plugin provider returns |

A credential has `headers` and/or `query` and an optional `expiresAt`. Credentials are acquired only for requests
that passed the safety decision, never in dry-run mode. Acquisition is single-flight: concurrent requests share one
pending acquisition, a cached credential is reused until five seconds before `expiresAt`, and an expired one is
refreshed once. With `perRequest: true` the provider is called for every request, for example to sign it. A failed
acquisition is not retried within the run. Every credential value joins the redaction set before use.

### Acceptance classifiers

```ts
{ name, version, classify(input): { result, classification, reason, evidence } }
```

Select one with `acceptance.classifier`. Built-in classifiers:

| Classifier | Behavior |
|---|---|
| `application-status` (default) | HTTP failure rejects; otherwise the documented or configured application-status field decides; without one, HTTP success accepts |
| `http-status` | HTTP 2xx accepts; anything else rejects; application fields are ignored |
| `boolean-field` | `acceptance.booleanField.path` holds a boolean: `acceptedValue` (default `true`) accepts, the opposite rejects, anything else is unknown |

A plugin classifier receives the operation, the contract, and a read-only response view: status, content type,
headers, parsed JSON, and body text bounded to 64 KiB. It decides for every completed response, including non-2xx
ones; network failures and skipped executions are classified by the core. Its output must use `accepted`, `rejected`,
or `unknown`, a short kebab-case `classification`, a `reason`, and non-empty `evidence` of at most 2 KiB. Execution
records carry the classifier's name and plugin.

### Probe providers

```ts
{ name, version, maxProbes?, generate({ operation, contract, baseline }): ProbeDefinition[] }
```

Each probe changes the baseline request's query (`null` omits a parameter), headers (`null` removes one), or body. It
cannot change the method or target. Each probe declares:

| Field | Meaning |
|---|---|
| `id` | Stable within the provider; the core namespaces it as `plugin-<plugin>-<provider>-<id>` |
| `reason` | Why the probe is generated |
| `basis` | Documented parameters and/or request-example indexes that support it; each must exist in the contract |
| `expectedAcceptance` | `accepted` or `rejected` |
| `safety` | `read-only` or `state-changing`; must match the baseline method |

Each provider contributes at most `min(maxProbes, probe.maxProbesPerProvider)` probes per operation (default 4).
Probes that repeat a documented, built-in, or earlier plugin request (same method, URL with sorted query, headers with
case-insensitive names, and body) are dropped. Plugin probe families then take part in the same
round-robin selection as the built-in families under `probe.maxGeneratedPerEndpoint`. Write methods stay blocked unless
`allowWriteMethods` is set. `probe-plan.json` shows each plugin probe's origin, safety, and basis, and every omitted
probe's reason.

## Plugins in the output package

Plugins contribute through core projections; they never write files.

| Artifact | Plugin participation |
|---|---|
| `plugins.json` | Written when plugins are configured: each plugin's identity, module, capabilities, network requirement, granted secret names (`requires.credentials`, never values), contributed extensions, and every plugin diagnostic with a link to the affected endpoint report |
| `manifest.json` | `plugins` lists loaded plugins; `artifacts.plugins` links `plugins.json`; `PLUGIN_FAILURES` counts recoverable failures; `configuration.authentication` and `configuration.acceptance` name the selected provider and classifier |
| `sources.json`, `evidence-ledger.json` | Plugin-produced snapshots carry `plugin` (name, version, API version); their evidence carries provider and adapter provenance |
| `claim-groups.json`, contracts, `source-map.json` | Plugin evidence is ordinary evidence with its source identity and modality |
| `probe-plan.json` | Plugin probes carry `origin` |
| Execution evidence | Plugin probes carry their plugin and provider; classifications carry `classifier` |
| `report.json`, `decisions.json`, `inventory.json` | Plugin failures that affected an operation appear as pending decisions |
| `discovery.json` | `pluginSources` lists plugin-kind sources with their diagnostics |

Package integrity checks that every plugin-attributed source and every plugin diagnostic names a loaded plugin, and
that diagnostics reference known operations and reports.

## Failure isolation

A plugin exception, output that fails validation, or an ambiguous claim is recorded as a `PLUGIN_EXTENSION_FAILED`,
`PLUGIN_OUTPUT_INVALID`, or `PLUGIN_EXTENSION_AMBIGUOUS` diagnostic and the run recovers:

| Failing extension | Recovery |
|---|---|
| Adapter `canHandle` or `extract` | The page is extracted by the next compatible adapter; the extraction result carries `PLUGIN_ADAPTER_FAILED` |
| Provider | The source is registered as unavailable and contributes no evidence |
| Request builder `canBuild` | The built-in builder handles the operation |
| Request builder `build` | The operation's probe plan is blocked |
| Builders with equal precedence | The operation's probe plan is blocked; each competing builder is reported |
| Authentication provider | The operation's requests are skipped; acquisition is not retried |
| Acceptance classifier | The response is classified `unknown` (`classifier-error`) |
| Probe provider | The provider contributes no probes for the operation |

Each failure appears in `plugins.json`, as a manifest warning, and as a pending decision in every affected endpoint
report. Errors in plugin loading and configuration are not recoverable and stop the run before acquisition.

## Conformance helpers

The conformance helpers run with any test framework and return a report of named checks; `assertConformance` throws
with every failed check.

```js
import { assertConformance, checkDocumentationAdapterConformance } from '@parsi_map/api-doc-validator';

assertConformance(await checkDocumentationAdapterConformance(acmeDocs, [
  { page: { url, html, contentType: 'text/html' }, expectedOperations: ['operation:get:/v1/orders', 'operation:get:/v1/orders/{orderId}'] },
]));
```

| Helper | Checks |
|---|---|
| `checkDocumentationAdapterConformance(adapter, fixtures)` | Claims its fixtures, deterministic extraction, valid output, valid contract projections, expected operations, multiple-operation pages, provenance, completeness and diagnostics, configured-source lineage, no object leakage |
| `checkEvidenceProviderConformance(provider, { inputs, coexisting })` | Claims its inputs, deterministic output, valid output, source identity stable across capture times and unique across inputs, valid subjects, no implied authority, coexistence with other providers' results in one ledger without suppressing their claims |
| `checkRequestBuilderConformance(builder, cases)` | Claims its cases, valid requests through the core materializer, determinism, resolved placeholders, redaction of configured credentials, write methods blocked |
| `checkAcceptanceClassifierConformance(classifier, samples)` | Expected outcomes, coverage of accepted, rejected, and unknown, vocabulary and compact evidence, determinism, graceful handling of non-JSON, empty, truncated, and server-error responses |
| `checkProbeProviderConformance(provider, cases)` | Produces probes, stable identifiers, bounded output, documented basis and safety, deduplication against built-in probes, a fair share under the global cap |

A check that the given inputs cannot exercise (for example, multiple-operation support without a multi-operation
fixture, or coexistence without coexisting results) is reported as `skipped`.
