# Independent acceptance coverage
Target: 49d1cb8ed3e21662d16453fc473cdf525b99e41c; v24.19.0; Microsoft Windows [Version 10.0.26200.7840].
Run: final-acceptance-03.
CLI sub-cases: 412; pass 401; fail 11; harness errors 0.

This is observed coverage, not a claim that one sample exhausts every input combination. The approved plan defines scope; runtime/OS and operational limits are listed below.

| Group | Promise | CLI cases | Passed | Failed | Other evidence |
| --- | --- | ---: | ---: | ---: | --- |
| IA-001 | Validation precedes acquisition (P2-01; R Configuration validation) | 4 | 4 | 0 |  |
| IA-002 | Source configuration validity (P2-01/03; R Configuration validation) | 9 | 9 | 0 |  |
| IA-003 | Legacy compatibility/migration (P2-01/02; R Configured sources) | 5 | 5 | 0 |  |
| IA-004 | Selection and lineage (P2-03; R Configured sources) | 3 | 3 | 0 |  |
| IA-005 | Layered configuration (P2-02/04; R Site profiles) | 5 | 5 | 0 |  |
| IA-006 | Profile validity/inertness (P2-04; M2 limitations) | 4 | 4 | 0 |  |
| IA-007 | Built-in profiles (P2-04; R Site profiles) | 4 | 4 | 0 |  |
| IA-008 | HTML selectors/aliases (P2-05; R Site profiles) | 12 | 10 | 2 |  |
| IA-009 | Explicit identity/multiple operations (P1-04/08; R Conservative hierarchy) | 2 | 2 | 0 |  |
| IA-010 | Conservative response hierarchy (P1-08; R Canonical response paths) | 3 | 3 | 0 |  |
| IA-011 | Scalar normalization (P1-08/09/16; R architecture) | 12 | 12 | 0 |  |
| IA-012 | Manual contract sources (P2-06; R Explicit contract files) | 6 | 6 | 0 |  |
| IA-013 | Overrides are evidence (P1-09) | 4 | 4 | 0 |  |
| IA-014 | Source identity (P1-01; P2-03) | 1 | 1 | 0 |  |
| IA-015 | Evidence modalities/provenance (P1-02; X Evidence providers) | 1 | 1 | 0 |  |
| IA-016 | Neutral claim grouping (P1-05/06; P3-01) | 3 | 3 | 0 |  |
| IA-017 | Reconciliation policies (P2-11; R Reconciliation) | 5 | 5 | 0 |  |
| IA-018 | Decision precedence/inexpressible facts (P1-06/09; M2 Status follow-up; R Reconciliation) | 2 | 2 | 0 |  |
| IA-019 | Postman identity matching (R Postman matching; P3-10) | 6 | 6 | 0 |  |
| IA-020 | Postman states and conflicts (R Postman matching; P3-10) | 3 | 3 | 0 |  |
| IA-021 | OpenAPI versions/formats (P3-01; O Document versions/Input formats) | 10 | 10 | 0 |  |
| IA-022 | YAML safety (P3-06; O Input formats) | 5 | 5 | 0 |  |
| IA-023 | OpenAPI parameter mapping (P3-02; O Mapped constructs) | 9 | 9 | 0 |  |
| IA-024 | OpenAPI metadata/body/response mapping (P3-02; O) | 8 | 8 | 0 |  |
| IA-025 | OpenAPI servers/security (P3-02; O) | 12 | 12 | 0 |  |
| IA-026 | OpenAPI compositions (P3-03; O Schemas) | 14 | 14 | 0 |  |
| IA-027 | OpenAPI limitations (P3-13; M3; O) | 1 | 1 | 0 |  |
| IA-028 | References/provenance (P3-04; O References) | 5 | 5 | 0 |  |
| IA-029 | External reference containment (P3-04; O References) | 7 | 7 | 0 |  |
| IA-030 | Redirect controls (P3-04/05/09; R OpenAPI specifications) | 5 | 5 | 0 |  |
| IA-031 | Reference resource budgets (P3-04/05; R OpenAPI settings) | 9 | 9 | 0 |  |
| IA-032 | Static Swagger discovery (P3-07/08; O Discovery) | 5 | 5 | 0 |  |
| IA-033 | Static Redoc discovery (P3-07/08; O Discovery) | 5 | 5 | 0 |  |
| IA-034 | Discovery restrictions (P3-05/07/09/13; O Discovery) | 8 | 8 | 0 |  |
| IA-035 | Dry run (P1-14; P2-07; R Dry run) | 3 | 3 | 0 |  |
| IA-036 | Write-method safety (P1-14; M4 safety; R Safety) | 8 | 8 | 0 |  |
| IA-037 | Placeholder handling (P1-14; M2 fixed defects) | 4 | 4 | 0 |  |
| IA-038 | Baseline materialization (M3 blocked-plan decision; R probes) | 1 | 1 | 0 |  |
| IA-039 | Built-in probe families (R Generic probes) | 6 | 6 | 0 |  |
| IA-040 | Probe limits/fairness (P1-14; R Generic probes; X Probe providers) | 4 | 4 | 0 |  |
| IA-041 | Pre-execution plan (P2-07; M2 Status follow-up) | 1 | 1 | 0 |  |
| IA-042 | Runtime outcomes (P1-13; R Overall result) | 1 | 1 | 0 |  |
| IA-043 | Acceptance classifiers (R/X Acceptance classifiers) | 14 | 14 | 0 |  |
| IA-044 | Generic response checks (R Three validation layers) | 6 | 6 | 0 |  |
| IA-045 | Structural observations (R Structural comparison) | 5 | 5 | 0 |  |
| IA-046 | Semantic assertions (R Three validation layers) | 22 | 22 | 0 |  |
| IA-047 | Incomplete docs (P1-04/08; R Conservative completeness) | 5 | 4 | 1 |  |
| IA-048 | Crawl budgets (P1-15) | 3 | 3 | 0 |  |
| IA-049 | Response byte budgets (P1-15) | 3 | 3 | 0 |  |
| IA-050 | Pacing/concurrency/retries (C; H Layer 8; R Safety/Verification) | 7 | 7 | 0 |  |
| IA-051 | Authentication schemes (R/X Authentication) | 13 | 9 | 4 |  |
| IA-052 | Inspect read-only (P2-10; R Inspect) | 1 | 1 | 0 |  |
| IA-053 | Inspect fixture opt-in (P2-10) | 2 | 2 | 0 |  |
| IA-054 | Core package integrity (P1-07/10/11; A) | 3 | 3 | 0 |  |
| IA-055 | Extraction coverage/source maps (P2-08/09; M2 limitations) | 1 | 1 | 0 |  |
| IA-056 | Compact reports/raw archives (P1-12; R Output) | 1 | 1 | 0 |  |
| IA-057 | Response catalogs (P3-12; R Output) | 4 | 4 | 0 |  |
| IA-058 | Candidate OpenAPI (P3-06/11; R Output; O Generated candidate) | 2 | 2 | 0 |  |
| IA-059 | Conservative projection (P3-11/13/14; M3 limitations) | 1 | 1 | 0 |  |
| IA-060 | Candidate round trip (P3-11; O Generated candidate) | 1 | 1 | 0 |  |
| IA-061 | Readiness gates (P2-12; R Readiness) | 2 | 2 | 0 |  |
| IA-062 | Readiness exceptions (P2-12; M2 limitations) | 1 | 1 | 0 |  |
| IA-063 | Best outcome reachable (playbook §8; P2-12) | 9 | 6 | 3 |  |
| IA-064 | Stable determinism (P1-01/06; X helpers) | 1 | 1 | 0 |  |
| IA-065 | Plugin loading locality (M4; X Configuring/Trust) | 4 | 4 | 0 |  |
| IA-066 | Plugin config validation (M4; X Stability/Configuring) | 13 | 13 | 0 |  |
| IA-067 | Plugin adapter/provider success (M4; X contracts) | 4 | 4 | 0 |  |
| IA-068 | Plugin provider boundary refusal (X Evidence providers) | 9 | 9 | 0 |  |
| IA-069 | Plugin builder validation (X Request builders) | 7 | 7 | 0 |  |
| IA-070 | Plugin builder arbitration (M4; X Failure isolation) | 3 | 3 | 0 |  |
| IA-071 | Plugin authentication lifecycle (X Authentication) | 6 | 6 | 0 |  |
| IA-072 | Plugin classifier boundary (X Acceptance classifiers) | 8 | 8 | 0 |  |
| IA-073 | Plugin probes (X Probe providers) | 5 | 5 | 0 |  |
| IA-074 | Recoverable plugin failures (M4; X Failure isolation) | 3 | 3 | 0 |  |
| IA-075 | Plugin package references/redaction (M4; X Plugins in output) | 4 | 3 | 1 |  |
| IA-076 | Public package consumption (M4 Exit criteria; R Verification) | 0 | 0 | 0 | packed-consumer receipt and runtime/type checks |
| IA-077 | Public conformance helpers (M4; X Conformance helpers) | 0 | 0 | 0 | 14 public API/conformance/projection tests |
| IA-078 | Interaction stress (playbook §4/8) | 1 | 1 | 0 |  |
| IA-079 | Support documentation accuracy (P3-15) | 1 | 1 | 0 |  |
| IA-080 | Discovery-to-dry-run package (P3-16) | 1 | 1 | 0 |  |
| IA-081 | Crawl selection/filtering (H Layer 2; R Analyze selected pages/whole site) | 1 | 1 | 0 |  |
| IA-082 | Runtime redirect containment (H mutation-pilot final paragraph; X Trust model) | 10 | 10 | 0 |  |

