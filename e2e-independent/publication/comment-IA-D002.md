Independently reproduced before reading this issue or earlier acceptance material. These conclusions and wording were frozen at 2026-10-27T10:35:16.470Z, after final run final-acceptance-03 on product commit 49d1cb8ed3e21662d16453fc473cdf525b99e41c. This adds independent evidence for the same root cause; it does not change the existing issue's text or classification.

# [S1 high] An undocumented runtime JSON root prevents candidate readiness despite complete agreeing contracts

Status: frozen independent draft; not published. Class: product defect. Severity: S1. Cases: IA-063-manual-collection, IA-063-all-sources, IA-063-declared-root (passing control).

## Summary

A correct JSON response adds an observed type claim for the root path `$`. When documentation lists every actual response field but does not redundantly list the enclosing JSON root as a response field, that runtime-only claim becomes unresolved and fails the `resolved-contract` readiness gate. Adding only a documented `{"path":"$","type":"object","required":true}` field makes the otherwise identical manual/collection run candidate-ready. The best outcome is therefore reachable, but ordinary complete JSON contracts are held for review by their root observation rather than by a disagreement or missing field.

## Scenario

A release reviewer supplies a complete contract, matching collection and a perfectly behaving read-only JSON API. They expect readiness gates to reflect actual missing proof or unresolved source disagreements, without having to invent an extra documented field for an observed root container.

## Environment

Product commit `49d1cb8ed3e21662d16453fc473cdf525b99e41c`; Node.js `v24.19.0`; Windows `10.0.26200.7840`, x64. Found independently. Ignored evidence: `.runs/readiness-controls-02` and `.runs/readiness-controls-03` in the independent suite. No existing issues or prior acceptance material read.

## Steps to reproduce

1. Serve `GET http://127.0.0.1:43182/widgets` as HTTP 200, `Content-Type: application/json`, body `{"ok":true}`.
2. Save `manual.json`:

```json
{"schemaVersion":"1.0.0","operations":[{"endpoint":{"method":"GET","path":"/widgets"},"parameters":[],"requestExamples":[{"url":"http://127.0.0.1:43182/widgets"}],"responseFields":[{"path":"ok","type":"boolean","required":true}],"completeness":{"parameters":"complete","responses":"complete"}}]}
```

3. Save `collection.json`:

```json
{"info":{"name":"Widgets","schema":"https://schema.getpostman.com/json/collection/v2.1.0/collection.json"},"item":[{"name":"Widgets","request":{"method":"GET","url":"http://127.0.0.1:43182/widgets"}}]}
```

4. Save `config.json` with `apiBaseUrl` set to the API, `outputDir` set to `./out`, `probe.maxGeneratedPerEndpoint=0`, `acceptance.classifier="http-status"`, and sources `manual/contract` at `./manual.json` plus `collection/postman` at `./collection.json`.
5. Run `node dist/src/cli.js --config <absolute-config-path>` from the built checkout.
6. Inspect the resolved contract, inventory and readiness artifacts. Repeat after adding only `{"path":"$","type":"object","required":true}` to `responseFields`.

## Expected behaviour

README **Output** states: “Runtime observations do not silently become OpenAPI requirements.” The Phase 3 migration's **Design decisions** also says generated contracts use selected evidence conservatively and runtime-only observations must not become documented requirements. The Phase 1–3 matrix **P2-12** requires ready/review/blocked readiness outcomes and independence from execution success.

The complete supported JSON contract should not acquire a mandatory unresolved root claim solely because a correct response was observed. Any review requirement should identify a real missing fact, documented limitation, or disagreement. The guide specifically calls for proving whether the best verdict is reachable; the explicit-root control demonstrates that the remaining blocker is this one root claim.

## Actual behaviour

The runtime validation result is `pass`, source conflicts are empty, collection matching succeeds and no endpoint decisions are pending in the minimal manual/collection case. Nevertheless readiness is `review-required` and the resolved-contract gate is unmet. The unresolved claim's subject is `operation:get:/widgets#response-field:$:type` and its only value is the observed `object` type.

Its recorded resolution says: “The selected value has no place in this contract projection, so it was not applied.”

The one-variable explicit-root control becomes `candidate-ready`. A separate HTTP-204 control removes the unresolved root claim, although it has a different response-shape review decision; that separate behavior is an observation, not evidence for this root cause.

Confirmed diagnostic location: `src/evidence/run-evidence.ts`, `normalizeRuntimeEvidence`, emits observed type claims for every shape field, including `$`. The artifact evidence confirms that the root claim cannot be materialized unless the root is already a declared field.

## Impact

Supported JSON APIs with complete ordinary field documentation can never pass the resolved-contract gate without an extra root declaration or a readiness exception/disabled gate. This makes runtime validation itself introduce review work, even with no disagreement and no undocumented payload field.

## Open questions

- Should an observed root container be modeled as response metadata, as an optional observation, or as a projected response field?
- Should an unprojectable runtime-only root affect publication readiness?
- If explicit root declarations are intentionally required, where should that input requirement be documented for OpenAPI and HTML users?
