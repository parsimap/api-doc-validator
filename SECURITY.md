# Security policy

## Reporting a vulnerability

Report vulnerabilities privately through
[GitHub private vulnerability reporting](https://github.com/parsimap/api-doc-validator/security/advisories/new). Do not
open a public issue. Include the version or commit, a minimal reproduction, and the impact. Remove real credentials and
private API data first.

Useful reports include a credential that reaches an output artifact, a request sent to an origin that the configuration
does not allow, a write request sent without `allowWriteMethods`, and plugin code loaded without configuration.

## Supported versions

Only the latest release receives security fixes.

## What the validator trusts

- **Configuration and plugins are trusted.** A plugin is code that runs with your privileges; see the
  [trust model](docs/extension-api.md#trust-model).
- **Documentation, specifications, collections, and API responses are not trusted.** They cannot run code or widen where
  requests are sent.
- **Output can contain API data.** Known credentials are redacted, but response bodies are kept as evidence. Review an
  output directory before sharing it.

## Dependency checks

`npm run quality:audit` checks the full lockfile, including the HTML parser bundled into the CLI.
The build includes the parser versions and their licenses in `dist/vendor/THIRD-PARTY-NOTICES.txt`.
Review that file alongside the audit of a clean installation, which only checks separately installed packages.
