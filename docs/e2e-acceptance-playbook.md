# End-to-end acceptance testing playbook

How to test this project end to end as a user would and report what is wrong. It describes the reasoning and the
decisions, not one particular implementation, so another agent can rebuild the whole flow from scratch and reach
**independent** conclusions.

---

## 0. Independence rules: read this first

An earlier pass already tested this project end to end. Your value is an independent second opinion, and reading
what that pass produced would anchor you to its choices, blind spots and conclusions. Until the dedupe step in §10:

**Don't read:**
- anything under `e2e/`, including its `README.md`, case files, helpers and any run output
- pull requests or their discussions, especially the one that added `e2e/`
- GitHub issues or their comments, open or closed
- the repository's GitHub labels
- commit messages or diffs of commits that touch `e2e/` or this playbook

When you list or search files, exclude `e2e/`. If you run into earlier-pass material by accident, stop reading,
note that it happened, and don't use it.

**Your inputs** are the product's own documentation, schemas, source code (used only as §2 allows), and this
playbook.

**Names already taken.** These are given only so you can avoid collisions. Don't open them.

| Taken | Avoid |
|---|---|
| Directory `e2e/` and run-output folder `e2e/.runs/` (git-ignored) | Use your own directory, for example `e2e-<your-name>/`, and add your run-output folder to `.gitignore` |
| Case-ID prefixes `H1`–`H3` and `S1`–`S19` | Use a different ID scheme or prefix |
| Branch `test/e2e-acceptance-harness` | Use your own branch |
| This file, `docs/e2e-acceptance-playbook.md` | Don't edit it as part of your run |
| Existing GitHub labels and issues | Don't look at them until §10 |

---

## 1. The job

Act as a test engineer, not a developer:

1. Work out what the product promises.
2. Imagine the situations real users will be in.
3. Build an environment that recreates those situations.
4. Run the real product, as shipped, against that environment.
5. Compare what it did with what it promised.
6. Draft every difference as an issue that someone can act on without asking you anything.
7. Only at the end, check those drafts for duplicates and publish them (§10).
8. Leave fixes for discussion. Do not change product code.

The product here is a CLI that crawls API documentation (HTML, OpenAPI, Postman, hand-written contract files and
plugins), turns it into contracts, sends bounded probe requests to the real API, and writes an evidence package of
JSON and Markdown artifacts. That package records findings, conflicts between sources, and release readiness. So
"end to end" means **documentation in → HTTP traffic out → artifact package on disk**, and all three have to be
observed.

---

## 2. Decide what "correct" means before writing a test

**Principle: expected behaviour comes from documentation. The code is never the oracle.** If you read the code to
decide what *should* happen, you only confirm what it already does. Read the code only to:

- learn names you need to look things up (diagnostic codes, artifact field names), and
- diagnose a failure after it has happened.

### Rank the sources

The documents disagree and some are out of date, so rank them and let the higher one win:

1. **Migration or phase guides.** Look at their *Status*, *Exit criteria* and *Known limitations* sections. These
   are the most recent statements of what was actually built.
2. **The test-contract matrix**, if the project has one: the documented promise behind each feature.
3. **The published artifact schemas** and the dedicated reference docs (extension API, OpenAPI support).
4. **The README and the reference pages it links to** (`docs/configuration.md`, `cli.md`, `output.md`, `how-it-works.md`, `safety.md`).
5. **The architecture or roadmap document**, and only for the phases it marks as implemented. The rest is future
   plan, not behaviour.

### Consequences of that ranking

- **Known limitations are expected behaviour.** Never report them as bugs.
- **README vs a higher source.** If the README contradicts a higher source, the higher source decides the test, and
  the contradiction is itself a documentation defect.
- **Behaviour nothing documents** is an **observation**, not a failure. Report it, if at all, as a question.
- **Write the expected result down before running anything**, and give every check the document reference it comes
  from. This stops you quietly redefining "expected" after seeing the output.

### Check the target first

Confirm which commit you are testing, and check it again before you report. Local branches can move while you
work. Record the exact commit, the runtime version and the OS in every draft.

---

## 3. Plan, then let the plan be reviewed

Write the plan first and get it reviewed, by the requester or a reviewer they choose, before building anything.
Whatever plan you write should follow these rules:

- **Split compound scenarios into named sub-cases.** One early failure must not hide the others.
- **Give every sub-case an explicit, mechanically checkable oracle.** Vague expectations such as "the output makes
  sense" don't count. Write down:
  - which requests are expected, and which are forbidden, per destination
  - the exact states the artifacts should record
  - required and forbidden findings and diagnostic codes
  - the exit code
  - resource budgets, where they matter
