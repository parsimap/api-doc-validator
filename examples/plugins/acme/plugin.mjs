// An external-style plugin for the fictional Acme API. It uses only the package root, as a plugin
// published in its own repository would. See README.md in this directory.
import {
  createSourceDescriptor,
  declaredContractEvidence,
  defineAcceptanceClassifier,
  defineAuthenticationProvider,
  defineDocumentationAdapter,
  defineEvidenceProvider,
  definePlugin,
  defineProbeProvider,
  defineRequestBuilder,
} from '@parsi_map/api-doc-validator';

const ACME_API_VERSION = '2024-06';

function attributes(text) {
  return Object.fromEntries(
    [...text.matchAll(/data-([a-z-]+)="([^"]*)"/g)].map(([, name, value]) => [
      name,
      value,
    ]),
  );
}

function typed(value, type) {
  if (value === undefined) return undefined;
  if (type === 'integer' || type === 'number') return Number(value);
  if (type === 'boolean') return value === 'true';
  return value;
}

/** Reads `<article class="acme-operation">` blocks: one documented operation each. */
function acmeOperations(html, documentationUrl) {
  return [
    ...html.matchAll(
      /<article class="acme-operation"([^>]*)>([\s\S]*?)<\/article>/g,
    ),
  ].map(([, head, body]) => {
    const operation = attributes(head);
    const parameters = [...body.matchAll(/<dt([^>]*)>([^<]*)<\/dt>/g)].map(
      ([, raw, description]) => {
        const parameter = attributes(raw);
        return {
          name: parameter.name,
          location: parameter.in ?? 'query',
          type: parameter.type ?? 'string',
          required: parameter.required === 'true',
          example: typed(parameter.example, parameter.type),
          ...(parameter.max !== undefined
            ? { max: typed(parameter.max, parameter.type) }
            : {}),
          description: description.trim(),
          allowedValues: [],
        };
      },
    );
    const fields = [...body.matchAll(/<li([^>]*)>/g)]
      .map(([, raw]) => attributes(raw))
      .filter((field) => field.path)
      .map((field) => ({
        name: field.path.split('.').at(-1),
        path: field.path,
        type: field.type,
        pathConfidence: 'explicit',
      }));
    return {
      service: /<h2>([^<]*)<\/h2>/.exec(body)?.[1]?.trim(),
      documentationUrl,
      endpoint: { method: operation.verb, path: operation.route },
      parameters,
      documentedResponseFields: fields,
    };
  });
}

const acmeDocs = defineDocumentationAdapter({
  name: 'acme-docs',
  version: '1.0.0',
  canHandle: (page) =>
    page.html.includes('class="acme-operation"')
      ? { score: 1, reason: 'Acme operation markup' }
      : false,
  async extract(page, context) {
    const source = createSourceDescriptor({
      kind: 'documentation/html',
      locator: page.url,
      revision: { text: page.html },
      capturedAt: context.capturedAt,
      provider: context.provider,
      configuredSource: context.configuredSource,
    });
    const declared = acmeOperations(page.html, page.url).map((contract) =>
      declaredContractEvidence({
        source,
        contract,
        adapter: 'acme-docs',
        confidence: 'high',
      }),
    );
    return {
      source,
      operationCandidates: declared.map((entry) => entry.candidate),
      evidence: declared.flatMap((entry) => entry.evidence),
      diagnostics: [
        {
          code: 'ACME_OPERATIONS_READ',
          severity: 'info',
          message: `Read ${declared.length} Acme operation(s).`,
          sourceId: source.id,
        },
      ],
      completeness: declared.length ? 'partial' : 'unavailable',
    };
  },
});

/** `acme/catalog` files list one operation per line: `GET /v1/path name:type name:type!` (`!` marks required). */
const acmeCatalog = defineEvidenceProvider({
  name: 'acme-catalog',
  version: '1.0.0',
  sourceKinds: ['acme/catalog'],
  canHandle: (input) => Boolean(input.document?.text.trim()),
  async extract(input, context) {
    const source = createSourceDescriptor({
      kind: input.kind,
      locator: input.document.locator,
      revision: { kind: 'sha256', value: input.document.revision },
      capturedAt: context.capturedAt,
      provider: { name: 'acme-catalog', version: '1.0.0' },
      configuredSource: input.configuredSource,
    });
    const declared = input.document.text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => {
        const [method, route, ...params] = line.split(/\s+/);
        const parameters = params.map((spec) => {
          const [name, rawType = 'string'] = spec.split(':');
          return {
            name,
            location: 'query',
            type: rawType.replace(/!$/, ''),
            required: rawType.endsWith('!'),
            allowedValues: [],
          };
        });
        return declaredContractEvidence({
          source,
          contract: { endpoint: { method, path: route }, parameters },
        });
      });
    return {
      source,
      operationCandidates: declared.map((entry) => entry.candidate),
      evidence: declared.flatMap((entry) => entry.evidence),
      diagnostics: [
        {
          code: 'ACME_CATALOG_READ',
          severity: 'info',
          message: `Read ${declared.length} catalog operation(s).`,
          sourceId: source.id,
        },
      ],
      completeness: declared.length ? 'partial' : 'unavailable',
    };
  },
});

