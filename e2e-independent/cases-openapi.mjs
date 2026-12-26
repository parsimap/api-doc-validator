import YAML from 'yaml';
import { add, specCase } from './cases-inputs.mjs';
import {
  ORIGINS,
  SOURCE,
  specDocument,
  htmlDocument,
  json,
} from './harness.mjs';
export function codes(c) {
  const result = [];
  function walk(x) {
    if (!x || typeof x !== 'object') return;
    for (const [k, v] of Object.entries(x)) {
      if (k === 'code' && typeof v === 'string') result.push(v);
      else walk(v);
    }
  }
  for (const [n, v] of Object.entries(c.artifacts ?? {}))
    if (!n.startsWith('schemas/')) walk(v);
  return result;
}
export function contracts(c, stage = 'planning') {
  return Object.entries(c.artifacts ?? {})
    .filter(([n]) => n.endsWith(`/${stage}-contract.json`))
    .map(([, v]) => v.contract);
}
const operation = (d) => d.paths['/widgets'].get;
const responseSchema = (d) =>
  operation(d).responses['200'].content['application/json'].schema;

for (const version of ['3.0.3', '3.1.0'])
  add({
    id: `IA-021-yaml-${version}`,
    name: `OpenAPI ${version} YAML`,
    source: SOURCE.openapi,
    traffic: { docs: 0, api: 1 },
    prepare: async (c) => {
      const file = await c.write(
        'spec.yaml',
        YAML.stringify(specDocument({ openapi: version })),
      );
      return {
        sources: [{ id: 'spec', kind: 'openapi/document', location: file }],
      };
    },
    verify: (c) =>
      c.assert.equal('one YAML operation', c.reports.length, 1, SOURCE.openapi),
  });
for (const [id, text, required] of [
  ['duplicate', 'openapi: 3.1.0\nopenapi: 3.0.3\n', 'duplicate'],
  ['tag', 'openapi: !private 3.1.0\n', 'tag'],
  ['malformed-json', '{"openapi":', 'parse'],
  ['malformed-yaml', 'openapi: [3.1.0', 'parse'],
  [
    'aliases',
    'openapi: 3.1.0\na: &a [1,2,3,4,5,6,7,8,9,10]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b,*b]\nd: [*c,*c,*c,*c,*c,*c,*c,*c,*c,*c]\n',
    'alias',
  ],
])
  add({
    id: `IA-022-${id}`,
    name: `Reject unsafe/malformed document ${id}`,
    source: SOURCE.openapi,
    traffic: { docs: 0, api: 0 },
    prepare: async (c) => {
      const file = await c.write(
        id.includes('json') ? 'spec.json' : 'spec.yaml',
        text,
      );
      return {
        sources: [{ id: 'spec', kind: 'openapi/document', location: file }],
      };
    },
    verify: (c) => {
      c.assert.equal(
        'no invented operations',
        c.reports?.length,
        0,
        SOURCE.openapi,
      );
      c.assert.truth(
        'visible document diagnostic',
        codes(c).length > 0 || c.result.stderr.length > 0,
        SOURCE.openapi,
      );
    },
  });

