# Agent instructions

These rules apply to every AI agent (Claude Code, Codex, and others) that opens a pull request or an issue, or comments on one, in `parsimap/api-doc-validator`. Follow them without being asked.

## Authorship

Everything an agent writes on GitHub is posted from the maintainer's account, so it must say that an agent wrote it.

- Add the label `ai: written by <agent>`, such as `ai: written by claude` or `ai: written by codex`. Create the label (color `D4C5F9`) if it does not exist yet.
- Issues and issue comments start with this banner, with `<Agent>` replaced by your name:

  ```markdown
  > [!IMPORTANT]
  > **Written by <Agent> (an AI agent), not by a person.** No human reviewed this issue before it was filed. The assignee is the person triaging it, not its author. Any fix should get independent human review rather than being handed back to <Agent> to judge on its own.
  ```

  If the user reviewed the content and authorized posting it, add "The requester authorized publication after reviewing it." after the second sentence.

## Pull requests

- **Title:** a Conventional Commit header, as in `fix(identity): canonicalize Date and undefined values`. Commit messages follow the same rules (`commitlint.config.cjs`).
- **Body:** follow [`.github/pull_request_template.md`](.github/pull_request_template.md):
  - `## Summary`: bullets saying what changed and why. When the PR closes several issues, one bullet per issue, ending with `(#N)`.
  - `## Commits` (optional): for a multi-commit PR, a numbered list of short SHAs, each with what it does. List review follow-ups after the original commits.
  - `## Verification`: the commands you ran and their results, such as `` `npm test`: 562 passed `` or `` `npm run lint`: 197 warnings (baseline 197) ``. List only what you ran. A check you skipped is not listed, or is listed as skipped.
  - One `Closes #N` line per issue the PR resolves.
  - Your agent's attribution footer, if it has one, such as `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
- **Base:** `master`, unless the user names another branch.
- Apply the authorship label.

## Issues

- **Template:** a defect uses [`.github/ISSUE_TEMPLATE/bug.md`](.github/ISSUE_TEMPLATE/bug.md) (Summary, Minimal reproduction, Impact, Expected behaviour, Environment). A feature, missing safeguard, or maintenance task uses [`.github/ISSUE_TEMPLATE/enhancement.md`](.github/ISSUE_TEMPLATE/enhancement.md) (Suggested priority, Problem, Proposal, Context). Put the authorship banner above the first heading.
- **Title:** a plain sentence describing the behaviour, not a Conventional Commit header, as in "`canonicalJson` and `stableId` are not canonical for `Date` or `undefined` values".
- **Assignee:** `alivarastepour`.
- **Issue type:** `Bug`, `Feature`, or `Task`. `gh issue create` cannot set it; set it afterwards with `gh api -X PATCH repos/parsimap/api-doc-validator/issues/<N> -f type=Bug`.
- **Labels:**
  - one category: `bug`, `enhancement`, `documentation`, or `question`;
  - for a bug, one severity: `severity: critical`, `severity: high` (safety, secret leak, cross-origin request, or wrong pass/fail result), `severity: medium` (incorrect artifact or contract), or `severity: low` (usability or wording);
  - one or more `area: …` labels (`gh label list` shows them), created if none fits;
  - `e2e` when the end-to-end acceptance suite found it;
  - the authorship label.
- **Environment:** give the commit (`git rev-parse --short HEAD`), tool version (`package.json`), Node version, and OS, and say how the problem was found.
- Before filing, reproduce the problem with a minimal case and search open and closed issues for duplicates. Do not file limitations already documented in `docs/phase-*-migration.md`.

## Writing style

- Name files, functions, config keys, and diagnostic codes in backticks.
- Be specific: give observed output, counts, and paths rather than adjectives.
- State what was not checked or not observed instead of implying it.
