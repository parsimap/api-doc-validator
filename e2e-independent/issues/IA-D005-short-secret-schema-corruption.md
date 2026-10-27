# [S1 high] Redacting a one-character credential corrupts required timestamps and invalidates the evidence package

Status: frozen independent draft; not published. Class: product defect. Severity: S1. Cases: IA-075-short-1, IA-075-short-1-symbol (passing same-length control), IA-075-short-2 (passing control).

## Summary

A plugin authentication provider returning the credential string `7` causes global redaction to replace that digit inside ordinary run metadata. Required date-time fields become values such as `2026-10-2[REDACTED]T09:11:4[REDACTED].2[REDACTED]4Z`. The run finishes and the actual credential fields are redacted, but the manifest, source registry, ledger and endpoint report violate their published schemas. A one-character `~` credential passes the same checks; the difference is collision with ordinary metadata, not credential length alone.

## Scenario

A plugin uses a short synthetic or development credential. The dedicated extension reference explicitly supports returned credentials at any length, and consumers rely on the published package schemas even for such runs.

## Environment

Commit `49d1cb8ed3e21662d16453fc473cdf525b99e41c`, Node `v24.19.0`, Windows `10.0.26200.7840`, x64, observed on 2026-10-27. Independent runs `.runs/short-canonical-controls-02` and `.runs/short-value-controls-03`. No existing issue history or prior acceptance material read.

## Steps to reproduce

1. Serve `GET http://127.0.0.1:43182/widgets` as HTTP 200 JSON `{"ok":true,"credential":"7"}`.
2. Save `manual.json`:

```json
{"schemaVersion":"1.0.0","operations":[{"endpoint":{"method":"GET","path":"/widgets"},"requestExamples":[{"url":"http://127.0.0.1:43182/widgets"}],"responseFields":[{"path":"ok","type":"boolean","required":true}],"completeness":{"responses":"complete"}}]}
```
3. Save an ESM plugin:

```js
export default {
  name: 'short-credential', version: '1.0.0', apiVersion: '1.0',
  provides: ['authentication-provider'],
  setup() {
    return { authenticationProviders: [{
      name: 'short-auth', version: '1.0.0',
      credentialNames: { headers: ['X-Private'] },
      authenticate() { return { headers: { 'X-Private': '7' } }; }
    }] };
  }
};
```

4. Save the plugin as `plugin.mjs` and configure:

```json
{"apiBaseUrl":"http://127.0.0.1:43182","outputDir":"./out","sources":[{"id":"manual","kind":"manual/contract","location":"./manual.json"}],"plugins":[{"module":"./plugin.mjs"}],"auth":{"type":"plugin","provider":"short-auth"},"acceptance":{"classifier":"http-status"},"probe":{"maxGeneratedPerEndpoint":0}}
```

Run `node dist/src/cli.js --config <absolute-config-path>`.
5. Validate `manifest.json`, `sources.json`, `evidence-ledger.json` and `endpoints/get-widgets/report.json` against their shipped schemas with date-time format validation enabled. Choose a credential digit appearing in the current timestamp if reproducing on a date without `7`.
6. Controls: return `~` instead, or return `xy`. Both pass in the independent suite. Exact credential-bearing request/response fields are checked rather than scanning every unrelated occurrence of a single digit as a supposed secret leak.

## Expected behaviour

`docs/extension-api.md`, **Trust model**, says returned authentication credentials join the run's redaction set “at any length” before use and every persisted artifact passes final redaction. Phase 4's **Exit criteria** requires plugin facts to pass schema, reference-integrity, provenance and redaction checks. Published manifest/source/evidence/report schemas require the affected fields to have `format: date-time`.

Credential-bearing fields should be redacted while the completed evidence package remains valid under its published schemas.

## Actual behaviour

The API receives the intended short header and the corresponding artifact header and reflected credential field become `[REDACTED]`. Unrelated metadata is also changed:

```json
{"startedAt":"2026-10-2[REDACTED]T09:11:4[REDACTED].2[REDACTED]4Z"}
```

Independent schema validation reports format violations at manifest `/run/startedAt` and `/run/completedAt`, report `/generatedAt`, source `/capturedAt` and ledger `/provenance/capturedAt`. The run ID and other strings containing the digit are also rewritten.

Confirmed source: `src/redact.ts` applies literal secret substitution throughout string values at serialization, without distinguishing credential occurrences from unrelated typed metadata.

## Impact

Consumers that enforce published schemas cannot load an otherwise completed run. Short credentials can also corrupt stable identifiers and provenance text, making the evidence package unreliable despite successful API validation.

## Open questions

- How should redaction distinguish short credential occurrences from unrelated metadata with the same character?
- Should the credential boundary explicitly restrict values that cannot be represented safely in a schema-valid artifact package, or should serialization preserve typed metadata by context?
- Which metadata fields should remain independently verifiable after redaction?
