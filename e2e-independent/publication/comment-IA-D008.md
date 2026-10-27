Independently reproduced before reading this issue or earlier acceptance material. These conclusions and wording were frozen at 2026-10-27T10:35:16.470Z, after final run final-acceptance-03 on product commit 49d1cb8ed3e21662d16453fc473cdf525b99e41c. This adds independent evidence for the same root cause; it does not change the existing issue's text or classification.

# [S1 high] Adding a JSON response example discards complete schema comparison and suppresses findings

Status: frozen independent draft; not published. Class: product defect. Severity: S1. Cases: IA-047-example-present/absent and IA-063-sample-present/absent; additional all-source isolation cases under IA-063.

## Summary

When documentation supplies both an exhaustive response-field schema and a JSON response example, response comparison uses the example alone and unconditionally marks its shape partial. The complete field schema remains marked complete in the contract/report, but undocumented-output detection is suppressed. Adding only a valid example also changes an otherwise candidate-ready run to review-required. This is separate from the runtime-root issue: these readiness controls explicitly document `$` and have no unresolved root claim.

## Scenario

A team maintains a complete response schema and adds an illustrative JSON example for readability. They expect the example to supplement the explicit contract, rather than disable checks against it or create an artificial missing-proof decision.

## Environment

Commit `49d1cb8ed3e21662d16453fc473cdf525b99e41c`; Node `v24.19.0`; Windows `10.0.26200.7840`, x64. Independent evidence `.runs/response-sample-controls-01/` and `.runs/example-completeness-controls-02/`. No prior acceptance material or existing issues read.

## Steps to reproduce

1. Serve `GET http://127.0.0.1:43182/widgets` as HTTP 200 JSON `{"ok":true,"extra":1}`.
2. Save `manual.json`:

```json
{"schemaVersion":"1.0.0","operations":[{"endpoint":{"method":"GET","path":"/widgets"},"requestExamples":[{"url":"http://127.0.0.1:43182/widgets"}],"responseFields":[{"path":"ok","type":"boolean","required":true}],"completeness":{"parameters":"complete","responses":"complete"}}]}
```

3. Save `config.json`:

```json
{"apiBaseUrl":"http://127.0.0.1:43182","outputDir":"./out","sources":[{"id":"manual","kind":"manual/contract","location":"./manual.json"}],"acceptance":{"classifier":"http-status"},"probe":{"maxGeneratedPerEndpoint":0},"request":{"retries":0,"minIntervalMsPerHost":0}}
```

4. Run `node dist/src/cli.js --config <absolute-config-path>`. The complete-schema control reports an `undocumented-output` finding for `extra`.
5. Add only `"responseExamples":[{"ok":true}]` to the operation and rerun with a fresh output directory. The finding disappears and a pending decision says response-path extraction is not marked complete, despite the contract/report still saying `responses.status="complete"`.

Readiness control: return only `{"ok":true}`, explicitly declare the root field `{"path":"$","type":"object","required":true}`, and add a matching collection source:

```json
{"info":{"name":"Widgets","schema":"https://schema.getpostman.com/json/collection/v2.1.0/collection.json"},"item":[{"name":"Widgets","request":{"method":"GET","url":"http://127.0.0.1:43182/widgets"}}]}
```

Register that file as `{"id":"postman","kind":"collection/postman","location":"./collection.json"}` alongside the manual source. With no response example the run is candidate-ready; adding the same valid example changes it to review-required solely because of the new false completeness decision.

## Expected behaviour

The Phase 1–3 contract matrix **P1-08** says: “explicit structure outranks order or examples, incomplete hierarchy remains unresolved”. README **Conservative documentation completeness** suppresses undocumented-output findings when response-path extraction is incomplete; it does not state that adding an example revokes an explicitly complete response schema. P2-12 requires readiness to reflect actual proof and review requirements.

The exhaustive field schema should remain the basis of comparison; examples should supplement it without silently overriding its completeness or dropping its fields.

## Actual behaviour

The no-example control reports `candidate-undocumented-extra`. The example-present case omits it and adds:

```text
Undocumented-output detection was suppressed because documented response-path extraction is not marked complete.
```

Both runs' canonical contract/report retain complete response extraction. The isolated candidate-readiness control also flips solely when the example is added.

Confirmed source: `src/observe.ts`, `aggregateDocumentedResponseShape`, uses field definitions only when no response samples exist. If samples exist, it instead returns their observed fields with `completeness: 'partial'`, irrespective of declared field completeness. `src/compare.ts` consequently suppresses undocumented-output findings and creates the pending decision.

## Impact

Adding helpful documentation examples reduces validation coverage, hides otherwise reported response deviations and creates unnecessary release-review work. It can affect manual, OpenAPI and mixed-source inputs that carry response examples.

## Open questions

- Should explicit field definitions and example observations be combined while retaining their different authority?
- How should examples that disagree with an exhaustive schema be represented without silently replacing the schema?
- Should response-completeness status be computed once and shared by comparison, coverage, reports and readiness?
