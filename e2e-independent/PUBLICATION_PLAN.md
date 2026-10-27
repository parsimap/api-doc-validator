# Publication list for approval

**Pending requester approval: eight new issues and two independent-evidence comments. Nothing has been posted.** This review step follows the approved plan's Review decisions and the uploaded guide §10.4. Frozen drafts remain unchanged.

All eight new issues will use organization issue type **Bug** (ID `17519802`), including the documentation and verification defects, with labels distinguishing their class. No assignee was requested, so new issues will be unassigned. No push or PR is proposed.

| Action | Frozen finding | Severity | Labels |
| --- | --- | --- | --- |
| New issue | IA-D001: encoded credentials survive redaction | S0 critical | bug, e2e, severity: critical, area: redaction, area: auth, area: safety |
| Comment on [#23](https://github.com/parsimap/api-doc-validator/issues/23) | IA-D002: observed JSON root blocks readiness | S1 high | Leave existing metadata unchanged |
| New issue | IA-D003: adapter conformance helper crashes | S2 medium | bug, e2e, severity: medium |
| New issue | IA-D004: nested request-code selector loses example | S2 medium | bug, e2e, severity: medium, area: extraction |
| New issue | IA-D005: short credential redaction corrupts timestamps | S1 high | bug, e2e, severity: high, area: redaction, area: output |
| New issue | IA-D006: response example gets request parsing warning | S2 medium | bug, e2e, severity: medium, area: extraction |
| New issue | IA-D007: stale current architecture limitations | S3 low | documentation, e2e, severity: low |
| Comment on [#19](https://github.com/parsimap/api-doc-validator/issues/19) | IA-D008: response examples demote complete schemas | S1 high | Leave existing metadata unchanged |
| New issue | IA-D009: mutation pilot fails documented gate | S2 medium | bug, e2e, severity: medium |
| New issue | IA-D010: short static custom-named credentials leak | S0 critical | bug, e2e, severity: critical, area: redaction, area: auth, area: safety |

Existing labels were inspected only after freeze. Reuse the existing bug/documentation/e2e, area, high/medium/low labels. The only proposed new label is **`severity: critical`**, description: “S0: credential exposure or forbidden unsafe destination/write”, color `b60205`. This preserves the approved four-level scale; the S0–S3 meanings remain explicit in the frozen bodies. Do not alter the labels or classification of existing issues when adding evidence comments.

Each `publication/new-IA-D*.md` is an exact copy of its frozen draft. Comment payloads contain an independence statement and the complete frozen reproduction, environment, actual evidence and ranked expectation, so they are reviewable without the harness. The title and metadata manifest is `publication/manifest.json`; it includes payload hashes. These are prepared payloads, not a request to execute repository mutation automatically.

IA-Q001 remains a local documentation question and is not included in the ten confirmed defect actions. Cross-platform/runtime testing, production TLS and fresh dependency installation remain explicit coverage gaps in `COVERAGE.md`.