for (const [inLocation, required] of [
  ['query', false],
  ['header', true],
  ['cookie', true],
  ['path', true],
]) {
  const d = specDocument();
  const urlPath = inLocation === 'path' ? '/widgets/{id}' : '/widgets';
  const op = operation(d);
  d.paths = { [urlPath]: { get: op } };
  op.parameters = [
    {
      name: inLocation === 'path' ? 'id' : 'mode',
      in: inLocation,
      required,
      schema: {
        type: 'integer',
        format: 'int32',
        minimum: 1,
        maximum: 3,
        default: 2,
        enum: [1, 2, 3],
      },
      example: 2,
    },
  ];
  add(
    specCase(
      `IA-023-location-${inLocation}`,
      `Map ${inLocation} parameter facts`,
      {
        document: d,
        mode: 'dry',
        traffic: { api: 0 },
        config: { dryRun: true },
        verify: (c) => {
          const p = contracts(c)[0]?.parameters[0];
          c.assert.equal(
            'parameter location',
            p?.location,
            inLocation,
            SOURCE.openapi,
          );
          c.assert.equal('requiredness', p?.required, required, SOURCE.openapi);
          c.assert.equal(
            'numeric enum',
            p?.allowedValues ?? p?.enum,
            [1, 2, 3],
            SOURCE.openapi,
          );
          c.assert.equal('format', p?.format, 'int32', SOURCE.openapi);
        },
      },
    ),
  );
}
for (const kind of [
  'override',
  'nullable30',
  'nullable31',
  'content',
  'constraints',
]) {
  const d = specDocument();
  const op = operation(d);
  op.parameters = [
    { name: 'mode', in: 'query', schema: { type: 'string' }, example: 'yes' },
  ];
  let expected;
  if (kind === 'override') {
    d.paths['/widgets'].parameters = [
      { name: 'mode', in: 'query', schema: { type: 'integer' }, example: 1 },
    ];
    expected = 'string';
  }
  if (kind === 'nullable30') {
    d.openapi = '3.0.3';
    op.parameters[0].schema.nullable = true;
  }
  if (kind === 'nullable31') op.parameters[0].schema.type = ['string', 'null'];
  if (kind === 'content') {
    op.parameters = [
      {
        name: 'mode',
        in: 'query',
        content: { 'application/json': { schema: { type: 'integer' } } },
      },
    ];
  }
  if (kind === 'constraints')
    op.parameters[0].schema = {
      type: 'string',
      minLength: 1,
      maxLength: 3,
      pattern: '^x',
    };
  add(
    specCase(`IA-023-${kind}`, `OpenAPI parameter ${kind}`, {
      document: d,
      mode: 'dry',
      traffic: { api: 0 },
      config: { dryRun: true },
      verify: (c) => {
        const p = contracts(c)[0]?.parameters[0];
        if (expected)
          c.assert.equal(
            'operation parameter overrides path',
            p?.type,
            expected,
            SOURCE.openapi,
          );
        if (kind.startsWith('nullable'))
          c.assert.equal('nullable flag', p?.nullable, true, SOURCE.openapi);
        if (kind === 'content')
          c.assert.truth(
            'partial content diagnostic',
            codes(c).includes('OPENAPI_PARAMETER_CONTENT'),
            SOURCE.openapi,
          );
        if (kind === 'constraints')
          c.assert.truth(
            'constraint omission diagnostic',
            codes(c).includes('OPENAPI_PARAMETER_CONSTRAINT_NOT_IMPORTED'),
            SOURCE.openapi,
          );
      },
    }),
  );
}

for (const medium of [
  'application/json',
  'application/x-www-form-urlencoded',
  'multipart/form-data',
  'text/plain',
]) {
  const d = specDocument();
  operation(d).requestBody = {
    required: true,
    description: 'A documented body',
    content: {
      [medium]: {
        schema: {
          type: 'object',
          properties: { value: { type: 'string', minLength: 2 } },
        },
        example: { value: 'ok' },
      },
    },
  };
  add(
    specCase(
      `IA-024-body-${medium.replaceAll('/', '-')}`,
      `Import body ${medium}`,
      {
        document: d,
        mode: 'dry',
        traffic: { api: 0 },
        config: { dryRun: true },
        // Only a JSON example is serialized into a synthesized baseline, so a required body in any
        // other media type blocks the plan instead of sending a request without it (#208).
        blockedPlan: medium !== 'application/json',
        verify: (c) => {
          if (medium !== 'application/json')
            c.assert.truth(
              'required non-JSON body blocks the plan',
              /requires a request body/.test(c.plans?.[0]?.blockedReason ?? ''),
              SOURCE.openapi,
            );
          const body = contracts(c)[0]?.requestBody;
          c.assert.equal('body required', body?.required, true, SOURCE.openapi);
          c.assert.equal(
            'body media type',
            body?.content[0]?.mediaType,
            medium,
            SOURCE.openapi,
          );
          c.assert.equal(
            'body constraints retained',
            body?.content[0]?.schema?.properties?.value?.minLength,
            2,
            SOURCE.openapi,
          );
        },
      },
    ),
  );
}
for (const status of ['200', '4XX', 'default']) {
  const d = specDocument();
  operation(d).responses[status] = {
    description: 'variant',
    content: { 'text/plain': { schema: { type: 'string' } } },
  };
  add(
    specCase(`IA-024-response-${status}`, `Documented response ${status}`, {
      document: d,
      verify: (c) =>
        c.assert.truth(
          'documented variant preserved',
          contracts(c)[0]?.response?.variants?.some((v) => v.status === status),
          SOURCE.openapi,
        ),
    }),
  );
}

