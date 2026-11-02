# Changelog

## Unreleased

### Breaking changes

- Rename the CLI option `--env-file <file>` to `--env <file>` to avoid Node intercepting the option before the validator runs (#84). Update existing commands; no compatibility alias is available. The default remains `.env`, missing files are ignored, and existing process environment values take precedence.
