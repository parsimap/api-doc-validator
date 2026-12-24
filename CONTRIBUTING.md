# Contributing

## Before you start

Open an issue before a large change, so that its scope can be agreed first. Report security problems privately, as
described in [SECURITY.md](SECURITY.md). AI agents also follow [AGENTS.md](AGENTS.md).

## Set up

Use Node.js 22.19.0 or later on the 22.x line, or Node.js 24.11.0 or newer. CI tests Node.js 22, 24, and 26.

```bash
npm ci
npm test
```

## Make a change

- Add a test that fails without the change.
- Add an entry to `CHANGELOG.md` under `Unreleased` when users can notice the change.
- Write commit messages and pull request titles as [Conventional Commits](https://www.conventionalcommits.org/), such as
  `fix(probes): keep documented bounds`.
- Do not include real credentials, private API responses, or private documentation in tests, fixtures, or issues.

Run these before opening a pull request:

```bash
npm test
npm run format:check
npm run quality:lint
npm run quality:strict
npm run quality:folders
```

The `quality:*` checks compare against a recorded baseline, which may only improve.
[The acceptance playbook](docs/e2e-acceptance-playbook.md) describes the longer end-to-end suite.

## Versions

Starting with 1.0.0, releases follow [Semantic Versioning](https://semver.org/). Breaking changes to the public CLI or
configuration require a major release. Minor releases add backward-compatible features, and patch releases fix bugs.
Document breaking changes and migration steps in [the changelog](CHANGELOG.md). The extension API has its own
[versioning policy](docs/extension-api.md#stability-and-versioning).

## License

Contributions are accepted under the [Apache License 2.0](LICENSE).
