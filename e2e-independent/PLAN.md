# Independent acceptance plan — approved

Prepared 2026-10-27. The requester explicitly approved the plan and severity scheme on 2026-10-27 and instructed execution. This document defines expectations, not test results.

## Target and independence

- Commit: `49d1cb8ed3e21662d16453fc473cdf525b99e41c`.
- Runtime: Node.js `v24.19.0`, npm `11.17.0`.
- OS: Windows NT `10.0.26200.0`; user timezone Asia/Tehran.
- Initial tracked working tree: clean.
- Do not read `e2e/`, previous run output, PRs, issues, labels, or relevant commit history until the guide's final deduplication stage. No such material has been read during planning.
- Own files: `e2e-independent/`; proposed branch `codex/independent-acceptance`; generated runs `e2e-independent/.runs/` will be ignored before execution.
- No product fixes. Read implementation only for names/schema definitions, or to diagnose an already observed failure.
- Reconfirm HEAD before the final run and handover. If it changes, identify affected results and rerun against the declared target.

## Review decisions

The requester reviewed and approved this plan and classification scheme before harness construction, satisfying playbook §§3–4 and §9. Approval includes the explicit coverage gaps below. Sub-case details may be corrected against documentation before their first execution; new promises or materially changed expectations return for review.

Proposed publication preference: prepare and freeze all local issue drafts, then show the final issue/duplicate list before publishing. No PR or push is proposed. Before the harness commit, confirm the requester's Git identity as required by §11. Issue assignment remains unset unless requested. These handover choices do not prevent approved testing.

## Authority and reference keys

Use migration status, exit criteria, and limitations first, then the contract matrix, then published schemas and dedicated references, then README, then implemented roadmap promises. An older document contradicted by a higher source is a documentation anomaly, not an alternative behavioral oracle.

| Key | Document and sections |
| --- | --- |
| M2 | `docs/phase-2-migration.md`: Design/Status, Exit criteria, Known limitations carried into Phase 3 |
| M3 | `docs/phase-3-migration.md`: Design decisions, Status, Exit criteria, Known limitations carried into Phase 4 |
| M4 | `docs/phase-4-migration.md`: Design decisions, Status, Exit criteria, Known limitations carried into Phase 5 |
| P1, P2, P3 | Individual row IDs in `docs/phase-1-3-test-contract-matrix.md` |
| O | `docs/openapi-support.md`: Document versions, Input formats, Mapped constructs, Schemas and composition, References, Discovery, Generated candidate specification |
| X | `docs/extension-api.md`: named sections and extension contracts |
| R | `README.md`: named section per case below |
| A | Published artifact JSON schemas, identified by emitted schema path and version in each assertion |
| C | `validator.config.example.json` and published `schemas/validator-config.schema.json` (definition in `src/configuration/schema.ts`): request/probe setting names and permitted limits |
| H | `ARCHITECTURE_AND_ROADMAP.md`, Current project architecture, Layers 2 and 8; `docs/mutation-pilot.md`, final paragraph: current crawl/execution behavior and foreign redirect containment |

The matrix's historical test counts and test implementations are not acceptance evidence for this run. Existing tests will be supplemental checks only.

## Users and environment

Users: HTML documentation maintainer; OpenAPI-only team; team reconciling HTML/spec/collection/manual sources; operator diagnosing extraction with inspect; plugin author; release reviewer; operator running with credentials and strict traffic budgets; package consumer.

Run the shipped CLI in a child process with an explicit environment allowlist, unique input/output directory and fresh fixture servers for every sub-case. No real third-party services. Three separately logged loopback destinations represent documentation, runtime API, and forbidden traffic. Add separate token and allowed-reference endpoints when needed. Capture method, destination, path, query, headers, body, arrival/finish times, and connection lifecycle at receivers. Controlled APIs reject invalid enum values and missing required values; they must not accept arbitrary input.

Each case specifies an exact receiver request multiset or ordered sequence where order matters. Fixed ports across repeat comparisons avoid port noise; cases run serially when sharing those ports. Server startup failure is a harness error. Receivers remain alive briefly after child exit to catch late traffic. Each child has a finite deadline; all sockets and servers close in finally paths.

Proposed loopback ports are 43181 (documentation), 43182 (API), 43183 (forbidden), 43184 (tokens) and 43185 (explicitly allowed external references). Bind only to loopback. A port collision aborts the affected case as unavailable, rather than silently moving destinations in a determinism comparison. Host-lookalike fixtures use loopback IP aliases/host spellings without public DNS. Never contact a real similarly named host.

