# [S0 critical] Short configured static credentials leak under custom header and query names

Status: frozen independent draft; not published. Class: product defect. Severity: S0. Cases: IA-051-static-short-query and IA-051-static-short-header; passing controls: IA-051-static-short-query-long-control and IA-051-static-short-api-key-control.

## Summary

A configured static credential shorter than six characters is not added to the known-secret redaction set unless its key matches a built-in sensitive-name rule. With `auth.query.credential="xy"` or `auth.headers.X-Private="xy"`, the real API receives the credential, but request/evidence/catalog artifacts and reflected values retain it. A longer value under the same key is redacted; the same short value configured through the named API-key scheme is also redacted.

## Scenario

An operator uses a valid short test/development credential under an API-specific header or query name and shares the evidence package under the documented promise that configured credentials are sanitized. Static authentication supports custom names, so users should not have to choose a built-in sensitive spelling to obtain redaction.

## Environment

Commit `49d1cb8ed3e21662d16453fc473cdf525b99e41c`, Node `v24.19.0`, npm `11.17.0`, Windows `10.0.26200.7840`, x64. Independent evidence `.runs/static-short-controls-01/`. No prior acceptance material or existing issue history read.

## Steps to reproduce

1. Serve `GET http://127.0.0.1:43182/widgets` as HTTP 200 JSON `{"ok":true,"echo":"xy"}` only when query `credential=xy` is received; otherwise return HTTP 401. This is a strict credential-checking API.
2. Save `manual.json`:

```json
{"schemaVersion":"1.0.0","operations":[{"endpoint":{"method":"GET","path":"/widgets"},"requestExamples":[{"url":"http://127.0.0.1:43182/widgets"}],"responseFields":[{"path":"ok","type":"boolean","required":true}],"completeness":{"responses":"complete"}}]}
```

3. Save `config.json`:

```json
{"apiBaseUrl":"http://127.0.0.1:43182","outputDir":"./out","sources":[{"id":"manual","kind":"manual/contract","location":"./manual.json"}],"auth":{"headers":{},"query":{"credential":"xy"}},"acceptance":{"classifier":"http-status"},"probe":{"maxGeneratedPerEndpoint":0},"request":{"retries":0,"minIntervalMsPerHost":0}}
```

4. Run `node dist/src/cli.js --config <absolute-config-path>`. Inspect the endpoint probe plan, raw evidence and response catalog.
5. Header variant: configure `auth={"headers":{"X-Private":"xy"},"query":{}}` and require that header at the API. It is also exposed.
6. Controls: change only the static query value to `xy123456`, or configure the short value as `{"type":"api-key","in":"query","name":"credential","value":"xy"}`. Both are redacted by the independent controls.

## Expected behaviour

README **Authentication** says: “every credential value is redacted from all output.” README **Safety** also guarantees redaction of configured secrets and recursive output sanitization. No six-character minimum is documented for static custom-named credentials.

All configured authentication values should be sanitized independently of credential length or whether a generic key-name heuristic recognizes the API's chosen name.

## Actual behaviour

The receiver confirms the exact configured credential was sent. Artifacts retain `?credential=xy`, the custom header value `xy`, and the reflected JSON `"echo":"xy"`. The matching longer/named-scheme controls produce `[REDACTED]` instead.

Confirmed diagnostic location: `src/redact.ts`, `collectSecrets`, applies its default six-character filter to these static values, while short explicitly named credential fields and plugin/runtime credentials use a different inclusion path.

## Impact

Users can disclose valid short credentials through evidence packages, CI artifacts or issue attachments despite using supported authentication configuration. This is distinct from IA-D001's encoded-value omission: these values are plain ASCII and the root cause is secret collection, before string redaction.

## Open questions

- Should all configured static authentication values enter the secret registry regardless of key name and length?
- How should credential context be distinguished from explicitly safe static headers without relying on a length cutoff?
- Should any deliberate credential-length restriction be validated and documented before a run rather than silently weakening redaction?