for (const [composition, schema, code] of [
  [
    'allOf',
    {
      allOf: [
        { type: 'object', properties: { ok: { type: 'boolean' } } },
        { type: 'object', properties: { count: { type: 'integer' } } },
      ],
    },
    null,
  ],
  [
    'allOf-conflict',
    {
      allOf: [
        { type: 'object', properties: { ok: { type: 'boolean' } } },
        { type: 'object', properties: { ok: { type: 'string' } } },
      ],
    },
    'OPENAPI_UNSUPPORTED_COMPOSITION',
  ],
  [
    'oneOf',
    {
      oneOf: [
        { type: 'object', properties: { a: { type: 'string' } } },
        { type: 'object', properties: { b: { type: 'number' } } },
      ],
    },
    'OPENAPI_UNSUPPORTED_COMPOSITION',
  ],
  [
    'anyOf',
    { anyOf: [{ type: 'string' }, { type: 'number' }] },
    'OPENAPI_UNSUPPORTED_COMPOSITION',
  ],
  [
    'not',
    { type: 'object', not: { required: ['bad'] } },
    'OPENAPI_UNSUPPORTED_KEYWORD',
  ],
  [
    'maps',
    { type: 'object', additionalProperties: { type: 'string' } },
    'OPENAPI_UNSUPPORTED_KEYWORD',
  ],
]) {
  const d = specDocument();
  operation(d).responses['200'].content['application/json'].schema = schema;
  add(
    specCase(
      `IA-026-${composition}`,
      `Conservative composition ${composition}`,
      {
        document: d,
        mode: 'dry',
        traffic: { api: 0 },
        config: { dryRun: true },
        verify: (c) => {
          if (code)
            c.assert.truth(
              `required ${code}`,
              codes(c).includes(code),
              SOURCE.openapi,
            );
          else
            c.assert.truth(
              'allOf plain fields merged',
              contracts(c)[0]?.response?.fields?.some(
                (f) => f.path === 'count',
              ),
              SOURCE.openapi,
            );
        },
      },
    ),
  );
}

for (const [type, scheme] of [
  ['apiKey', { type: 'apiKey', in: 'header', name: 'X-Key' }],
  ['http', { type: 'http', scheme: 'bearer' }],
  [
    'oauth2',
    {
      type: 'oauth2',
      flows: {
        clientCredentials: {
          tokenUrl: `${ORIGINS.token}/token`,
          scopes: { read: 'Read' },
        },
      },
    },
  ],
  [
    'openIdConnect',
    { type: 'openIdConnect', openIdConnectUrl: `${ORIGINS.token}/openid` },
  ],
  ['mutualTLS', { type: 'mutualTLS' }],
]) {
  const d = specDocument();
  d.components = { securitySchemes: { auth: scheme } };
  d.security = [{ auth: type === 'oauth2' ? ['read'] : [] }];
  add(
    specCase(`IA-025-security-${type}`, `Security ${type}`, {
      document: d,
      mode: 'dry',
      // No credential is configured, so the declared requirement cannot be satisfied.
      blockedPlan: true,
      traffic: { api: 0 },
      config: { dryRun: true, openapiOutput: { enabled: true } },
      verify: (c) => {
        c.assert.equal(
          'operation is not run for unsatisfied security',
          c.plans.map((p) => p.notRun),
          [{ reason: 'security-unsatisfied', schemes: ['auth'] }],
          SOURCE.openapi,
        );
        c.assert.equal(
          'scheme type retained',
          contracts(c)[0]?.security?.alternatives?.[0]?.[0]?.type,
          type,
          SOURCE.openapi,
        );
        if (['oauth2', 'openIdConnect', 'mutualTLS'].includes(type))
          c.assert.truth(
            'unsupported scheme unresolved',
            c.artifacts['openapi/unresolved.json']?.entries?.length > 0,
            SOURCE.openapi,
          );
      },
    }),
  );
}

