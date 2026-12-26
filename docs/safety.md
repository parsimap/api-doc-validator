# Safety

What the validator sends, where it sends it, and what it keeps out of its output. To report a vulnerability, see the [security policy](../SECURITY.md).

- [Requests](#requests)
- [Origins](#origins)
- [Credentials](#credentials)
- [Redaction](#redaction)
- [Plugins](#plugins)

## Requests

- Only the safe methods `GET`, `HEAD`, `OPTIONS`, and `TRACE` run by default. Every other method, including ones the validator does not recognize (a manual contract may name any method), is treated as a write and blocked unless `allowWriteMethods` is set.
- Probes are deterministic and bounded.
- No authentication-bypass testing is generated.
- No broad fuzzing or random high-volume combinations are generated.
- Per-host pacing and low default concurrency limit accidental load.

## Origins

- Documentation pages are read only from the documentation origin: a page that redirects to another origin is recorded as a fetch failure and the target is never contacted. Runtime requests and OpenAPI documents follow the same rule for their own boundaries.

## Credentials

- Unresolved credentials cause execution to be skipped, including `${VAR}` references to unset environment variables.
- Probes never remove or alter a configured or documented credential parameter.

## Redaction

- API keys, tokens, authorization values, cookies, and configured secrets are redacted. Every configured `auth.headers` and `auth.query` value counts as a credential at any length, whatever its name; only `Accept`, `Content-Type`, `Content-Length`, and `User-Agent` are not. Known secrets are also redacted in their URL-encoded forms, such as `%2B` for `+`, and in the escaped forms JSON encoders write inside strings (`\"`, `\\`, `\/`, and `ä`-style escapes), which matters when a body is not parseable JSON, for example after truncation. A credential an authentication plugin returns as `Bearer <token>` is known by its token alone too.
- Redaction depends on context. Captured content (request and response bodies, headers, examples, observed values, and URLs or timestamps an API returns), messages, and report text lose every known secret wherever it appears, even inside other text, in any URL encoding (percent escapes in any letter case). Validator metadata outside captured content (timestamps, run and evidence IDs, versions, content hashes, artifact references, pointers, and vocabulary such as readiness states), the scheme and host of URLs the validator builds, and relative artifact links in its reports keep their form when they merely contain a secret shorter than six characters, so a credential such as `7` cannot rewrite dates or break references. In report text, only the validator's own fixed wording (summary labels, headings, and empty-state notes) is protected the same way; a short secret inside text taken from documentation, Postman, or a response, such as a description, is redacted even inside a longer word. A value that equals a secret, or contains one of six or more characters, is redacted everywhere. Object keys follow the metadata rule: a key loses secrets of six or more characters anywhere, and inside captured content a key that equals a secret is replaced too, so a response that keys a map by a token does not keep it.
- JSON and text output is recursively sanitized at the shared serialization boundary, including credentials embedded in nested URLs, structured evidence entries, and serialized request bodies.
- Use `redaction.sensitiveNames` to add case-insensitive, whole-name matches for provider-specific credentials, for example `{"redaction":{"sensitiveNames":["proof","X-Provider-Proof"]}}`. Documented examples, defaults, and enum values of these names, including numbers and values nested in schemas, are then treated as known secrets and removed from the whole output, so do not list a name whose documented values are ordinary words or small numbers.
- Built-in checks judge a response before redaction, so masking a field such as `auth` does not change a verdict. Booleans are never masked by name, and a masked number keeps its observed type.

## Plugins

- Plugins load only from explicitly configured local files. Their requests and probes pass the same safety decision as built-in ones, and credentials they receive or acquire are redacted.
