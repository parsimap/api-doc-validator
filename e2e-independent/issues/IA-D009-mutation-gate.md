# [S2 medium] Documented mutation pilot fails its 85% gate at 67.08% on the tested commit

Status: frozen independent draft; not published. Class: verification defect. Severity: S2. Gate: `npm run test:mutation`.

## Summary

The documented mutation pilot exits 1 because its score is 67.08%, below its configured/documented 85% breaking threshold. The 159 survivors include substantive changes to response-size enforcement, request materialization and short-credential collection, so they cannot all be dismissed as the equivalent/defensive categories described in the pilot document. This does not mean there are 159 bugs in the unmutated product; it means the published pilot does not establish its stated regression strength.

## Scenario

A maintainer runs the documented scheduled verification before relying on redaction, redirect and HTTP safety regression coverage. Ordinary tests and coverage pass, but the mutation release gate fails reproducibly on the same product state.

## Environment

Commit `49d1cb8ed3e21662d16453fc473cdf525b99e41c`; Node `v24.19.0`; npm `11.17.0`; Windows `10.0.26200.7840`, x64. The initial mutation command test run succeeds. Independent run log: `.runs/mutation-pilot.log`; full Stryker report: `reports/mutation/mutation.json`. Authored files were verified restored afterward.

## Steps to reproduce

1. Install the locked dependencies and start from the tested commit with a clean authored source tree.
2. Run `npm run test:mutation`.
3. Read the final score table and process exit status. Inspect the surviving mutants in `reports/mutation/mutation.json`.

No independent acceptance harness, API service or third-party endpoint is needed for this reproduction. The command itself builds the current product and runs the configured four-file mutation command suite.

## Expected behaviour

`docs/mutation-pilot.md` says: “The 85% gate applies to that complete scope.” It also requires all survivors to be reviewed and any survivor weakening security-boundary behavior to get a focused regression test before the scheduled gate is considered healthy. `stryker.config.mjs` sets `thresholds.break` to 85.

The scheduled pilot should satisfy that gate or clearly document an accepted failing baseline with actionable gaps; meaningful safety mutants must not be treated as equivalent without proof.

## Actual behaviour

The command finishes in approximately 9 minutes 15 seconds and exits 1:

| Scope | Score | Killed | Timeout | Survived |
| --- | ---: | ---: | ---: | ---: |
| Complete pilot | 67.08% | 319 | 5 | 159 |
| HTTP | 60.14% | 173 | 5 | 118 |
| Redaction | 78.07% | 146 | 0 | 41 |

There are 525 instrumented mutants, including 42 ignored mutants; the score uses the remaining 483.

Examples of survivors in this report:

- HTTP mutant 156 removes the slice that caps a received chunk to the remaining response-byte budget.
- HTTP mutant 279 replaces the entire request-materialization function body with an empty block.
- Redaction mutant 438 turns off the short-credential inclusion flag for configured plugin/runtime secrets.

Other survivors are plausibly equivalent or low-impact, such as an explicit undefined dispatcher property or redundant guards under a known JSON-object prefix. These were classified separately during the independent review rather than counted as separate product defects.

## Impact

The documented scheduled gate is red. Its selected command suite leaves substantial parts of the full mutated modules unverified even though overall unit/coverage checks pass. The independent unmutated acceptance suite directly tests several of those boundaries, but that does not make the existing scheduled gate healthy.

## Open questions

- Should the pilot's command suite include the existing resource-boundary/materialization/credential tests needed by its full-module scope?
- Which survivors are demonstrably equivalent, and which need new focused guards?
- Should the documented baseline and CI policy explicitly acknowledge this failure while coverage gaps are addressed?
