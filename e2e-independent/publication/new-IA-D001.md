# [S0 critical] URL-encoded configured credentials survive artifact redaction

Status: frozen independent draft; not published. Class: product defect. Severity: S0 under the requester-approved scheme. Cases: IA-051-static-query, IA-051-static-query-ascii (passing control), IA-051-basic.

## Summary

Configured secrets containing characters escaped by URL serialization remain recoverable in persisted artifacts. A static query secret `Ia+Query/37` is removed in an ordinary reflected string, but survives as `Ia%2BQuery%2F37` in request URLs, final URLs, nested response URLs and the pre-execution probe plan. Basic authentication exhibits the same encoded-representation omission when an API reflects its credential into a nested URL. This was found independently without reading prior acceptance material or issues.

## Scenario

An operator authenticates an ordinary API validation run using a configured credential, then shares the resulting review/evidence package with reviewers who should receive sanitized artifacts.

## Environment

- Product commit: `49d1cb8ed3e21662d16453fc473cdf525b99e41c`.
- Node.js `v24.19.0`, npm `11.17.0`.
- Windows 11, `Microsoft Windows [Version 10.0.26200.7840]`, x64.
- Independent cases and controls listed above; evidence under ignored `e2e-independent/.runs/controls-dev-03/`.

## Steps to reproduce

1. Run a local HTTP API at `http://127.0.0.1:43182`. `GET /widgets` returns HTTP 200, `Content-Type: application/json`, body `{"ok":true}`. The query parameter must be accepted as a credential; no reflected response is needed to reproduce the request/plan leak.
2. Save `manual.json`:

```json
{"schemaVersion":"1.0.0","operations":[{"endpoint":{"method":"GET","path":"/widgets"},"requestExamples":[{"url":"http://127.0.0.1:43182/widgets"}],"responseFields":[{"path":"ok","type":"boolean","required":true}],"completeness":{"responses":"complete"}}]}
```

3. Save `config.json` beside it:

```json
{"apiBaseUrl":"http://127.0.0.1:43182","outputDir":"./out","sources":[{"id":"manual","kind":"manual/contract","location":"./manual.json"}],"auth":{"headers":{},"query":{"credential":"Ia+Query/37"}},"acceptance":{"classifier":"http-status"},"probe":{"maxGeneratedPerEndpoint":0},"request":{"retries":0,"minIntervalMsPerHost":0}}
```

4. From the built checkout run `node dist/src/cli.js --config <absolute-path-to-config.json>`.
5. Search `out/endpoints/get-widgets/probe-plan.json` and `out/endpoints/get-widgets/evidence/documented-example-1.json` for `Ia%2BQuery%2F37`. URL-decode the value to recover the configured secret.
6. Control: change only the credential to `IaQueryPlain37`. The independent control passes the whole-output secret scan. A second control within the special-character run reflects the raw value, which is correctly replaced with `[REDACTED]`; the encoded nested value survives.

For the Basic variant, configure `auth={"type":"basic","username":"IaUser","password":"Ia+Pass/37"}` and return a nested URL containing `encodeURIComponent(request.headers.authorization)`. The nested artifact retains `Basic%20SWFVc2VyOklhK1Bhc3MvMzc%3D` while the ordinary reflected authorization string is redacted.

## Expected behaviour

README, **Safety**: “API keys, tokens, authorization values, cookies, and configured secrets are redacted.”

The next Safety bullet also explicitly covers credentials embedded in nested URLs and serialized request bodies at the shared recursive serialization boundary. `docs/extension-api.md`, **Trust model**, guarantees final redaction of every persisted artifact. The configured value should remain unrecoverable in public request, plan, catalog and response artifacts regardless of ordinary URL encoding.

## Actual behaviour

The receiver confirms that the credential is transmitted as intended. Artifacts then contain:

```json
{"url":"http://127.0.0.1:43182/widgets?credential=Ia%2BQuery%2F37"}
```

Within a single reflected response, the same secret has inconsistent treatment:

```json
{"echo":"[REDACTED]","nested":{"url":"http://127.0.0.1:43182/echo?credential=Ia%2BQuery%2F37"}}
```

Confirmed diagnostic location: `src/redact.ts` `redactString` replaces literal known-secret strings; encoded representations without a sensitive parameter name evade that replacement. The problem affects at least probe-plan, execution-evidence and response-catalog outputs.

## Impact

Evidence/review packages disclose usable credentials. They can be copied into CI artifacts, issue reports or external review systems despite the documented sanitization guarantee. This case used synthetic credentials and exclusively loopback services.

## Open questions

- Should encoded known-secret representations be handled by serialization-aware redaction, an explicit encoding registry, or another policy?
- Should downstream consumers treat existing artifacts containing URL-encoded known credentials as unsafe until regenerated?
- Should transformed Basic credentials be tracked as a single known secret in addition to username/password fragments?