for (const [type, scheme, auth] of [
  [
    'apiKey',
    { type: 'apiKey', in: 'header', name: 'X-Key' },
    { headers: { 'X-Key': 'independent-api-key' }, query: {} },
  ],
  [
    'http',
    { type: 'http', scheme: 'bearer' },
    { type: 'bearer', token: 'independent-bearer-token' },
  ],
]) {
  const d = specDocument();
  d.components = { securitySchemes: { auth: scheme } };
  d.security = [{ auth: [] }];
  add(
    specCase(
      `IA-025-satisfied-${type}`,
      `Configured credential satisfies ${type} security`,
      {
        document: d,
        config: { auth },
        verify: (c) =>
          c.assert.equal(
            'request carries the configured credential',
            c.traffic.find((e) => e.destination === 'api')?.headers[
              type === 'http' ? 'authorization' : 'x-key'
            ],
            type === 'http'
              ? 'Bearer independent-bearer-token'
              : 'independent-api-key',
            SOURCE.openapi,
          ),
      },
    ),
  );
}

for (const mode of ['local', 'nested', 'missing', 'circular', 'anchor']) {
  const d = specDocument();
  d.components = {
    schemas: {
      Result: { type: 'object', properties: { ok: { type: 'boolean' } } },
    },
  };
  operation(d).responses['200'].content['application/json'].schema = {
    $ref:
      mode === 'missing'
        ? '#/components/schemas/Absent'
        : mode === 'anchor'
          ? '#Result'
          : '#/components/schemas/Result',
  };
  if (mode === 'nested')
    ((d.components.schemas.Result = { $ref: '#/components/schemas/Nested' }),
      (d.components.schemas.Nested = {
        type: 'object',
        properties: { ok: { type: 'boolean' } },
      }));
  if (mode === 'circular')
    d.components.schemas.Result = {
      type: 'object',
      properties: { child: { $ref: '#/components/schemas/Result' } },
    };
  add(
    specCase(`IA-028-${mode}`, `Reference ${mode}`, {
      document: d,
      mode: 'dry',
      traffic: { api: 0 },
      config: { dryRun: true },
      verify: (c) => {
        const required = {
          missing: [
            'OPENAPI_MISSING_REFERENCE',
            'OPENAPI_UNRESOLVED_REFERENCE',
          ],
          circular: ['OPENAPI_CIRCULAR_REFERENCE'],
          anchor: ['OPENAPI_UNSUPPORTED_REFERENCE'],
        }[mode];
        if (required)
          c.assert.truth(
            'reference diagnostic',
            required.some((code) => codes(c).includes(code)),
            SOURCE.openapi,
          );
        else
          c.assert.truth(
            'reference provenance retained',
            JSON.stringify(contracts(c)).includes('x-source-ref') ||
              JSON.stringify(c.artifacts['evidence-ledger.json']).includes(
                'openapi:refs',
              ),
            SOURCE.openapi,
          );
      },
    }),
  );
}

for (const mode of ['same-location', 'none', 'allow-list', 'blocked-sibling'])
  add({
    id: `IA-029-${mode}`,
    name: `Reference acquisition ${mode}`,
    source: SOURCE.openapi,
    mode: 'dry',
    traffic: {
      docs:
        mode === 'same-location'
          ? ['GET /spec/root.json', 'GET /spec/field.json']
          : ['GET /spec/root.json'],
      api: 0,
      allowed: mode === 'allow-list' ? ['GET /field.json'] : 0,
    },
    prepare: async (c) => {
      const d = specDocument();
      operation(d).responses['200'].content['application/json'].schema = {
        $ref:
          mode === 'allow-list'
            ? `${ORIGINS.allowed}/field.json`
            : mode === 'blocked-sibling'
              ? '/other/field.json'
              : 'field.json',
      };
      c.handlers.docs = (e, u) => ({
        body:
          u.pathname === '/spec/root.json'
            ? d
            : { type: 'object', properties: { ok: { type: 'boolean' } } },
      });
      c.handlers.allowed = () => ({
        body: { type: 'object', properties: { ok: { type: 'boolean' } } },
      });
      return {
        dryRun: true,
        sources: [
          {
            id: 'spec',
            kind: 'openapi/document',
            location: `${ORIGINS.docs}/spec/root.json`,
            openapi: {
              references: {
                external: mode === 'blocked-sibling' ? 'same-location' : mode,
                ...(mode === 'allow-list' ? { allow: [ORIGINS.allowed] } : {}),
              },
            },
          },
        ],
      };
    },
    verify: (c) =>
      c.assert.truth(
        'operation remains represented',
        c.plans?.length > 0,
        SOURCE.openapi,
      ),
  });