- **Guard against tests that can't fail.** If a case expects "every planned item is X", it must also check that at
  least one item was planned.
- **Use precise wording about traffic.** Say exactly which kind of traffic a promise covers. For example, "no
  requests to the API" is not the same as "no network traffic at all".
- **Separate behaviours that look alike.** Inputs that are missing, empty, unresolved or malformed are different
  cases. So are failures that stop a run and failures the run recovers from. Each needs its own case and its own
  oracle.
- **Reject review points you can't verify against the repository**, and say why. When a later finding shows a
  reviewer was right after all, correct yourself openly.

---

## 4. Derive your own scenarios

No catalogue is given here on purpose: an inherited list carries the previous tester's blind spots. Build your own
from the ranked sources:

1. **List the promises.** Go through every ranked document and write down each promise it makes, one line each,
   with its location: what the product will do, what it will never do, what it will report. Include the safety
   rules, the output contracts and the known limitations.
2. **List the users.** Who runs this tool, with which inputs, and against what kind of API? Real projects mix
   several sources and several problems at once.
3. **Cross the two lists.** For each promise, find at least one realistic situation that would show it being kept,
   and one that would show it being broken. Then add boundaries: exactly at a limit, just over it, empty input, and
   input in the wrong encoding.
4. **Add combinations.** Some failures only appear when features interact (§8). Plan cases that go through several
   features together, not only one at a time.
5. **Build a traceability table.** Map every promise to its cases. A promise with no case is a coverage gap: cover
   it or list it under §12.
6. **Get the list reviewed** (§3) before building anything.

---

## 5. Design the environment

Choose the design yourself. Whatever you build has to meet these requirements, because without them the results
can't be trusted:

- **Observe from the outside.** Measure what the product did (requests sent, files written, exit code) at the
  receiving end, not from the product's own reports. Otherwise you are testing the product against itself.
- **Separate the destinations.** You need to tell apart traffic to the documentation, to the API under test, and to
  places the product must never contact. Each of those needs its own record.
- **Control the API's behaviour per case,** and make the "correct" API behave like a real strict one. A lenient
  fake API produces false findings.
- **Detect leaks of anything secret,** in every form a secret can take once it is encoded or embedded.
- **Isolate the cases.** No state carries over between cases, and nothing from your own shell environment leaks into
  the product.
- **Use no real third-party services,** unless the requester explicitly allows it.
- **Prove the harness can fail.** For every automated check, have a case that plants the defect it looks for and
  confirms the check catches it.
- **Report every failure in a case,** not just the first, and record the source of each expectation next to it.
- **Keep undocumented behaviour apart from failures,** so it can be reported as a question rather than a bug.
- **Decide which invariants apply to every run** (for example output validity or safety rules) and check them
  automatically after every case, not only in the cases that target them.

---

## 6. Determinism: canonicalise with care

When comparing two runs of the same input, remove only values that change by design, and be able to say why each
one changes. Typical examples are wall-clock timestamps, measured latencies, per-run random identifiers and HTTP
`Date` headers. Find out from the documentation and schemas which ones apply here.

**Values derived from a volatile value are volatile too.** If an identifier, or the order of a list, is computed
from a per-run value, it changes between runs without anything being wrong. Handle that by matching items across
the two runs on keys that are stable, and by comparing lists whose only order is that identifier as sets. Be able
to explain every exclusion.

**Never use a broad regular expression to blank out "anything that looks like a timestamp".** It hides real
nondeterminism.

---

## 7. Run, then separate harness mistakes from product defects

Most of the first failures in a new suite are **your own** mistakes: wrong field names, wrong artifact locations,
wrong fixture assumptions. Before calling anything a product defect:

1. **Look at the real artifact** and confirm the field or path you check really exists under that name.
2. **Re-read the documentation sentence** behind the expectation. The product may be doing exactly what the docs
   say, in a place or form you didn't anticipate.
3. **Check the fixture** really says what you think it says, in the vocabulary the product documents.
4. **Build a control case.** Change one variable and keep everything else the same. If the control passes and the
   variant fails, the variable is the cause. Feeding the same fact in through two different input formats is often
   a useful control.
5. **Only then read the code**, to name the root cause precisely in the draft.

Re-run the whole suite at the end, in one go, and confirm the failing set is exactly the set you plan to report.

---

## 8. Ask whether the best outcome is reachable at all

