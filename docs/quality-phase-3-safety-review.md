# Phase 3: Safety-critical code review

Part of the [code-quality assessment plan](quality-assessment-plan.md), tracked in #66. Reviewed `src/redact.ts`, `src/http.ts`, `src/execution-safety.ts`, `src/plugins/guard.ts`, and the plugin authentication and request-builder guards they depend on. The branch first merged `master` at `8747402` (#70–#73), so the review covers that code too.

## Summary

- **Four defects let a credential or an unintended request out. All are fixed with tests:**
  - A credential used as a JSON object key in a response survived redaction.
  - A credential written with JSON escapes (`\/`, `ä`) survived in a response body that isn't parseable JSON, such as one truncated at `maxResponseBytes`.
  - A token from an authentication plugin, returned as `Bearer <token>`, survived when the API echoed the bare token.
  - A manual contract's request example could name any HTTP method, and every method except `POST`, `PUT`, `PATCH` and `DELETE` ran by default, so `PURGE`, `MKCOL` or `MOVE` were sent without `allowWriteMethods`.
- **The redaction design question has a clear answer.** Redaction runs at two layers: once when `http.ts` captures an execution, and again at the shared writers that serialize every file. All 33 writer calls passed the run's secrets. Two gaps are now closed: the secrets argument was optional, and the `inspect` text report was printed without redaction.
- **Property-based tests now state the redaction invariants** instead of examples (fast-check 4.10.2, a pinned dev dependency). They found three of the four defects above, and one regression in the first fix.
- **`http.ts` redirect handling, the response-size cap, retries, host pacing, the plugin guard and the request-builder guard held up** under review. One robustness gap is recorded: plugin adapters and evidence providers have no timeout.

## How redaction works

Two layers:

1. **At capture.** `http.ts` redacts each execution before returning it: request URL and headers, request body, every attempt, and the final response. Everything computed afterwards (shapes, comparisons, catalogs) starts from redacted data.
2. **At write.** `writeJson`, `writeCompactJson` and `writeText` redact again with the run's known secrets. Every file in the output package goes through one of them.

Known secrets come from `collectSecrets`: configured headers and query values at any length, the scheme-less part of sensitive headers, the `token`/`password`/`value` fields, plugin-declared secrets, and credentials acquired at runtime. Each secret is matched in its raw form, its URL encodings, and now its JSON-escaped forms. Captured content loses every secret at any length. Validator metadata (timestamps, IDs, hashes, artifact paths) loses only secrets of six or more characters, or a value equal to a secret, so a one-character credential can't corrupt the package (#36, #53).

Changes in this phase:

| Gap | Fix |
|---|---|
| The writers' `secrets` argument defaulted to `[]`, so a forgotten argument compiled and silently skipped known-secret redaction. | Required (`e153e56`). All 33 existing calls already passed it. |
| `inspect` redacted the files it wrote but printed its text report as is. | The printed text is redacted with the run's secrets (`e153e56`); the inspect test asserts the planted credential never reaches stdout. |
| A crash prints `error.stack` from `cli.ts` without redaction. | Recorded. When configuration has loaded, the crash handler should redact with the run's secrets. |

## Findings

| Severity | Area | Finding | Status |
|---|---|---|---|
| High | `redact.ts` `redactDeep` | Object keys were copied unchanged. A response that keys a map by a token (`{"<token>": {...}}`) kept the token. | **Fixed** (`8b30a4a`). Keys lose secrets of six or more characters anywhere. Inside captured content, a key equal to a secret is replaced too. A validator-owned key such as `ok` or `json` is never rewritten because a short credential happens to equal it. |
| High | `redact.ts` `collectSecrets` | A plugin authentication provider's credential joined the redaction set exactly as returned, for example `Bearer abc123`. An API echoing the bare `abc123` kept it. Configured headers already added the scheme-less part. | **Fixed** (`8b30a4a`). Plugin-acquired and plugin-declared values are also known by the part after the scheme. |
| Medium | `redact.ts` `secretForms` | Only raw and URL-encoded forms were matched. A body that isn't parseable JSON keeps the encoder's escapes, so a secret with `/`, `"`, `\` or non-ASCII characters survived as `\/`, `\"`, `\\` or `ä`. PHP escapes slashes and non-ASCII by default, and Python escapes non-ASCII. Bodies truncated at `maxResponseBytes`, NDJSON and JSONP are all unparseable. | **Fixed** (`8b30a4a`, `5badded`). The four JSON-escape variants are secret forms, with `\u` hex digits matched in any case. |
| Medium | `execution-safety.ts` / `util.ts` `isLikelyWriteMethod` | The write check was a deny-list of four methods. HTML, OpenAPI, plugin-builder and curl inputs limit methods to the standard set, but a manual contract's `requestExamples[].method` accepts any string, and those examples are executed. | **Fixed** (`10c4d32`). The policy fails closed: only the RFC 9110 safe methods `GET`, `HEAD`, `OPTIONS` and `TRACE` run without `allowWriteMethods`. |
| Medium | `.github/workflows/mutation.yml` | The mutation gate that guards `redact.ts` and `http.ts` had a 30-minute timeout, but the in-place pilot runs one mutant at a time and needs over an hour. A run dispatched on this branch was cancelled at 30 minutes, so the scheduled gate could never report a score. | **Fixed** (timeout raised to 120 minutes). Making the pilot faster is Phase 4. |
| Low | `plugins/guard.ts`, `plugins/sources.ts` | Authentication providers time out after 12 seconds, but documentation adapters and evidence providers have no timeout, so a hanging plugin hangs the run. Plugins are trusted code (`docs/extension-api.md#trust-model`), so this is about robustness, not security. | Recorded. |
| Low | `cli.ts` | The crash handler prints `error.stack` without redaction (see above). | Recorded. |
| Info | `redact.ts` | Two keys of one object that both redact to `[REDACTED]` collapse into one entry. This needs two different known secrets used as keys in the same captured object. | Recorded. |
| Info | `redact.ts` | A secret of six or more characters that is a substring of the marker text (for example `REDACT`) rewrites earlier markers. That garbles the output text but leaks nothing. | Recorded. |
| Info | `redact.ts` | HTML-entity-encoded secrets (`&#45;`) aren't matched. No path writes a configured credential into HTML-escaped captured content except an API echoing HTML. | Recorded. |

