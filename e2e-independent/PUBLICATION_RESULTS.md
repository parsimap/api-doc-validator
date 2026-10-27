# Publication completed

The requester explicitly approved publication of the eight new issues and two independent-evidence comments on 2026-10-27. All ten actions were completed and read back from GitHub for exact verification. The prepared plan and payload manifest remain historical review snapshots; their earlier pending-publication wording is superseded by this receipt.

| Finding | Published result |
| --- | --- |
| IA-D001, S0: encoded credentials | [New issue #33](https://github.com/parsimap/api-doc-validator/issues/33) |
| IA-D002, S1: JSON root readiness | [Evidence comment on #23](https://github.com/parsimap/api-doc-validator/issues/23#issuecomment-6439887716) |
| IA-D003, S2: conformance helper crash | [New issue #34](https://github.com/parsimap/api-doc-validator/issues/34) |
| IA-D004, S2: nested code selector | [New issue #35](https://github.com/parsimap/api-doc-validator/issues/35) |
| IA-D005, S1: redaction corrupts timestamps | [New issue #36](https://github.com/parsimap/api-doc-validator/issues/36) |
| IA-D006, S2: false request parsing warning | [New issue #37](https://github.com/parsimap/api-doc-validator/issues/37) |
| IA-D007, S3: stale current architecture limitations | [New issue #38](https://github.com/parsimap/api-doc-validator/issues/38) |
| IA-D008, S1: response examples demote complete schemas | [Evidence comment on #19](https://github.com/parsimap/api-doc-validator/issues/19#issuecomment-6439889038) |
| IA-D009, S2: mutation gate failure | [New issue #39](https://github.com/parsimap/api-doc-validator/issues/39) |
| IA-D010, S0: short static credentials | [New issue #40](https://github.com/parsimap/api-doc-validator/issues/40) |

Verification compared each remote issue body and title with its approved payload, exact label sets, Bug issue type, open state and empty assignee list. Both remote comments match their approved bodies exactly and point to the correct existing issue. Existing issue text, type and labels were not changed. The only new label is the approved `severity: critical` with its agreed description/color. Command-line connection timeouts during label preparation were resolved by checking remote state before retrying; no duplicate posts were made.

Machine-readable verified receipts and payload hashes are in `publication/receipts.json`. `known-findings.published.json` maps every known CLI/library/gate failure and documentation finding to its actual issue or comment. It is an overlay; the original frozen known-findings map and all ten frozen drafts remain unchanged. The published bodies deliberately retain the frozen snapshot's local-draft status wording, as required by the guide's no-rewriting rule; these receipts establish their publication status.

## Completion audit

- Scope and severity were approved before construction. The independent suite observes documentation input, actual receiving-end HTTP traffic, persisted artifacts and exit behavior with fresh isolated fixtures.
- Final single invocation `final-acceptance-03`: all 412 CLI cases executed, 401 pass and 11 confirmed failures, no harness errors/unavailable cases, all 82 planned groups represented. Final triage audit has no unexplained failures, missing cases or unexpectedly passing known defects.
- Fourteen public API/schema/conformance tests: 13 pass, one confirmed failure. Twenty-eight harness defect-detection controls and all three packed-consumer checks pass. Existing parallel/serial 418-test runs and build/type/coverage/package/leak checks pass. Mutation pilot fails at 67.08% against 85%; 159 survivors reviewed and the gate failure published as #39. Acceptance does not claim the product is defect-free.
- Expectations, controls, diagnosis, methodological deviations and known limitations are retained in PLAN, WORKLOG, COVERAGE, REPORT and MUTATION_REVIEW. Platform/runtime, production infrastructure and fresh dependency-installation limits remain explicit.
- Ten independent drafts and final receipts were frozen before external duplicate review. Two duplicate roots receive evidence comments rather than new issues. All 50 frozen hashes still verify after publication.
- The harness was committed on `codex/independent-acceptance` using the requester-confirmed identity. Authored product files remain unchanged. Raw outputs remain ignored and outside version control. No push or PR was requested or performed.
- All required publication actions are verified. Product fixes remain outside the acceptance-testing request; no further required work remains.
