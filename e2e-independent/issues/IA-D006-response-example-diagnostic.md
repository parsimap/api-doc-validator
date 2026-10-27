# [S2 medium] A valid selected response example is reported as an unparsed request example

Status: frozen independent draft; not published. Class: product defect. Severity: S2. Cases: IA-008-separated-response-present (failure), IA-008-separated-response-absent (passing one-variable control).

## Summary

The semantic HTML adapter counts a JSON block under “Response example” as an unparsed request even when request and response selectors explicitly classify the two blocks separately. The request and response themselves are both parsed correctly. Adding only the valid response example produces a false `REQUEST_EXAMPLE_UNPARSED` warning and inflates detected request-example counts.

## Scenario

A documentation maintainer uses separate CSS selectors for executable cURL examples and JSON response examples. Inspection should identify actual extraction failures, rather than asking them to replace a valid response body with an executable request.

## Environment

Commit `49d1cb8ed3e21662d16453fc473cdf525b99e41c`, Node `v24.19.0`, Windows `10.0.26200.7840`, x64. Independent evidence `.runs/example-budget-controls-02/`. No prior acceptance results or external issues read.

## Steps to reproduce

Serve this HTML at `http://127.0.0.1:43181/docs/page`:

```html
<main><section data-method="GET" data-path="/widgets">
<h1>GET /widgets</h1><h2>Request</h2>
<pre class="request"><code>curl 'http://127.0.0.1:43182/widgets'</code></pre>
<h2>Response schema</h2><table><tr><th>Path</th><th>Type</th></tr>
<tr><td>ok</td><td>boolean</td></tr></table>
<h2>Response example</h2><pre class="response"><code>{"ok":true}</code></pre>
</section></main>
```

Use this configuration and run `node dist/src/cli.js --config <absolute-config-path>`:

```json
{"apiBaseUrl":"http://127.0.0.1:43182","outputDir":"./out","dryRun":true,"sources":[{"id":"docs","kind":"documentation/html","location":"http://127.0.0.1:43181/docs/","pages":["page"],"html":{"endpointSelector":"section","requestExampleSelector":"pre.request","responseExampleSelector":"pre.response"}}]}
```

No API server is needed for this dry run. Control: remove only the response example heading and block. The warning disappears while the same one executable request remains parsed.

## Expected behaviour

README **Site profiles and HTML settings** defines separate selectors: “Restrict which code blocks count as request or response examples”. The Phase 2 migration marks request/response example selection implemented, and P2-05 says: “Ignored regions do not contaminate extraction, and response tables are not request parameters.”

There is one request example, it parses successfully, and the selected response example should contribute only response evidence. No unparsed-request warning is justified.

## Actual behaviour

The planning contract contains one parsed request and one parsed response example, but discovery also emits:

```text
REQUEST_EXAMPLE_UNPARSED
1 request-like code block(s) could not be parsed as executable examples.
```

Its suggested action asks for a complete cURL or METHOD URL example despite that request already being present. The response-absent control has no such warning.

Confirmed source: `src/sources/documentation-adapters/semantic-html.ts`, `unparsedRequestCodeBlocks`, treats any heading containing `example` as request-like. It does not exclude an explicitly classified response block before generating request failure diagnostics and request-example counts.

## Impact

Correct documentation receives false extraction warnings and misleading inspection/coverage counts. This is distinct from IA-D004: the examples are preserved here; their diagnostic classification is wrong. No readiness impact is claimed without an additional causal control.

## Open questions

- Should explicit request/response classification override the generic heading heuristic for diagnostics?
- Should detected-request counts use the same block selection used to build executable request examples?