Checked against existing issues: none of the open or closed issues (#18, #22, #24, #33, #36, #40, #53, #61) covered these four defects. The new `master` commits (#70–#73) don't touch the reviewed modules; #70 changes how Postman credentials are stored, which this review builds on.

### Reviewed without findings

- **Runtime redirects (`http.ts`).** Every hop must stay on the configured API origin, is re-checked by the shared safety decision, and is limited to five redirects. 301/302/303 rewrite the method and drop body headers as the HTTP specifications require. A redirect is never followed by `fetch` itself (`redirect: 'manual'`).
- **Response reading.** Bodies are capped at `maxResponseBytes`, a cut multi-byte character is dropped instead of becoming U+FFFD, and the truncation is recorded.
- **Retries.** Only idempotent methods are retried, only on network errors, 429 or 5xx, and only up to `request.retries`.
- **Host pacing.** Every request and every redirect hop waits for the per-host minimum interval.
- **Plugin guard.** Plugin inputs are deep-frozen copies. Outputs are validated (`validateProviderResult`, configured lineage), cloned, and stamped with plugin identity. A throwing or malformed `canHandle` is recorded and skipped.
- **Request builders.** A builder can't target another origin, and configured credentials are applied after the builder runs, so a plugin never sees them.
- **Authentication providers.** A credential may only set single-line header and query values. It can't change the method or URL, so skipping a second safety check after authentication is sound. Every value joins the redaction set before the request is sent.

## Property-based tests

`test/redaction-properties.test.ts` uses fast-check. Secrets are drawn from letters, digits, `-_.~+/=%@!&'()*;"\` and non-ASCII characters. They exclude `#`, which spells every fixed key and padding in the test, and the JSON skeleton characters, so any secret form left in the output can only be a leak. Three properties, 300 cases each:

1. **No form of a known credential survives in captured response content.** This covers six credential sources: configured header, configured query, Bearer, Basic password, plugin credential, and plugin-declared secret. Each secret is placed everywhere an API could echo it: header value, JSON value, JSON key, valid JSON body, truncated JSON body in each escape style, plain text, and URL- and form-encoded text.
2. **No form of a configured query credential survives in a request URL beyond its origin.**
3. **A short credential leaves validator metadata intact while it is removed from captured content.** This is the regression class of #36 and #53.

A deterministic test pins the escape edge cases the generator found. The file runs in about two seconds and is part of the mutation pilot's command suite.

## Mutation pilot

The pilot ran in CI on this branch (run `41200536405`, 56 minutes, after the timeout fix) and passes its 85% gate. It is close to the Phase 0 baseline, with 35 more mutants from the new redaction code:

| File | Baseline (Phase 0, local) | This branch (CI) | Killed | Timeout | Survived |
|---|---|---|---|---|---|
| `redact.js` | 95.27% (423 mutants) | 95.14% (453 mutants) | 430 | 1 | 22 |
| `http.js` | 98.18% (275 mutants) | 98.18% (275 mutants) | 264 | 6 | 5 |
| **All** | **96.42%** (811) | **96.29%** (846) | 694 | 7 | 27 |

The two new `redact.js` survivors are in the new code. Reviewing all survivors is part of Phase 4.
