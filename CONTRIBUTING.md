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

Releases go to npm as `@parsi_map/api-doc-validator` through [`publish.yml`](.github/workflows/publish.yml). A
maintainer approves each one, because a published version cannot be replaced.

1. In a pull request, set the version in `package.json` and `package-lock.json`, and move the `Unreleased` changelog
   entries under it.
2. After merging, run the **End-to-end acceptance** workflow on `master` by hand and wait for it to pass.
3. Publish a GitHub release from `master` with the tag `v<version>`. For a version such as `1.1.0-beta.1`, mark it as a
   pre-release; npm then tags it `next` instead of `latest`.
4. The workflow checks the tag, runs the tests, and stages the package on npm. If it fails, nothing is public on npm.
5. On npmjs.com, open **Staged Packages**, check the version and contents, and approve it with two-factor
   authentication.

### Connect npm to GitHub

This is needed once. Do it just before a release: npm drops a new connection that has not published anything within two
days. In the package settings on npmjs.com, add a **Trusted Publisher** for GitHub Actions:

| Field | Value |
|---|---|
| Organization or user | `parsimap` |
| Repository | `api-doc-validator` |
| Workflow filename | `publish.yml` |
| Environment name | Leave empty |
| Allowed actions | Only `npm stage publish` |

### Publish by hand

If the workflow cannot be used, build from a clean checkout of the tag with npm 11.15.0 or later:

```bash
npm ci
npm test
npm run test:package
npm run quality:audit
npm pack
npm stage publish ./parsi_map-api-doc-validator-<version>.tgz --access public
```

## License

Contributions are accepted under the [Apache License 2.0](LICENSE).
