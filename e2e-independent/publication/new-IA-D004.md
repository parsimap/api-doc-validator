# [S2 medium] A request-example selector matching a nested code element discards the executable example

Status: frozen independent draft; not published. Class: product defect. Severity: S2. Cases: IA-008-request-selector-code (failure), IA-008-request-selector-pre (passing control).

## Summary

`html.requestExampleSelector` fails to retain a documented cURL example when the selector matches a `code` element inside `pre`. Moving only the selector class from `code` to its enclosing `pre` restores the parsed example. The lost example may be silently replaced by a synthesized baseline, masking missing query or header values.

## Scenario

A documentation maintainer configures a reusable profile to select request code blocks using their CSS class. The page is static HTML with ordinary nested `pre > code` markup, and the class is attached to `code`.

## Environment

Commit `49d1cb8ed3e21662d16453fc473cdf525b99e41c`, Node `v24.19.0`, Windows `10.0.26200.7840`, x64. Independent evidence: `.runs/selector-controls-01/`. Found before external deduplication; no earlier-pass material read.

## Steps to reproduce

1. Serve this static HTML at `http://127.0.0.1:43181/docs/page`:

```html
<main><section data-method="GET" data-path="/widgets">
<h1>GET /widgets</h1><h2>Request</h2>
<pre><code class="request">curl 'http://127.0.0.1:43182/widgets?selector=proof'</code></pre>
<h2>Response schema</h2>
<table><tr><th>Path</th><th>Type</th></tr><tr><td>ok</td><td>boolean</td></tr></table>
</section></main>
```

2. Configure `dryRun:true`, `apiBaseUrl:"http://127.0.0.1:43182"`, an HTML source rooted at `http://127.0.0.1:43181/docs/` with `pages:["page"]`, and source HTML settings `{"endpointSelector":"section","requestExampleSelector":".request"}`.
3. Run `node dist/src/cli.js --config <absolute-config-path>` and inspect the planning contract's `requestExamples` and the probe plan.
4. Control: move `class="request"` to `pre`, leaving the selector, cURL text, configuration and server behavior unchanged.

## Expected behaviour

README **Site profiles and HTML settings** says `requestExampleSelector` and `responseExampleSelector`: “Restrict which code blocks count as request or response examples”. Phase 2's **Status** marks selector/example support implemented; P2-05 requires selectors and aliases to adapt bounded HTML without contaminating or losing extraction.

A selector that matches the code element containing the complete request should retain one request example with `?selector=proof`, as the enclosing-pre control does.

## Actual behaviour

The code-element case has no parsed documented request; its expected URL is absent. The pre-element control has exactly one request example with the complete query.

Confirmed source: `src/extract.ts`, `getCodeBlocks`, always includes `pre` in the candidate selector and keeps the outermost node. Its subsequent selector membership check checks the retained node and its ancestors, but not the matching descendant `code`, so the retained `pre` loses the configured classification.

## Impact

Profiles that target common `code` classes cannot reliably preserve request examples. A synthesized baseline can then send a different request or produce misleading extraction/readiness decisions. Dry-run controls recorded zero runtime API requests and zero forbidden traffic.

## Open questions

- Should code-element selectors classify the retained enclosing code block, or should only containers be accepted?
- If only container selectors are intended, should validation reject nested-code selectors with actionable guidance and should the documented setting describe that restriction?
