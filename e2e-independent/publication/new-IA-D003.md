# [S2 medium] Adapter conformance helper throws TypeError for malformed output instead of returning failed checks

Status: frozen independent draft; not published. Class: product defect. Severity: S2. Independent library sub-case: IA-077-adapter; controls: valid adapter and malformed provider/builder/classifier/probe cases.

## Summary

`checkDocumentationAdapterConformance` crashes while inspecting a malformed extraction result, bypassing its named `valid-output` check. The corresponding evidence-provider conformance helper returns a normal failing report for the same malformed shape. This prevents plugin authors from using the adapter helper to aggregate validation failures as documented.

## Scenario

A plugin author runs the public conformance helper while developing an adapter whose `extract` method currently returns an incomplete object. The helper is intended to explain boundary errors rather than require a valid implementation before its validation can run.

## Environment

Commit `49d1cb8ed3e21662d16453fc473cdf525b99e41c`, Node `v24.19.0`, Windows `10.0.26200.7840`, x64. Independent evidence: `.runs/library-tests-02.log` and `.runs/library-conformance.json`. No earlier acceptance material or issue history read.

## Steps to reproduce

In an ESM consumer of the built package, run:

```js
import { checkDocumentationAdapterConformance } from 'api-doc-validator';
const adapter = {
  name: 'incomplete-adapter', version: '1.0.0',
  canHandle: () => true,
  extract: async () => ({ bad: true })
};
console.log(await checkDocumentationAdapterConformance(adapter, [{
  page: { url: 'http://127.0.0.1/docs', html: '<main>Static fixture</main>', contentType: 'text/html' }
}]));
```

No server is needed and no request is sent. A valid async adapter returning a complete extraction result passes the helper. An evidence provider whose async extraction returns `{bad:true}` produces a failing conformance report rather than crashing.

## Expected behaviour

`docs/extension-api.md`, **Conformance helpers**: “The conformance helpers run with any test framework and return a report of named checks”. The adapter helper explicitly checks valid output, while `assertConformance` is the documented operation that throws for failed checks.

Return `passed:false` with the relevant named output-validation checks, so callers can report all failures.

## Actual behaviour

The helper rejects with:

```text
TypeError: Cannot read properties of undefined (reading 'flatMap')
    at strictSchemaIssues (.../extension/conformance.js:61:28)
    at checkDocumentationAdapterConformance (.../extension/conformance.js:107:192)
```

Confirmed source: `src/extension/conformance.ts`, `strictSchemaIssues` dereferences `result.evidence`; the adapter helper invokes it in the same expression as boundary validation, before inspecting validation issues. The provider helper guards this call when boundary validation fails.

## Impact

Adapter developers receive an internal exception instead of the promised diagnostic report, and later checks/fixtures are not evaluated. The independent tests split each helper into its own sub-case so this failure does not hide the other helpers' behavior.

## Open questions

- Should all helpers consistently return failed reports for malformed extension output?
- Which programmer/configuration errors, if any, should throw directly rather than appear in conformance reports?
