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

Some checks take longer and are useful for particular changes:

| Command | What it does |
|---|---|
| `npm run test:serial` | Runs the tests one at a time |
| `npm run test:coverage` | Applies the coverage limits |
| `npm run test:package` | Installs the packed package into an empty project and checks its CLI, exports, types, and plugin example |
| `npm run test:leaks` | Repeats the network cleanup test 20 times and looks for sockets, servers, or timers left open |
| `npm run test:mutation` | Runs the slower redaction and redirect mutation tests |

To check one file for flaky tests, build once and run
`node scripts/repeat-tests.mjs --file test/example.test.ts --count 20`. Add `--test-name-pattern="pattern"` to select one
test.

## Documentation

The README introduces the project to someone who has never seen it. Keep it short, and put reference material in the
matching page under `docs/`. A page that users need must also be listed under `files` in `package.json`.

## Versions

Starting with 1.0.0, releases follow [Semantic Versioning](https://semver.org/). Breaking changes to the public CLI,
its exit statuses, or the configuration require a major release. Minor releases add backward-compatible features, and
patch releases fix bugs. Document breaking changes and migration steps in [the changelog](CHANGELOG.md). The extension
API has its own [versioning policy](docs/extension-api.md#stability-and-versioning).

Output files are versioned separately. JSON artifacts with a `schemaVersion` change it when their format changes, and a
breaking change raises the major number. It can arrive in a minor release, and the changelog names it. Check
`schemaVersion` before reading an artifact from a script. Markdown reports are for people and can change in any release.

## Releasing

Maintainers with publishing rights to the `@parsi_map` npm scope release from a clean checkout of the tagged commit:

```bash
npm ci
npm test
npm run test:package
npm run quality:audit
npm pack
npm publish ./parsi_map-api-doc-validator-<version>.tgz --dry-run
```

Before publishing, install that tarball in an empty project and check `npm audit --omit=dev` and
`npm exec --no -- api-doc-validator --version`. Then publish the same file without `--dry-run`. A published version
cannot be replaced, so a mistake needs a new version.

## License

Contributions are accepted under the [Apache License 2.0](LICENSE).