Default fixture budgets: request timeout 2,000 ms, retries 0, concurrency 1, pacing 0, generated-probe cap 0, maxPages 5, response cap 8,192 bytes, per-child deadline 30 seconds and post-exit traffic observation 250 ms. These are harness choices within C, not product defaults. A case overrides only the budget it exercises. Each timeout case uses a 250 ms configured timeout and a 2,000 ms delayed receiver, with a 1,500 ms upper scheduling allowance; report timing measurements and retry attempt history separately. Timeout allowance is a test-environment tolerance, not a claim about promised product precision.

Probe-family cases enable only their intended family; combination cases explicitly list the family union and cap. Resource boundary pairs use 3 vs 4 pages/documents, 128 vs 129 response/reference bytes, and 2 vs 3 discovered specifications, while accounting separately for root/reference counting documented by the artifact schema. If root counting is undocumented, record that portion as an observation and retain the independent no-more-than-allowed-acquisition invariant. No request budget is derived solely from the product's own plan.

## Common mechanical oracles

These apply automatically after every run, including recoverable and empty runs where a package is promised:

1. Record exit code, signal, stdout/stderr, receiver logs, elapsed time, OS/runtime/commit and full sanitized invocation. A successful completed command is provisionally expected to exit 0; fatal input/configuration errors provisionally expect 1. The docs do not define a complete CLI exit policy, so exit-only deviations are observations pending a documented basis, not product defects. Runtime fail/indeterminate must still be represented accurately even if the CLI exits 0.
2. Validate every emitted public artifact against the shipped published schema, using a separate schema validator. Record missing schema coverage explicitly. Schema validity alone is insufficient.
3. Resolve artifact paths, operation/source/evidence/execution/decision/claim IDs, lineage, derivation inputs and source-map JSON pointers. Require references to stay inside the run package. Compare canonical inventory, compatibility index, reports and catalog counts.
4. Compare receiver traffic with the case allowlist and exact expected counts. Forbidden destination must receive 0 requests unless a case explicitly grants that destination. Documentation acquisition is distinct from API execution and token acquisition. No execution may precede its on-disk probe plan; the API receiver reads/checks the plan at first arrival.
5. Compare executed receiver requests with executable planned requests, accounting explicitly for retry attempts; blocked cases send 0 requests. Require at least one planned item whenever testing an all-blocked or all-executable assertion.
6. Scan every output file and stdout/stderr for seeded secrets: literal, URL-encoded and double-encoded, JSON-escaped, Basic/base64, embedded nested URLs and serialized bodies. Scan text and parsed values. Register transformed test canaries deliberately; do not claim arbitrary unknown encryption can be detected. Receiver logs containing intentional test secrets remain private ignored evidence and are never copied into issues without sanitization.
7. Findings, decisions and conflicts must reference the documented/observed evidence actually present. No unexpected pass for unknown acceptance; no runtime-only requirement promotion; no guessed hierarchy; no missing-source authority shortcut.
8. Collect all assertions per case; do not stop on first mismatch. Mark each as pass, fail, unavailable, blocked, harness-error or observation, with its document reference.

For each positive scenario, use a one-variable negative/control variant. Every checker also has a planted bad evidence copy or altered synthetic receiver log that must trigger that checker. This includes missing files, schema violations, dangling IDs/pointers, count mismatches, extra destination traffic, pre-plan traffic, a leaked encoded canary, cap overflow, and state misclassification. Enumerate checker-to-mutation coverage in the harness self-test output; a checker without a detected planted defect cannot substantiate acceptance.

## Case notation

Every named variant below is an independently isolated sub-case (suffix a/b/c, never a single short-circuiting assertion). `D` is the exact set of declared documentation/discovery fetches, `T` the exact allowed token fetches, `F` forbidden destination, and `B` the documented baseline API request. Unless stated otherwise: D is one GET of the selected document (0 for local-file-only cases); T=0; F=0; API is exactly B plus the independently derived finite probe list. Each fixture's expected request manifest is written before execution, including parameter values/omissions and body bytes. Probe-family fixtures use one family at a time before combined fairness tests.

`OK` means completed command, provisional exit 0 and common package invariants. `STOP` means fatal input error, provisional exit 1, D/API/T/F all 0 and actionable diagnostic; never infer a required diagnostic code when none is documented. `DRY` means OK, API/T/F=0, nonempty plan with every request blocked by dry-run, no observed executions, readiness cannot be candidate-ready. `INSPECT` means OK, D only, API/T/F=0, no validation package, optional report only as requested.

## Promise inventory and traceability

Each row is a distinct promise or bounded promise family; listed variants split the family into independently reportable scenarios. Literal state/code names here are asserted where the cited reference defines them. Diagnostic names absent from docs will be recorded as observations rather than invented requirements.

