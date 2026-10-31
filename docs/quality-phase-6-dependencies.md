# Phase 6: Dependencies and packaging

Part of the [code-quality assessment plan](quality-assessment-plan.md), tracked in #66. Started from the integration branch at `09967b4`.

## Summary

- **No vulnerabilities in runtime dependencies.** `npm audit` reports five moderate advisories, all in test tooling (`c8` and Stryker, through `glob`/`minimatch`). Both tools are on their latest releases, and the only automatic fix downgrades them by several major versions, so the advisories are recorded rather than forced.
- **Every runtime dependency is used**, and the package ships only what it should: compiled code, declarations, source maps, the extension API guide, the example plugin and the example config. No tests (#30 fixed that earlier).
- **`@types/node` now matches the supported Node version** (`^22.20.5`, was `^20.19.43`). It stays in `dependencies`. The plan said to move it to dev dependencies, but checking showed the published declarations need Node types.
- **That check found a type-surface leak:** a public plugin-facing type reaches `@apidevtools/json-schema-ref-parser`'s internal types through the OpenAPI provider. That leak is why consumers need Node types.

## Runtime dependencies

| Package | Used by | Purpose |
|---|---|---|
| `@apidevtools/json-schema-ref-parser` | `openapi/references.ts` | `$ref` resolution behind the reference policy |
| `@seriousme/openapi-schema-validator` | `sources/providers/openapi-document.ts` | OpenAPI document validation |
| `acorn`, `acorn-walk` | `openapi/discovery.ts` | Reading Swagger UI and Redoc bootstrap scripts |
| `ajv` | `configuration/schema.ts`, `output/artifact-validation.ts`, `plugins/load.ts` | Configuration, artifact and plugin-config validation (three instances; consolidating them is Phase 1 move 2) |
| `cheerio` | six modules | HTML parsing and extraction |
| `yaml` | two modules | YAML specifications and configuration |
| `@types/node` | published declarations (see below) | Node types for consumers |

## `@types/node`

The plan called for moving `@types/node` to dev dependencies, on the assumption that consumers don't need it. Testing it with the packed-consumer test showed otherwise:

- With `@types/node` as a dev dependency and a consumer project with no ambient types, compiling against the package fails: ``Cannot find name 'Buffer'`` in `@apidevtools/json-schema-ref-parser`'s declarations.
- The chain is `index.d.ts` → `sources/contracts.d.ts` → `sources/providers/openapi-document.d.ts` → `openapi/references.d.ts` → `@apidevtools/json-schema-ref-parser`'s `$Refs`.

**Decision:** keep `@types/node` in `dependencies` and align it with the supported Node version (`engines.node >= 22`). Node 22 types also keep the build from using APIs newer than the minimum runtime.

**Recommended follow-up:** the public plugin contracts in `sources/contracts.ts` shouldn't import from a built-in provider module. Moving the shared types into `sources/contracts.ts` itself (Phase 1, move 4) removes the leak. After that, `@types/node` can become a dev dependency, and the consumer test can compile with `types: []` to keep it that way.

## Audit

`npm audit` with dev dependencies (`--omit=dev` reports 0):

| Advisory | Severity | Path | Decision |
|---|---|---|---|
| `glob` AbortSignal cancellation bypass (GHSA-3g3m-2fjr-6pw4) | Moderate | `c8` → `test-exclude` → `glob` | Recorded. `c8` 12 is the latest release; `npm audit fix --force` would install `c8` 9. |
| `minimatch` globparts amplification (GHSA-g3hv-75wg-m249) | Moderate | `@stryker-mutator/core` → `minimatch` | Recorded. Stryker 10.1.1 is the latest release; the forced fix installs Stryker 3. |

Both affect only local and CI test tooling that runs against the repository's own files.

Nothing will flag the upstream fixes when they ship. The dependency-review workflow runs only on pull requests, and the repository has no Dependabot configuration. **Recommendation:** add `.github/dependabot.yml` with weekly `npm` and `github-actions` updates. It wasn't added here because it's a standing automation that opens pull requests in the repository, which is the owner's call.

`npm outdated` lists only `oxlint` (1.88.0 pinned; 1.90.0 is four days old, inside the two-week settling window this assessment used) and `@types/node` (now on the newest settled 22.x).

## Package contents

`npm pack` produces 303 files, 1,983 KB unpacked and 410 KB as a tarball:

| Kind | Files | Size |
|---|---|---|
| Compiled JavaScript | 99 | 849 KB |
| Source maps | 99 | 794 KB |
| Declarations | 99 | 245 KB |
| README, `docs/extension-api.md`, example plugin and config, `package.json` | 6 | — |

The source maps reference `src/*.ts`, which isn't shipped, and don't embed source content. They're still useful: with `--enable-source-maps`, a stack trace from a user's run names the exact TypeScript line, and maintainers can open that line in the repository. **Decision: keep them.** If package size starts to matter, drop them with `"!dist/src/**/*.map"` in `files` rather than embedding sources.

`package.json` has `"private": true`. The package is consumed as a packed tarball (`npm run test:package`, and the `clean packed consumer` CI job), not published to a registry. That's consistent with the current `files` list.
