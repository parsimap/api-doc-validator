# Phase 2: Type safety and error handling

Part of the [code-quality assessment plan](quality-assessment-plan.md), tracked in #66. Started from the integration branch at `373300b`.

## Summary

- **Strict-mode errors: 456 → 407.** `src/plugins` (22) and `src/output` (27) now compile with no strict-mode errors, and the ratchet keeps them at zero.
- **None of those 49 errors was a runtime bug.** They were a stale optional type, parameters looser than their callers, and narrowing the compiler couldn't follow. All tests passed unchanged before and after. A spot check of the small directories found the same pattern, so the remaining errors are mostly typing debt rather than hidden crashes.
- **The catch and boundary audits found two real defects, both fixed here with tests:**
  - An invalid regular-expression `allow`/`deny` crawl filter silently matched nothing, so a mistyped `deny` excluded nothing.
  - A malformed Postman collection crashed the run with a bare `TypeError`, after crawling and extraction had already run.
- **Remaining strict errors** (234 in `test`, 153 in root `src` modules, 20 in small directories) should wait for Phase 1 moves 4 and 5, because most sit in modules those moves split or relocate.

## Strict null checking

| Directory | Before | After | Cause |
|---|---|---|---|
| `src/plugins` | 22 | 0 | `Registered<T>.plugin` was typed optional under a stale comment ("built-ins have no plugin"), but every registered extension is created with its plugin and built-ins are never registered. Making it required removed 20 errors and six dead fallbacks (`'unknown'`, `''`, `null`). The other two came from a lineage check written so the compiler couldn't see that the message was always set. |
| `src/output` | 27 | 0 | Three output writers accepted a config whose `outputDir` is optional and then wrote into it; they now require it. Map get-or-insert expressions and evidence lookups the compiler couldn't narrow. `filter(Boolean)` without a type predicate. A response-catalog grouping that checked the status, then read it back as possibly undefined. |

Commits: `c95a349` (plugins), `4a703d1` (output).

Found along the way: `writeIndex` in `src/report.ts` is called only by `test/report.test.ts`. Production writes the index through `writeRunArtifacts`, so `writeIndex` is a dead wrapper kept alive by its test.

### What's left

| Area | Errors | Where | Recommendation |
|---|---|---|---|
| `test` | 234 | `output-model`, `extract`, `contract-result`, `html-selectors`, `html-sections`, `probes` tests lead. 177 are TS18048, reading optional fields in assertions (`result.parameters[0].name`). | Last. Fix per test file when the module under test is touched. |
| Root `src` modules | 153 | `output-model` 28, `compare` 19, `report` 15, `extract` 11, `probes` 10, `html-sections` 10, `cli` 10, then 14 more files | After Phase 1 move 4 (split `types.ts`) and move 5 (relocate root modules). Many errors trace to the loose shared types in `types.ts`, and every one of these files moves. |
| Small directories | 20 | 12 modules across `configuration`, `contracts`, `extension`, `openapi`, `reconciliation`, `sources` | Any time; one pull request per directory. The two sites examined closely (`extension/evidence.ts`, `semantic-html.ts`) are false positives: an early throw or the curl parser's own URL check already guarantees the value. |

## Bare `catch {}` audit

There are 42 bare `catch` blocks in `src` (counted before this phase's changes). Every one wraps a parse, decode or file-system call whose failure has a defined meaning; none exists to hide the application's own errors. A few `try` blocks are wider than the call they guard, though, listed below.

| What the `try` guards | Count | Typical fallback |
|---|---|---|
| `new URL(...)` | 26 | Report an issue or diagnostic, return `undefined`/`false`/`null`, or fall back to the raw string |
| `decodeURI`/`decodeURIComponent`, and encoding a secret | 7 | Keep the raw or encoded text |
| `JSON.parse` | 3 | Keep the text, or record a diagnostic |
| `fs.stat` | 3 | Report the file as missing |
| A regular expression, a CSS selector, a JavaScript parse | 3 | Fall back to a substring match, no match, or a second parse mode |

Findings:

| Severity | Location | Finding | Status |
|---|---|---|---|
| Medium | `src/util.ts` `matchesAny` | An invalid `/…/` crawl filter fell back to a plain-text match on the whole pattern, slashes included, which in practice never matches. A `deny` entry with a typo excluded nothing, without a warning. | **Fixed** (`1e9e4aa`): configuration loading rejects invalid expressions, top-level and per source, with the path and a suggestion. The README now documents the `/…/` syntax, which it didn't before. |
| Low | `configuration/sources.ts` (source file check), `plugins/load.ts` (plugin module check), `output/package-integrity.ts` | Every `fs.stat` failure, including permission errors, is reported as "does not exist or is not a file". | Recorded. Include the error code in the message. |
| Low | `extract.ts:639`, `http.ts:242` | The `try` covers more than the parse call: parameter merging in one, origin rewriting in the other. A bug in that extra code would be swallowed as an invalid URL. | Recorded. Narrow each `try` to the parse call. |
| Info | `redact.ts:204`, `redact.ts:235` | The same wide-`try` shape, but both fall back to a stricter redaction path, so a bug there fails safe. | No change. |
| Info | `assertions.ts:95`, `extract.ts:167` and others | Comments like `/* ignore */` and `/* noop */` say nothing about the fallback. | Recorded. When touching one, state what the fallback means, as `/* keep the encoded path */` already does. |

## Runtime validation at external inputs

| Input | Validation | Status |
|---|---|---|
| Configuration file | Ajv against `configurationFileSchema`, plus semantic checks: profiles, selectors, URLs, sources, authentication, reconciliation | ✓ Invalid crawl regexes are now also rejected (above) |
| Command-line arguments | Hand-written parser: unknown flags with suggestions, absolute-URL check, positive-integer `--max-pages` | ✓ |
| Plugin modules and plugin config | File check at load; Ajv against each plugin's `configSchema`; every provider result checked with `validateProviderResult` and stamped with plugin identity | ✓ |
| Manual contracts | Published `manual-contract.schema.json`, at configuration time | ✓ |
| Postman collections | None: the parsed file was cast to the collection type | **Fixed** (`5eba548`): checked at configuration time like manual contracts. Before, `{"item": {}}` crashed with `TypeError: items is not iterable`, naming neither the file nor the field. |
| OpenAPI documents | `@seriousme/openapi-schema-validator`, reference policy (origin, document count, byte limits), diagnostics instead of exceptions | ✓ |
| HTML documentation pages | Parsed with cheerio; treated as untrusted; unrecognized structure becomes diagnostics | ✓ |
| Swagger UI configuration JSON | Object check, with a diagnostic when unreadable | ✓ |
| Runtime API responses | Response-size caps and tolerant JSON parsing, covered by `resource-boundaries` tests | ✓ |
| `.env` file | Not audited in this phase | Open |

The Postman check lives in `src/postman.ts`, next to the parser whose assumptions it encodes. It adds one more `configuration` → root-module import, the same direction as the existing manual-contract check. Phase 1 move 2 (a shared schema validator) is the place to replace both with schema validation.