| ID | Promise/source | Independent sub-cases and explicit expected result |
| --- | --- | --- |
| IA-001 | Validation precedes acquisition (P2-01; R Configuration validation) | Unknown key `dryrun`: STOP with path and `dryRun` suggestion; renamed field: STOP with replacement; wrong type: STOP with path; multiple invalid fields: all errors visible. |
| IA-002 | Source configuration validity (P2-01/03; R Configuration validation) | Separate STOP cases for duplicate ID, unknown kind, unknown provider, dangling lineage, wrong-kind setting, missing file, invalid contract. |
| IA-003 | Legacy compatibility/migration (P2-01/02; R Configured sources) | Legacy docs+collection produces `documentation`/`postman-collection`; modern sources equivalent facts; each legacy-field/modern-sources conflict and CLI `--docs`/`--postman` conflict: STOP with migration guidance. |
| IA-004 | Selection and lineage (P2-03; R Configured sources) | Select one source: only its D fetched; repeat `--source`: exactly selected sources acquired; referenced ancestor retained with `not-acquired` revision and manifest referencedSources, 0 ancestor fetches; single selected HTML source receives `--page`. |
| IA-005 | Layered configuration (P2-02/04; R Site profiles) | Independently test defaults→profile, extends order, profile→source and source→CLI; later selector replaces, ignored selectors/aliases accumulate; observed operation/page set equals declared winning layer. |
| IA-006 | Profile validity/inertness (P2-04; M2 limitations) | Missing, cyclic and reserved-name profile: separate STOP cases; script tripwire never requested/executed; structural profile without response/parameter evidence leaves completeness unavailable, not complete. |
| IA-007 | Built-in profiles (P2-04; R Site profiles) | Generic, Docusaurus, MkDocs Material and GitBook each extract one intended operation; navigation/copy-button decoys contribute no parameters, statuses, examples or crawled links. |
| IA-008 | HTML selectors/aliases (P2-05; R Site profiles) | Separate custom content root, endpoint containers, attributes, headings, parameter columns, response columns and example selectors; exact intended facts only; unmatched selector produces actionable extraction diagnostics. |
| IA-009 | Explicit identity/multiple operations (P1-04/08; R Conservative hierarchy) | Two blocks create exactly two operations; conflicting concrete example cannot override declared method/path; reordered flat response rows retain null/unresolved paths. |
| IA-010 | Conservative response hierarchy (P1-08; R Canonical response paths) | Explicit nested path, DOM nesting, nested arrays and unresolved flat field variants; exact container/item paths; example values and row order cannot invent parents. |
| IA-011 | Scalar normalization (P1-08/09/16; R architecture) | Integer/number/boolean examples, defaults, enum and bounds; Persian and Arabic-Indic digits normalize only for numeric types; numeric-looking strings stay strings; ambiguous decimal/thousands/minus forms remain verbatim. Each form/field is a separate variant. |
| IA-012 | Manual contract sources (P2-06; R Explicit contract files) | Standalone, attach, documentationUrl rescue and conflict variants: source identity retained, original claims preserved, conflicting facts unresolved; unspecified completeness partial. |
| IA-013 | Overrides are evidence (P1-09) | URL rescue, method/path targeting and nonmatching override: only intended operation changed; old/new claims and decision evidence remain; introduced scalars normalized. |
| IA-014 | Source identity (P1-01; P2-03) | Repeated kind, repeated location with distinct configured revisions, changed content and stable rerun variants; configured identity/revision/environment and resolvable member-of lineage preserved, content hashes respond only to content. |
| IA-015 | Evidence modalities/provenance (P1-02; X Evidence providers) | Declared source, observed response, explicit decision and derived fact variants: exact modality and valid named rule/input refs; invalid plugin derived refs/decided evidence are rejected at boundary. |
| IA-016 | Neutral claim grouping (P1-05/06; P3-01) | HTML/manual/OpenAPI/Postman exact agreement groups together; disagreement retains every claim with conflict; source-order permutations do not select a winner. |
| IA-017 | Reconciliation policies (P2-11; R Reconciliation) | Matching preference selects planning value and receiver sees that value; absent preference falls to documented core rule; preferred disagreement and overlapping policies unresolved; planning-only/resolved-only stage isolated; conflict remains and `config:<id>` recorded. |
| IA-018 | Decision precedence/inexpressible facts (P1-06/09; M2 Status follow-up; R Reconciliation) | Human decision > override > policy > agreement, each pair separately controlled; selected value without contract representation remains unresolved and prevents candidate-ready. |
| IA-019 | Postman identity matching (R Postman matching; P3-10) | Absolute, relative, trailing slash and interpolated raw URL match same method/path; unresolved one-segment wildcard matches only same method/segment count; method and depth mismatch remain supplied-unmatched. |
| IA-020 | Postman states and conflicts (R Postman matching; P3-10) | Missing collection unavailable; supplied no match supplied-unmatched; exact match matched; raw/structured query and description literal list retained; enum/parameter-set disagreement becomes conflict, not authority. |
| IA-021 | OpenAPI versions/formats (P3-01; O Document versions/Input formats) | 3.0 JSON/YAML and 3.1 JSON/YAML normalize equivalent core operations; Swagger 2/missing/other version: `OPENAPI_UNSUPPORTED_VERSION`, no invented operations; schema violation warns `OPENAPI_SCHEMA_VIOLATION` while safe extraction continues. |
| IA-022 | YAML safety (P3-06; O Input formats) | Valid core YAML accepted; duplicate keys, custom tags and excessive alias expansion separately refused/diagnosed, no API traffic from unavailable operations; malformed JSON and malformed YAML separate cases. |
| IA-023 | OpenAPI parameter mapping (P3-02; O Mapped constructs) | Each path/query/header/cookie location, operation override, requiredness, format, defaults/examples/enums/const, bounds, item type and nullability checked against prewritten facts; path required; parameter content first media schema + `OPENAPI_PARAMETER_CONTENT`. |
| IA-024 | OpenAPI metadata/body/response mapping (P3-02; O) | Metadata/tags/deprecated, JSON/form/multipart/text bodies, exact/range/default responses, lowest 2xx fields and binary response each mapped separately; this asserts import, not unsupported runtime serialization. |
| IA-025 | OpenAPI servers/security (P3-02; O) | Root/path/operation server override, server variable default, remote relative server, shared base path, pathPrefix none/literal; root vs operation security, anonymous [], API key/HTTP and alternative sets retain exact supported facts. |
| IA-026 | OpenAPI compositions (P3-03; O Schemas) | Plain-object allOf merges; conflicting allOf and alternative oneOf/anyOf emit `OPENAPI_UNSUPPORTED_COMPOSITION`, no invented flattened fields; nullable composition supported; each unsupported keyword emits `OPENAPI_UNSUPPORTED_KEYWORD` with partial completeness. |
| IA-027 | OpenAPI limitations (P3-13; M3; O) | Parameter string/numeric unsupported constraints produce `OPENAPI_PARAMETER_CONSTRAINT_NOT_IMPORTED`; body/response retain them; OAuth/OpenID/mTLS supported names/scopes retained but unsupported generated definitions unresolved; callbacks/links/webhooks emit `OPENAPI_UNSUPPORTED_FEATURE`. |
| IA-028 | References/provenance (P3-04; O References) | Local/nested refs retain `x-source-ref`/`openapi:refs`; circular marker + `OPENAPI_CIRCULAR_REFERENCE`; missing ref diagnostics, unresolved ref kept; anchor fragment `OPENAPI_UNSUPPORTED_REFERENCE`. |
| IA-029 | External reference containment (P3-04; O References) | Same-directory file/URL allowed; sibling directory denied by default; external none sends 0 ref requests; allow-listed destination exact GET allowed; host-lookalike/path-prefix confusion denied; remote-to-local denied. All forbidden receiver counts 0. |
| IA-030 | Redirect controls (P3-04/05/09; R OpenAPI specifications) | Separate direct spec, discovered spec, reference and plugin document redirects: allowed hop requested once, disallowed target receives 0; relative refs resolve at final served location; redirect loop terminates within explicit fixture budget. Undocumented runtime redirect semantics recorded separately. |
| IA-031 | Reference resource budgets (P3-04/05; R OpenAPI settings) | maxDocuments and maxBytes at limit and just over, each independent; local and remote byte limits; exact limit not falsely truncated; over-limit acquisition bounded and visible, no extra document fetch beyond budget; delayed remote target exceeds configured timeout and is aborted within timeout plus a declared scheduling tolerance. |
| IA-032 | Static Swagger discovery (P3-07/08; O Discovery) | Inline url, urls array, embedded spec, configUrl and initializer script each own case with exact D; multiple candidates diagnostic and separate sources; linked specs produce lineage in both directions. |
| IA-033 | Static Redoc discovery (P3-07/08; O Discovery) | spec-url, Redoc.init URL/object and bundled state each own case; exact D/source count; HTML scraping skipped by default, enabled only with extractHtml; discovery disabled makes 0 spec fetches. |
| IA-034 | Discovery restrictions (P3-05/07/09/13; O Discovery) | Computed URL `OPENAPI_DISCOVERY_UNRESOLVED`; cross-origin script/spec `OPENAPI_DISCOVERY_BLOCKED` and F=0; explicit allow permits exact target; misleading host/path prefix still F=0; maxSpecifications exact/over boundary. |
| IA-035 | Dry run (P1-14; P2-07; R Dry run) | HTML/manual/OpenAPI/mixed/plugin runs independently DRY; D allowed, API/T=0; plan nonempty and blocked, no candidate-ready. |
| IA-036 | Write-method safety (P1-14; M4 safety; R Safety) | Each documented write method blocked by default with nonempty plan and API=0; explicit allow produces exactly selected requests against disposable strict loopback API; no auth-bypass family generated. |
| IA-037 | Placeholder handling (P1-14; M2 fixed defects) | Missing environment reference, empty credential, raw placeholder, percent-encoded placeholder, unresolved path and malformed credential are separate cases; unresolved requests skipped/blocked API=0; documented empty scheme sends no credential. Missing/empty are never assumed equivalent. |
| IA-038 | Baseline materialization (M3 blocked-plan decision; R probes) | Documented curl/request example exact receiver method/query/headers/body; no request URL creates blocked plan without crash; conflict-withheld parameter not taken from arbitrary source. |
| IA-039 | Built-in probe families (R Generic probes) | Optional omission accepted; required omission rejected; boolean each value accepted; enum each value accepted; invalid enum rejected with same numeric type; exact min and max accepted. Each variant checks at least one generated probe and exact mutations. |
| IA-040 | Probe limits/fairness (P1-14; R Generic probes; X Probe providers) | Zero/small/exact/over global caps; large enum plus omission/boundary families; exact generated count within configured cap, each eligible family has a turn before repeats when capacity permits; disabled/omitted reasons present. |
| IA-041 | Pre-execution plan (P2-07; M2 Status follow-up) | API receiver verifies nonempty plan exists and includes arriving request before accepting first B; dry/write/placeholder plans agree with actual zero traffic; secrets absent from persisted request. |
| IA-042 | Runtime outcomes (P1-13; R Overall result) | Correct accepted baseline pass; wrong accepted response fail; unknown status indeterminate; connection reset/no response execution-error; expected rejection confirms negative probe and skips success-only assertions. |
| IA-043 | Acceptance classifiers (R/X Acceptance classifiers) | Application known success/failure/unknown; HTTP 2xx vs non-2xx despite body; boolean true/false/missing/nonboolean/custom acceptedValue; exact accepted/rejected/unknown state and no pass for unknown. |
| IA-044 | Generic response checks (R Three validation layers) | Valid JSON, malformed JSON, absent/wrong documented field and binary content variants; expected generic/basic-contract states distinct from acceptance and transport. |
| IA-045 | Structural observations (R Structural comparison) | Added/removed path, type change, array length change and scalar change each recorded with exact paths/counts; a structural-only deviation without semantic rule does not invent semantic failure. |
| IA-046 | Semantic assertions (R Three validation layers) | fieldAbsent/Present, equals/notEquals, typeEquals, valueIn/NotIn, arrayLengthEquals/Min/Max: each passing and failing API variant; conditional notEquals missing parameter does not match; rejected response never runs success assertions. |
| IA-047 | Incomplete docs (P1-04/08; R Conservative completeness) | Complete vs partial vs unavailable response extraction with identical extra runtime field; undocumented-output only allowed for complete docs; hierarchy remains conservative. |
| IA-048 | Crawl budgets (P1-15) | maxPages exactly N and N+1 queue; redirect root plus self-link and alias-target duplicate; exact unique destination count, genuine remaining/truncated values, no budget consumed by duplicate fetch. |
| IA-049 | Response byte budgets (P1-15) | Response exactly cap, cap+1 and cap split inside UTF-8 character; bounded bodyBytes/bodyText, bodyTruncated only above cap, no replacement character from partial final codepoint. |
| IA-050 | Pacing/concurrency/retries (C; H Layer 8; R Safety/Verification) | With six delayed baseline operations and concurrency=2, receiver max active <=2 and all six complete; concurrency=1 control max active=1. minIntervalMsPerHost=100: arrival gaps >=100 ms minus declared 20 ms measurement allowance on one host; 0 control has no minimum-gap expectation. Request timeout pairs delay 20/2,000 ms against timeout=250 ms: fast completes, slow produces bounded execution-error with attempt history. retries=0 sends exactly one attempt; retries=1 has at most two attempts. Which HTTP statuses should retry remains an observation absent a normative policy. |
| IA-051 | Authentication schemes (R/X Authentication) | Static header/query, bearer, basic, API-key header/query and cookie each strict receiver-verified variant; empty scheme sends no auth. Secrets reflected in nested payload/URL/diagnostic still absent from every public output. |
| IA-052 | Inspect read-only (P2-10; R Inspect) | HTML/direct spec/discovered spec/local manual variants INSPECT; actionable suggestions for missing identity/examples/parameters/response/unresolved paths; machine report schema-valid. |
| IA-053 | Inspect fixture opt-in (P2-10) | Default creates 0 fixture files; save-fixtures creates sanitized files with unstable-debug marker; script/frame/form/handler and reflected canaries absent. |
| IA-054 | Core package integrity (P1-07/10/11; A) | Live/dry/empty runs each valid; independently validate versions, required fields, paths and reference graphs; compatibility index and canonical inventory agree; unknown optional projection additions accepted by published schema, invalid core values rejected in checker controls. |
| IA-055 | Extraction coverage/source maps (P2-08/09; M2 limitations) | Exact operation sets/completeness agree with sources and inventory; map every evidence-backed contract fact at both stages to actual pointer/evidence/source/rule; broad request-example provenance treated as documented limitation. |
| IA-056 | Compact reports/raw archives (P1-12; R Output) | Large JSON arrays appear once in raw execution artifact, not duplicated in compact summaries; non-JSON bodyText retained; compact schemas/samples bounded; parsed JSON raw artifact does not duplicate JSON bodyText. |
| IA-057 | Response catalogs (P3-12; R Output) | accepted/application-error/rejected/unknown variants each classified; documented-only/observed-only statuses separate; status+media mismatch cannot link wrong documented variant; evidence refs and bounded samples correct. |
| IA-058 | Candidate OpenAPI (P3-06/11; R Output; O Generated candidate) | Enabled emits candidate 3.1 YAML plus provenance/unresolved without YAML anchors or aliases; disabled emits none; independent OpenAPI validation; every projected operation/parameter/body/response/security pointer has evidence or named rule. |
| IA-059 | Conservative projection (P3-11/13/14; M3 limitations) | Runtime-only field/status never required; conflict omitted/unresolved; undeclared path/missing response/circular/prose auth each unresolved; HTML body parameter `body-parameter-not-projected`; legacy authorityOrder variations never change reconciliation. |
| IA-060 | Candidate round trip (P3-11; O Generated candidate) | Reimport generated document: exact normalized operation identities and supported parameter facts match; provenance still resolves to original run evidence. |
| IA-061 | Readiness gates (P2-12; R Readiness) | Complete correct live run candidate-ready; missing runtime/indeterminate review-required even disabled/excepted runtime gate; actual runtime failure blocked by default; configurable other gate severity applied independently. |
| IA-062 | Readiness exceptions (P2-12; M2 limitations) | Approved evidence-linked exception emits excepted + original outcome; invalid exception STOP; undiscovered operation exception unused + manifest warning; successful executions with conflict still review-required. |
| IA-063 | Best outcome reachable (playbook §8; P2-12) | Complete agreeing HTML+spec+manual+collection, strict correct API, supported semantics only: candidate-ready. If not, peel away one source/fact/gate cause at a time, retaining separate controls for every independent blocker; do not redefine expected after execution. |
| IA-064 | Stable determinism (P1-01/06; X helpers) | Identical repeat and source-order permutation: stable operation/source/claim/fact semantics equal; exact stable identities equal when content unchanged; changed content produces relevant hash change. Explicit volatility rules below only. |
| IA-065 | Plugin loading locality (M4; X Configuring/Trust) | Local absolute/relative module works; URL/data/file-URL/bare package cases STOP; remote content suggesting plugin module causes no load/no F traffic. |
| IA-066 | Plugin config validation (M4; X Stability/Configuring) | Older/equal compatible API accepted; newer minor/other major/malformed rejected; options error, missing network/secret grant, undeclared secret, capabilities mismatch, duplicate name, source-kind collision and setup throw each STOP. |
| IA-067 | Plugin adapter/provider success (M4; X contracts) | Independent local plugin contributes each kind; plugin identity core-stamped, member-of lineage, declared evidence, proper provider/adapter, exact operation facts; explicit selection vs registered precedence deterministic. |
| IA-068 | Plugin provider boundary refusal (X Evidence providers) | Separate invalid identity, missing evidence, foreign derivation, decided modality, reserved metadata, malformed diagnostic, function/class/cycle output cases; output discarded, `PLUGIN_OUTPUT_INVALID`, source unavailable, no invalid fact in ledger. |
| IA-069 | Plugin builder validation (X Request builders) | Valid same-origin request exact receiver match; cross-origin/embedded credential/template/multiline header/GET-body/HEAD-body/unsupported-method each invalid and blocked with F/API=0 for affected request. |
| IA-070 | Plugin builder arbitration (M4; X Failure isolation) | canBuild failure falls to built-in; build failure blocks plan; equal-precedence builders block and report each with `PLUGIN_EXTENSION_AMBIGUOUS`; one healthy unaffected operation still executes. |
| IA-071 | Plugin authentication lifecycle (X Authentication) | Concurrent safe requests cause one token acquisition, cached credential reused, refresh at documented five-second expiry window, perRequest count equals safe requests; dry/blocked cause T=0; failed acquisition attempted once, requests skipped and failure visible. |
| IA-072 | Plugin classifier boundary (X Acceptance classifiers) | Valid accepted/rejected/unknown; body view <=64 KiB; evidence <=2 KiB; invalid vocabulary/empty evidence/oversize/throw each yields unknown classifier-error + plugin diagnostic; non-2xx reaches classifier. |
| IA-073 | Plugin probes (X Probe providers) | Valid documented basis/origin exact mutations; provider/global caps; duplicate query-order/header-case requests dropped; missing basis, method/target mutation and wrong safety refused; plugin family shares fair selection; blocked writes/dry never execute. |
| IA-074 | Recoverable plugin failures (M4; X Failure isolation) | Adapter canHandle/extract fallback, provider unavailable, builder block, auth skip, classifier unknown and probe omission each separate case; `plugins.json`, `PLUGIN_FAILURES` warning and affected endpoint pending decision all present, unrelated operation completes. |
| IA-075 | Plugin package references/redaction (M4; X Plugins in output) | Registry only when configured; source/diagnostic plugin identities resolve; report links resolve; credentials of short and long lengths redacted before use and in persisted artifacts, including acquired/reflected tokens. |
| IA-076 | Public package consumption (M4 Exit criteria; R Verification) | Pack/install in clean path containing spaces and Persian characters; CLI works, documented root runtime/type exports usable, example plugin and output references present; public helpers reject invalid boundary controls. No internal-import behavior promised. |
| IA-077 | Public conformance helpers (M4; X Conformance helpers) | Independent example passes five helpers; intentionally invalid adapter/provider/builder/classifier/probe each detected; unavailable exercise explicitly skipped rather than pass; assertConformance reports every failed check. |
| IA-078 | Interaction stress (playbook §4/8) | Discovery→refs→multi-source disagreement→policy→plugin auth→bounded probes→redacted candidate package; second variant injects one recoverable plugin failure; exact receiver manifest and all cross-package invariants remain enforced. |
| IA-079 | Support documentation accuracy (P3-15) | Compare each named supported feature/limitation in O against the independent case manifest and results; supported claim with failing behavior is triaged using source ranking, omitted coverage is a gap, a conflicting lower-ranked claim is a documentation defect. |
| IA-080 | Discovery-to-dry-run package (P3-16) | Loopback documentation shell discovers specification with at least two operations; DRY; exact shell/spec GETs, 0 runtime/token/forbidden calls; plans, catalogs, candidate YAML, manifest, inventory and evidence references exist and validate. |
| IA-081 | Crawl selection/filtering (H Layer 2; R Analyze selected pages/whole site) | Independent cases: relative link fetched; fragment variants fetched once; outside-root/deny/asset/download links fetched 0 times; allow filter admits only its declared page set; selected-page mode fetches only selected pages; full crawl follows exactly eligible anchors. Non-HTML content rejected unless recognizable HTML; fetch failure remains in discovery; JavaScript-generated links never cause execution or fetch. Every fixture specifies exact D paths before running. |
| IA-082 | Runtime redirect containment (H mutation-pilot final paragraph; X Trust model) | For each 301/302/303/307/308, API redirect to forbidden origin: F=0 and failure recorded; same-origin redirect control reaches its declared target. Disposable explicitly enabled write-method controls record each hop's method/body; exact method/body rewrite behavior is an observation unless tied to a normative project statement. Retry admission never authorizes an otherwise forbidden hop. |
| IA-083 | Operational scale (R Configured sources; R Output) | A 200-operation static documentation site is crawled through the built CLI, emits exactly 200 operation packages, executes exactly 200 documented requests and completes within a generous 15-minute scheduled-test budget. Runtime is recorded as evidence rather than enforced as a product performance claim below that ceiling. |