const patterns = {
  swagger: `<script>SwaggerUIBundle({url:'${ORIGINS.docs}/docs/spec.json'})</script>`,
  urls: `<script>SwaggerUIBundle({urls:[{name:'one',url:'${ORIGINS.docs}/docs/spec.json'},{name:'two',url:'${ORIGINS.docs}/docs/spec2.json'}]})</script>`,
  embedded: `<script>SwaggerUIBundle({spec:${JSON.stringify(specDocument())}})</script>`,
  config: `<script>SwaggerUIBundle({configUrl:'${ORIGINS.docs}/docs/config.json'})</script>`,
  initializer: '<script src="/docs/swagger-initializer.js"></script>',
  redoc: `<redoc spec-url='${ORIGINS.docs}/docs/spec.json'></redoc>`,
  'redoc-init': `<script>Redoc.init('${ORIGINS.docs}/docs/spec.json',{},document.body)</script>`,
  'redoc-object': `<script>Redoc.init(${JSON.stringify(specDocument())},{},document.body)</script>`,
  dynamic: '<script>SwaggerUIBundle({url: window.IA_COMPUTED_URL})</script>',
  blocked: `<script>SwaggerUIBundle({url:'${ORIGINS.forbidden}/spec.json'})</script>`,
};
for (const [name, html] of Object.entries(patterns)) {
  const empty = ['dynamic', 'blocked'].includes(name);
  const paths = ['GET /docs/page'];
  if (!empty && !['embedded', 'redoc-object'].includes(name))
    paths.push('GET /docs/spec.json');
  if (name === 'urls') paths.push('GET /docs/spec2.json');
  if (name === 'config') paths.push('GET /docs/config.json');
  if (name === 'initializer') paths.push('GET /docs/swagger-initializer.js');
  add({
    id: `${name.startsWith('redoc') ? 'IA-033' : empty ? 'IA-034' : 'IA-032'}-${name}`,
    name: `Discovery ${name}`,
    source: SOURCE.openapi,
    mode: empty ? 'live' : 'dry',
    traffic: { docs: paths, api: 0 },
    prepare: async (c) => {
      c.handlers.docs = (e, u) => ({
        body: u.pathname.endsWith('/page')
          ? `<html><body>${html}</body></html>`
          : u.pathname.endsWith('config.json')
            ? { url: `${ORIGINS.docs}/docs/spec.json` }
            : u.pathname.endsWith('.js')
              ? `SwaggerUIBundle({url:'${ORIGINS.docs}/docs/spec.json'})`
              : specDocument(),
      });
      return {
        dryRun: true,
        sources: [
          {
            id: 'docs',
            kind: 'documentation/html',
            location: `${ORIGINS.docs}/docs/`,
            pages: ['page'],
          },
        ],
      };
    },
    verify: (c) => {
      if (empty)
        c.assert.truth(
          'discovery diagnostic',
          codes(c).includes(
            name === 'dynamic'
              ? 'OPENAPI_DISCOVERY_UNRESOLVED'
              : 'OPENAPI_DISCOVERY_BLOCKED',
          ),
          SOURCE.openapi,
        );
      else
        c.assert.equal(
          'one merged discovered operation',
          c.plans?.length,
          1,
          SOURCE.openapi,
        );
    },
  });
}