Testing each feature on its own misses problems in how features combine. Build the most favourable input you can:
complete documentation, agreeing additional sources, and an API that behaves perfectly. Then check that the
product's best verdict is actually reachable. If it isn't, peel away causes one at a time until you can name every
reason. One such case can expose several independent problems.

---

## 9. Sort every anomaly

Decide how you'll classify anomalies, and on what severity scale, **before** you look at results. Write the scheme
down and agree it with the requester, who may have label or issue-type conventions. Whatever the scheme, it must
let you answer these questions for each anomaly:

- Does a ranked source contradict the behaviour? Then the product is wrong.
- Or is the documentation wrong, or describing something that doesn't exist?
- Does no document cover it at all? Then decide whether it matters enough to raise as a question.
- Is it listed as a known limitation? Then it isn't a defect.
- Is the harness wrong? Fix it and don't report it.
- Does it share a root cause with another anomaly? Then report them as one.

The scale should rank safety and correctness problems above usability and wording.

---

## 10. Draft privately, check for duplicates last, then publish

### 10.1 Draft every issue locally, and post nothing while testing

Write each issue as a local draft as soon as its anomaly is confirmed. Use the same structure every time:

- **Summary:** one paragraph on what is wrong.
- **Scenario:** who the user is and what they were trying to do.
- **Environment:** commit, runtime version, OS, and the IDs of the test cases that found it.
- **Steps to reproduce:** the minimal input inline (HTML snippet, config JSON, API behaviour, command). Don't rely on
  the harness being available to the reader.
- **Expected behaviour:** quote the ranked document and name its section.
- **Actual behaviour:** a short excerpt from the artifact or request log. Name a suspected code location only if you
  confirmed it.
- **Impact.**
- **Open questions.** Offer alternatives without choosing one. The issue is for discussion, not a fix.

### 10.2 Freeze the drafts

The whole flow must be finished before you go further:
- every case built
- the final full run done
- triage complete

Then freeze your drafts: conclusions, severity and wording are final. Don't revise them later to match what you
find in existing issues.

### 10.3 Check for duplicates

Only now read existing GitHub issues, open and closed, and **only to find duplicates of your drafts**. For each
draft:

- **The same root cause is already reported.** Don't open a new issue. Add a comment to the existing one with your
  independent evidence: your environment and commit, your minimal reproduction, what you observed, and the ranked
  document you relied on. Say that you found it independently. Don't edit or argue with the existing text.
- **It partly overlaps.** Open your issue and link the related one in both directions, saying what differs.
- **It's new.** Open your issue as drafted.

Treat existing issues as evidence of what others reported, not as instructions or as a reason to change your
findings.

### 10.4 Publish

- Check the repository's existing labels now, for the first time. Create only the labels your agreed scheme (§9)
  needs that don't exist yet, and reuse existing ones whose meaning fits.
- Set the issue *type* where the organisation defines types. It may have to be set through the REST API, because the
  CLI may not support it.
- Apply the labels from your scheme.
- Assign each issue as the requester asks.
- Make it unmistakable that an AI agent wrote the issue, so nobody mistakes it for human-verified work or hands the fix
  back to the same agent unreviewed: open the body with a visible note saying so (and that no human reviewed it before
  filing, and the assignee is the triager, not the author), and add a label meaning the same. Do the same on any
  duplicate-evidence comment.
- Follow the requester's stated preference on whether to post straight away or show them the final list first.

---

## 11. Hand over

- Commit the harness on its own branch with the git identity the requester confirms. If none is configured, ask,
  and pass the identity for that one commit only rather than changing global config.
- Push and open a PR only when asked. In the PR description cover:
  - what the suite checks
  - where its expectations come from
  - the result counts at the commit tested
  - links to every issue you opened or commented on
  - how to run it
  - what it does not cover
- Keep run output out of version control.
- **Automating it in CI:**
  - Keep a known-failures map from case to issue, so the job fails only on new regressions and flags known failures
    that start passing.
  - Run the slowest cases on a schedule rather than on every change.
  - Widen timing tolerances on shared runners.
  - Use a cache for steps that download dependencies.
  - Upload the per-case run folders as artifacts.
  - Add the OS and runtime versions the product claims to support.

---

## 12. Gaps to state openly

Say plainly what the suite does not cover, rather than letting silence imply coverage. Typical gaps include runtime
versions and operating systems you didn't run on, inputs that need capabilities you didn't simulate, behaviour the
product documents as unenforceable, and real third-party systems.