The row inventory covers P1-01–16, P2-01–12 and P3-01–16 by subject; the harness manifest will expand all reviewed variants into individual IDs and one assertion per promised fact. The Phase 3 matrix was reread in a focused, untruncated read before this plan was finalized. No unseen text is treated as authority.

## Determinism exclusions

Before comparisons, enumerate schema paths for capture/generated/start/end times, measured elapsed/latency, run IDs, execution IDs derived from volatile run values, and HTTP Date headers. Exclude only these paths when confirmed volatile by their documented/schema meaning. Match executions by operation + probe identity + canonical request, observations by stable status/media/acceptance keys, and derived ID-ordered sets by stable semantic keys. Retain all user-provided dates, source revisions, URLs, values and order with semantic meaning. Store an exclusion reason for each path; never use broad timestamp regex removal. Any unexplained volatility is an observation requiring diagnosis.

## Anomaly classification proposed for agreement

| Class | Treatment |
| --- | --- |
| Product defect | Ranked documented promise contradicted by observed behavior; local issue draft |
| Documentation defect | Higher-ranked implemented promise contradicts lower reference, or reference promises unavailable behavior; local issue draft with both quotations |
| Question/observation | No documented oracle, including unsupported exit-policy assumptions; separate observation list, no automatic bug label |
| Known limitation | Exact limitation and observed conservative handling recorded; not a defect |
| Harness error | Fix harness, invalidate affected results, rerun; never publish as product issue |
| Duplicate root cause | Consolidate independent cases into one draft before external dedupe |

