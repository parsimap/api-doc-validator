# Independent acceptance results
Product commit: 49d1cb8ed3e21662d16453fc473cdf525b99e41c.
v24.19.0; Microsoft Windows [Version 10.0.26200.7840]; x64.
Final full invocation: ./e2e-independent/run-all.ps1 -Label final-acceptance-03.

Independent CLI suite: **412 cases: 401 pass, 11 fail, 0 harness errors**.
All 82 planned groups have CLI cases or separate packed-consumer/public-conformance evidence.

## Other verification

Public API/schema/conformance checks: 14 tests, 1 confirmed failure (IA-077-adapter returns a failing report for planted invalid output).
Harness controls: 28 passed. Packed consumer: three checks passed using installed dependencies.
Supplemental existing tests: 418 passed in both parallel and serial runs; coverage passed at 97.05% lines/statements, 82.8% branches and 97.37% functions. Build/type, package and 20 leak checks passed.
Mutation pilot: failed its 85% gate at 67.08%, with 159 survivors reviewed; no score exclusions or product fixes. See MUTATION_REVIEW.md.

The two S0 findings expose configured credentials in saved artifacts. Passing ordinary tests and coverage therefore do not establish acceptance.

## Confirmed local findings

These drafts were formed independently. They are not published. External duplicate checking happens only after results and wording are frozen.

| Draft | Severity | Summary |
| --- | --- | --- |
| IA-D001 | S0 critical | URL-encoded configured credentials survive redaction |
| IA-D002 | S1 high | Runtime JSON root creates an artificial unresolved readiness claim |
| IA-D003 | S2 medium | Adapter conformance helper crashes on malformed output |
| IA-D004 | S2 medium | Nested code selector loses the executable request example |
| IA-D005 | S1 high | Short credential redaction corrupts required timestamp formats |
| IA-D006 | S2 medium | Selected response example gets an unparsed-request warning |
| IA-D007 | S3 low | Architecture current-limitations section is stale |
| IA-D008 | S1 high | Response examples demote complete schemas and suppress findings |
| IA-D009 | S2 medium | Documented mutation gate fails at 67.08% against 85% |
| IA-D010 | S0 critical | Short static credentials leak under custom key names |

## Independent failing cases

- IA-051-static-query: IA-D001
- IA-051-basic: IA-D001
- IA-051-static-short-query: IA-D010
- IA-051-static-short-header: IA-D010
- IA-008-request-selector-code: IA-D004
- IA-008-separated-response-present: IA-D006
- IA-063-manual-collection: IA-D002
- IA-063-all-sources: IA-D002, IA-D008
- IA-075-short-1: IA-D005
- IA-063-sample-present: IA-D008
- IA-047-example-present: IA-D008

## Audit status

Unknown failing cases: 0.
Known-failure cases unexpectedly passing: 0.
Planned groups lacking any evidence: 0.

A nonzero acceptance-suite exit is expected while confirmed defects remain; no product fixes were made. Failed checks are retained rather than hidden. See COVERAGE.md for explicit limitations, WORKLOG.md for methodological corrections, and the ignored per-case folders for raw evidence.
