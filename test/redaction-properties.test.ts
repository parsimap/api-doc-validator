import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { collectSecrets, redactDeep, redactUrl } from '../src/redact.js';
import { resolveAuthentication } from '../src/configuration/authentication.js';
import type { AuthenticationConfig } from '../src/configuration/authentication.js';

// Secrets avoid `#`, which pads every embedding and spells every fixed key, and the JSON skeleton characters `{}[]:,`, so any
// secret form left in the redacted output can only be a leak. `$`, `<`, and whitespace would turn a
// secret into a configuration placeholder or split it.
const SECRET_CHARS = [
  ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.~+/=%@!&\'()*;"\\äöü€',
];
const secretOf = (minLength: number, maxLength: number) =>
  fc.string({ unit: fc.constantFrom(...SECRET_CHARS), minLength, maxLength });
const MARKERS = /\[REDACTED(?:_JWT)?\]|%5BREDACTED%5D/gi;

const asciiOnly = (text: string) =>
  text.replace(
    /[\u007f-￿]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
const jsonEscaped = (secret: string) => JSON.stringify(secret).slice(1, -1);
/** How JSON encoders write the secret inside a string: plain, `\/` slashes (PHP), `\uXXXX` non-ASCII (Python, PHP). */
const JSON_ESCAPES = [
  (secret: string) => jsonEscaped(secret),
  (secret: string) => jsonEscaped(secret).replaceAll('/', '\\/'),
  (secret: string) => asciiOnly(jsonEscaped(secret)),
  (secret: string) => asciiOnly(jsonEscaped(secret)).replaceAll('/', '\\/'),
];
const formEncoded = (secret: string) =>
  new URLSearchParams({ v: secret }).toString().slice(2);

function forms(secret: string): string[] {
  return [
    ...new Set([
      secret,
      encodeURIComponent(secret),
      encodeURI(secret),
      formEncoded(secret),
      ...JSON_ESCAPES.map((escape) => escape(secret)),
    ]),
  ];
}

function leakedForm(text: string, secret: string): string | undefined {
  // A marker becomes `#`, which no secret contains, so removing one cannot join its neighbours into a secret.
  const remaining = text.replace(MARKERS, '#');
  return forms(secret).find((form) => remaining.includes(form));
}

/** Every way a run learns a credential, paired with the secret value the API could echo back. */
type CredentialSource =
  | 'header'
  | 'query'
  | 'bearer'
  | 'basic-password'
  | 'plugin-credential'
  | 'plugin-secret';
const SOURCES: CredentialSource[] = [
  'header',
  'query',
  'bearer',
  'basic-password',
  'plugin-credential',
  'plugin-secret',
];

const NO_AUTH: AuthenticationConfig = { headers: {}, query: {} };

function runSecrets(source: CredentialSource, secret: string): string[] {
  switch (source) {
    case 'header':
      return collectSecrets({
        auth: { headers: { 'X-Api-Key': secret }, query: {} },
      });
    case 'query':
      return collectSecrets({ auth: { headers: {}, query: { key: secret } } });
    case 'bearer':
      return collectSecrets({
        auth: resolveAuthentication({
          type: 'bearer',
          token: secret,
        } as AuthenticationConfig),
      });
    case 'basic-password':
      return collectSecrets({
        auth: resolveAuthentication({
          type: 'basic',
          username: 'svc',
          password: secret,
        } as AuthenticationConfig),
      });
    // A plugin authentication provider's header value joins the run's secrets as returned.
    case 'plugin-credential':
      return collectSecrets({
        auth: NO_AUTH,
        runtimeSecrets: new Set([`Bearer ${secret}`]),
      });
    case 'plugin-secret':
      return collectSecrets({
        auth: NO_AUTH,
        plugins: [{ module: './plugin.mjs', secrets: { apiKey: secret } }],
      });
  }
}

/** One captured response carrying the secret in every place an API could echo it. */
function capturedResponse(secret: string, escape: (secret: string) => string) {
  return {
    status: 200,
    responseHeaders: { 'x-echo': `#${secret}#` },
    json: {
      '#': `#${secret}#`,
      [secret]: '##',
      ...(secret.length >= 6 ? { [`#${secret}#`]: '###' } : {}),
    },
    bodyText: JSON.stringify({ '#': secret }),
    truncatedText: `{"#":"${escape(secret)}","#`,
    plainText: `#${secret}#`,
    encodedText: `#?#=${encodeURIComponent(secret)}#${formEncoded(secret)}#`,
  };
}

test('no form of a known credential survives in captured response content', () => {
  fc.assert(
    fc.property(
      secretOf(2, 24),
      fc.constantFrom(...SOURCES),
      fc.constantFrom(...JSON_ESCAPES),
      (secret, source, escape) => {
        const captured = capturedResponse(secret, escape);
        // Truncated and plain text are captured like a response body.
        const redacted = redactDeep(
          {
            response: {
              ...captured,
              truncatedText: undefined,
              plainText: undefined,
              encodedText: undefined,
            },
          },
          runSecrets(source, secret),
        );
        const texts = redactDeep(
          {
            response: {
              bodyText: [
                captured.truncatedText,
                captured.plainText,
                captured.encodedText,
              ],
            },
          },
          runSecrets(source, secret),
        );
        const places: Array<[string, string]> = [
          ['response header', redacted.response.responseHeaders['x-echo']],
          ['JSON value', JSON.stringify(Object.values(redacted.response.json))],
          ['JSON key', JSON.stringify(Object.keys(redacted.response.json))],
          ['valid JSON body', redacted.response.bodyText],
          ['truncated JSON body', texts.response.bodyText[0]],
          ['plain text body', texts.response.bodyText[1]],
          ['URL- and form-encoded text', texts.response.bodyText[2]],
        ];
        for (const [place, text] of places) {
          // JSON.stringify of keys and values re-escapes them; check the parsed strings too.
          const candidates = place.startsWith('JSON ')
            ? (JSON.parse(text) as string[])
            : [text];
          for (const candidate of candidates) {
            const form = leakedForm(candidate, secret);
            assert.equal(
              form,
              undefined,
              `${source} secret ${JSON.stringify(secret)} survived as ${JSON.stringify(form)} in the ${place}: ${JSON.stringify(candidate)}`,
            );
          }
        }
      },
    ),
    { numRuns: 300 },
  );
});

test('no form of a configured query credential survives in a request URL beyond its origin', () => {
  fc.assert(
    fc.property(secretOf(1, 24), (secret) => {
      const origin = 'https://api.example.test';
      const url = `${origin}/items/${encodeURIComponent(secret)}?filter=${encodeURIComponent(secret)}&key=${encodeURIComponent(secret)}`;
      const redacted = redactUrl(
        url,
        collectSecrets({ auth: { headers: {}, query: { key: secret } } }),
      );
      assert.ok(redacted.startsWith(origin), redacted);
      assert.equal(
        leakedForm(redacted.slice(origin.length), secret),
        undefined,
        `${JSON.stringify(secret)} survived in ${redacted}`,
      );
    }),
    { numRuns: 300 },
  );
});

test('a short credential leaves validator metadata intact while it is removed from captured content', () => {
  fc.assert(
    fc.property(
      secretOf(1, 5),
      fc.constantFrom(...SOURCES),
      (secret, source) => {
        const metadata = {
          schemaVersion: '1.0.0',
          generatedAt: '2026-10-31T10:20:30.405Z',
          runId: '0b8f2a4c-6d1e-4f3a-9c7b-5e2d1a0f9b8c',
          operationId: 'operation:get:/items/{id}',
          artifact: 'endpoints/get-items-id/report.json',
          evidenceIds: [
            'evidence:0123456789abcdef01234567',
            'claim:89abcdef0123456789abcdef',
          ],
          revision: { kind: 'content-hash', value: 'a'.repeat(64) },
        };
        const redacted = redactDeep(
          { ...metadata, response: { bodyText: `#${secret}#` } },
          runSecrets(source, secret),
        );
        const { response, ...kept } = redacted;
        assert.deepEqual(kept, metadata);
        assert.equal(
          leakedForm(response.bodyText, secret),
          undefined,
          `${source} secret ${JSON.stringify(secret)} survived in ${response.bodyText}`,
        );
      },
    ),
    { numRuns: 300 },
  );
});

test('JSON-escaped credentials in unparseable text are redacted in either hex case, and a literal \\U is not an escape', () => {
  const truncated = (escaped: string) =>
    redactDeep({ response: { bodyText: `{"echo":"${escaped}","more":` } }, [
      'pässwörd-1',
      '\\Uaaaa',
    ]).response.bodyText;
  // The bodies hold the six-character escape text, as an encoder writes it, not the characters themselves.
  assert.equal(
    truncated('p\\u00e4ssw\\u00f6rd-1'),
    '{"echo":"[REDACTED]","more":',
  );
  assert.equal(
    truncated('p\\u00E4ssw\\u00F6rd-1'),
    '{"echo":"[REDACTED]","more":',
  );
  assert.equal(truncated('\\\\Uaaaa'), '{"echo":"[REDACTED]","more":');
});