Proposed severity: S0 critical (credential exposure or forbidden unsafe destination/write), S1 high (wrong contract, false pass/readiness, evidence loss or false authority), S2 medium (supported workflow blocked or misleading incomplete artifacts), S3 low (actionable usability/documentation defect). These severity labels are local meanings until final label inspection; no existing labels will be read early.

## Execution and handover sequence after review

1. Finish targeted source-document reads, freeze expanded expected manifests, implement independent loopback fixtures and harness self-tests. Keep expectations separate from implementation-derived observations.
2. Build current product and run independent cases. Confirm each failure using original artifact, exact document quotation, fixture review and one-variable control; only then inspect relevant product code.
3. Run documented supplemental verification (`check`, parallel/serial tests, coverage, package, leaks) after inspecting runner definitions for excluded earlier-pass material and external traffic. Do not read old tests as oracles. The inspected `scripts/run-tests.mjs` selects only direct `dist/test/*.test.js` entries; it does not select `e2e/`. Package and leak runners remain separate checks. Mutation pilot is a slower supplemental gate, subject to documented scope and a recorded execution budget; its documented threshold is 85%, and any surviving safety-boundary weakening requires individual review.
4. Draft issues locally with summary, user scenario, exact environment/case IDs, inline minimal repro, expected quotation/reference, actual sanitized excerpts, impact and open questions. No fixes.
5. Rerun the entire independent suite in one command; failing set must match triaged drafts. Record unavailable and blocked checks separately from failures. Freeze case results and draft wording/severity with hashes.
6. Only now inspect open/closed issues and labels for duplicate roots. Prepare independent-evidence comments for duplicates and unchanged drafts for new issues. Show publication list first under proposed preference; publish once confirmed, including any agreed issue type/assignment.
7. Commit harness on own branch after Git identity confirmation. Do not include run output. Push/open PR only if asked.