/** Acme requires sorted query parameters and an API version header on every request. */
const acmeRequests = defineRequestBuilder({
  name: 'acme-requests',
  version: '1.0.0',
  canBuild: (contract) =>
    contract.endpoint?.path.startsWith('/v1/')
      ? { score: 1, reason: 'Acme v1 operation' }
      : false,
  build({ operation, example, parameters, context }) {
    let route = operation.path;
    for (const parameter of parameters.filter(
      (entry) => entry.location === 'path',
    ))
      route = route.replace(
        `{${parameter.name}}`,
        encodeURIComponent(String(parameter.value)),
      );
    const url = new URL(
      example?.url ?? route,
      context.apiBaseUrl ?? context.docsRoot ?? undefined,
    );
    for (const parameter of parameters.filter(
      (entry) => entry.location === 'query',
    )) {
      if (!url.searchParams.has(parameter.name))
        url.searchParams.set(parameter.name, String(parameter.value));
    }
    url.searchParams.sort();
    return {
      method: operation.method,
      url: url.toString(),
      headers: {
        accept: 'application/json',
        'x-acme-api-version': ACME_API_VERSION,
      },
    };
  },
});

function acmeToken(options, secrets) {
  return defineAuthenticationProvider({
    name: 'acme-token',
    version: '1.0.0',
    credentialNames: { headers: ['authorization'] },
    async authenticate({ now }) {
      if (!options.tokenUrl)
        throw new Error('options.tokenUrl is not configured');
      const response = await fetch(options.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'client_credentials',
          client_secret: secrets.ACME_CLIENT_SECRET,
        }),
      });
      if (!response.ok)
        throw new Error(`token endpoint returned HTTP ${response.status}`);
      const token = await response.json();
      return {
        headers: { authorization: `Bearer ${token.access_token}` },
        expiresAt: new Date(
          now.getTime() + Number(token.expires_in ?? 300) * 1000,
        ).toISOString(),
      };
    },
  });
}

/** Acme wraps every response in `{ "result": { "code": 0 } }`; code 0 is success. */
const acmeEnvelope = defineAcceptanceClassifier({
  name: 'acme-envelope',
  version: '1.0.0',
  classify({ response }) {
    const code = response.json?.result?.code;
    if (typeof code !== 'number') {
      return {
        result: 'unknown',
        classification: 'envelope-missing',
        reason: 'The response has no numeric result.code.',
        evidence: { httpStatus: response.status },
      };
    }
    return code === 0
      ? {
          result: 'accepted',
          classification: 'envelope-success',
          reason: 'result.code is 0.',
          evidence: { httpStatus: response.status, code },
        }
      : {
          result: 'rejected',
          classification: 'envelope-failure',
          reason: `result.code is ${code}.`,
          evidence: { httpStatus: response.status, code },
        };
  },
});

/** Acme documents that every operation with a `locale` parameter serves these locales. */
const acmeLocales = defineProbeProvider({
  name: 'acme-locales',
  version: '1.0.0',
  maxProbes: 3,
  generate({ contract, baseline }) {
    if (
      baseline.method !== 'GET' ||
      !contract.parameters?.some(
        (parameter) =>
          parameter.name === 'locale' && parameter.location === 'query',
      )
    )
      return [];
    return ['en-US', 'fa-IR', 'de-DE'].map((locale) => ({
      id: `locale-${locale.toLowerCase()}`,
      reason: `Acme serves every localized operation in ${locale}.`,
      basis: { parameters: ['locale'] },
      expectedAcceptance: 'accepted',
      safety: 'read-only',
      change: { query: { locale } },
    }));
  },
});

export default definePlugin({
  name: 'acme-validator-plugin',
  version: '1.0.0',
  apiVersion: '1.0',
  description:
    'Acme documentation markup, operation catalogs, request conventions, token authentication, and response envelopes.',
  provides: [
    'documentation-adapter',
    'evidence-provider',
    'request-builder',
    'authentication-provider',
    'acceptance-classifier',
    'probe-provider',
  ],
  requires: { network: true, secrets: ['ACME_CLIENT_SECRET'] },
  configSchema: {
    type: 'object',
    properties: { tokenUrl: { type: 'string', pattern: '^https?://' } },
    additionalProperties: false,
  },
  setup({ options, secrets }) {
    return {
      documentationAdapters: [acmeDocs],
      evidenceProviders: [acmeCatalog],
      requestBuilders: [acmeRequests],
      authenticationProviders: [acmeToken(options, secrets)],
      acceptanceClassifiers: [acmeEnvelope],
      probeProviders: [acmeLocales],
    };
  },
});

// Exported for conformance tests, which exercise each extension on its own.
export {
  acmeCatalog,
  acmeDocs,
  acmeEnvelope,
  acmeLocales,
  acmeRequests,
  acmeToken,
};
