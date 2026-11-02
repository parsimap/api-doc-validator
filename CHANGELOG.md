# Changelog

## Unreleased

### Breaking changes

- Rename the CLI option `--env-file <file>` to `--env <file>` to avoid Node intercepting the option before the validator runs (#84). Update existing commands; no compatibility alias is available. The default remains `.env` and is still ignored when missing, but a file named with `--env` must now exist: a missing one is a command-line error (exit 1). Existing process environment values still take precedence.