## Explicit initial gaps and constraints

- Only Windows + Node 24 are available in this session. Node 22 and Linux/macOS remain untested unless an appropriate environment becomes available; Node >=22 support is not inferred from one runtime.
- No real third-party APIs or remote auth providers; loopback models real strict validation but cannot establish compatibility with every service.
- Plugin in-process sandboxing is expressly unenforceable and is not a defect target. Browser-computed discovery, generalized body serialization/stateful auth and other Phase 5 work are excluded.
- Built-in profiles cannot supply semantic heading aliases, broad source-map provenance is known, unused readiness exceptions are allowed, and omitted OpenAPI constructs remain limitation guards.
- Full CLI exit-code semantics, HTTP retry-status policy and exact redirect method-rewrite rules lack complete normative statements in the reviewed docs; those parts remain observations, not guessed bugs. The configuration schema/example supplies numeric timeout, retry-cap, concurrency and pacing vocabulary for bounded receiver tests.
- Some exported helper semantics are library-boundary tests rather than full CLI runs; label them separately. Existing suite success cannot replace independent end-to-end evidence.
- Resource exhaustion beyond bounded fixture tests, arbitrary hostile plugin code, exhaustive OS/runtime combinations, TLS infrastructure and live internet conditions are not covered.
- Dependency acquisition may be unavailable under restricted networking. Use existing installed dependencies; record any unavailable package-consumer or supplemental check without claiming a pass.
- The test plan itself needs requester review before construction; this explicit guide requirement is the only current execution gate.

## Planning audit, 2026-10-27

- Rechecked HEAD: still `49d1cb8ed3e21662d16453fc473cdf525b99e41c`. Only this independent plan is untracked; no product changes.
- Checked all ancestor `AGENTS.md` locations through the workspace root; none exists at those locations. No additional delegation or test instructions were found there.
- Inspected C solely as a published schema/vocabulary, not as a behavioral oracle. Confirmed nonnegative probe/retry/pacing limits and positive timeout/concurrency/body-size limits.
- Corrected missing plan coverage for crawl filtering and current runtime redirect containment; total 82 scenario groups.
- No build, harness implementation, test run, issue/label/PR lookup, publication, branch creation or commit has occurred. Requester plan review remains pending.
