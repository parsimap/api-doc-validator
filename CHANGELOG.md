# Changelog

## Unreleased

### Breaking changes

- An operation that a source identifies by method and path, but whose contract no source supplies, is now listed instead of dropped (#143, #144). This applies to every source kind: a Postman request that matches no documented operation, or a request example that a documentation page shows for a second operation. Each such operation appears in `inventory.json` with a `planningBlock` (`OPERATION_CONTRACT_UNAVAILABLE`, the reason, and the identifying sources), in a new `Operations without a contract` section of `run-review.md`, and in its own endpoint report. No request is planned or sent for it, even with `allowWriteMethods`. Because it was not run, its readiness is `review-required`, so a run that was `candidate-ready` can become `review-required`. The inventory schema version is now `1.1.0`. An unresolved Postman variable inside a request path now keeps its name as a template segment (`{{direction}}/eta` becomes `/{direction}/eta`, not `/{}/eta`), so a listed identity names the segment it is missing; matching still treats the segment as a wildcard.

- OpenAPI operations that declare `security` now run only when a complete alternative can be matched to configured credentials (#86). Add `auth.securitySchemes` mappings when a specification declares several schemes; inference is intentionally limited to a single declared scheme with a matching credential location. Unmatched operations are recorded as `security-unsatisfied` instead of being probed unauthenticated. Built-in and plugin mappings are operation-specific and do not also send the top-level credential unless the selected alternative maps a scheme to `"configured"`.

- Automatic application-status discovery now considers only top-level object fields (#79). Nested fields such as `result.status` and root-array fields such as `[].status` require `acceptance.applicationStatus.fieldPaths`, for example `["result.status", "[].status"]`. Each configured path applies only where documented fields or response examples contain it. Without a matching status criterion, successful HTTP responses use HTTP-only acceptance.

- Rename the CLI option `--env-file <file>` to `--env <file>` to avoid Node intercepting the option before the validator runs (#84). Update existing commands; no compatibility alias is available. The default remains `.env` and is still ignored when missing, but a file named with `--env` must now exist: a missing one is a command-line error (exit 1). Existing process environment values still take precedence.