## Explicit limits

- Executed only Windows and Node 24.19.0. Node 22, Linux and macOS remain untested.
- Real third-party APIs, production TLS/auth infrastructure and browser execution are excluded. All application traffic used loopback fixtures.
- A fresh offline npm installation lacked cached registry metadata. Packed runtime/CLI/type checks reused installed dependencies and do not prove dependency resolution or package-manager lifecycle behavior.
- Remote-to-local refusal is evidenced by diagnostics and absence of imported canary facts; operating-system file-read auditing was not available.
- Host/path matching has cross-origin, parsed-origin and whole-path-segment controls. Arbitrary public-DNS hostname lookalikes were not requested; no host-file/DNS service changes were made.
- Reference-document root counting is observed separately because the reviewed docs do not precisely state whether maxDocuments includes the root. Bounded external acquisition is still asserted.
- Unsupported encodings, single-brace noncredential built-in templates, and incompletely specified exit/retry-status semantics are observations rather than invented failure oracles.
- Determinism comparison covers complete planning and resolved JSON contracts with explicit runtime source/evidence identity mapping. It does not claim byte-identical debug files, Markdown or timestamps.
- In-process plugin sandboxing and Phase 5 browser/stateful/body-serialization strategies remain documented limitations.
- Library conformance helpers are verified at their public boundary; those checks are distinct from the CLI end-to-end runs.
