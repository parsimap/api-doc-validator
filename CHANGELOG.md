# Changelog

## Unreleased

### Breaking changes

- Automatic application-status discovery now considers only top-level object fields (#79). Nested fields such as `result.status` and root-array fields such as `[].status` require `acceptance.applicationStatus.fieldPaths`, for example `["result.status", "[].status"]`. Each configured path applies only where documented fields or response examples contain it. Without a matching status criterion, successful HTTP responses use HTTP-only acceptance.

- Rename the CLI option `--env-file <file>` to `--env <file>` to avoid Node intercepting the option before the validator runs (#84). Update existing commands; no compatibility alias is available. The default remains `.env` and is still ignored when missing, but a file named with `--env` must now exist: a missing one is a command-line error (exit 1). Existing process environment values still take precedence.
