# Duplicate review after freeze

The ten draft conclusions, severities and wording were frozen at **2026-10-27T10:35:16.470Z**, before the first GitHub issue lookup. `FREEZE.json` hashes all drafts, the harness and final evidence receipts. All 50 hashes were verified again after external review. No frozen draft was rewritten to match an existing report.

Repository reviewed: `parsimap/api-doc-validator`. Search: `repo:parsimap/api-doc-validator is:issue`, 100-result bound; returned 15 issues, below the bound. An explicit closed-state search returned zero. Read issue bodies for duplicate roots; fetched #19/#23 and their comments to confirm the two matches. Did not inspect PRs, their discussions, historical diffs, or files under `e2e/`.

| Frozen draft | Duplicate decision | Proposed action |
| --- | --- | --- |
| IA-D001 | No matching encoded-secret redaction root found | New issue |
| IA-D002 | Same container/root projection root as [#23](https://github.com/parsimap/api-doc-validator/issues/23) | Independent-evidence comment |
| IA-D003 | No matching adapter-conformance crash root found | New issue |
| IA-D004 | No matching nested code-selector loss root found | New issue |
| IA-D005 | No matching short-secret metadata corruption root found | New issue |
| IA-D006 | No matching response-as-unparsed-request diagnostic root found | New issue |
| IA-D007 | No matching stale current architecture limitations report found | New documentation issue |
| IA-D008 | Same sample-first comparison root as [#19](https://github.com/parsimap/api-doc-validator/issues/19) | Independent-evidence comment |
| IA-D009 | No matching mutation-gate failure root found | New verification issue |
| IA-D010 | No matching short static credential collection root found | New issue |

For #23, the frozen independent evidence adds a minimal flat JSON reproduction and the single-variable explicit-root control that reaches `candidate-ready`. It does not adopt the existing issue's universal reachability wording or its question classification. Its S1 classification remains the independent classification. The prior comment's nested-array example is external context only and was not used to author the tests.

For #19, the frozen evidence reproduces the shared comparison defect through a manual contract and isolates the readiness effect with an explicitly declared root. The frozen S1 classification is retained even though the existing issue uses a different severity label. Neither existing report will be edited or argued with.

No partial-root overlap requires a separate linked issue. Two distinct redaction roots (encoded replacement versus short static secret collection) remain separate new issues; short-secret metadata corruption is a third distinct redaction/integrity behavior.

Publication has not occurred. See `PUBLICATION_PLAN.md` and exact payloads under `publication/` for requester review. Recheck duplicates immediately before eventual publication if repository state changes.
