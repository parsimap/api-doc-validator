// S7: OpenAPI-only projects, reference policy, and the candidate OpenAPI output.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import YAML from 'yaml';
import { strictEndpoint, widgetsBody, widgetsOperation, ACCEPTANCE, QUIET_REQUESTS } from '../lib/fixtures.mjs';
import { widgetsSpec, toYaml } from '../lib/openapi.mjs';
import { redirect, text } from '../lib/world.mjs';
import { operationOutputs } from '../lib/outputs.mjs';
import { allCodes, codeList } from '../lib/codes.mjs';

const require = createRequire(import.meta.url);
const params = widgetsOperation().params.filter((param) => param.name !== 'key');

function strictApi(w, ctx, apiPath = '/api/widgets') {
  w.api.route(`GET ${apiPath}`, strictEndpoint({ params, credential: (url) => url.searchParams.get('key') === ctx.secret, body: widgetsBody }));
}

function specConfig(w, location, openapi) {
  return {
    apiBaseUrl: `${w.api.origin}/`,
    request: QUIET_REQUESTS,
    auth: { query: { key: '${API_KEY}' } },
    acceptance: ACCEPTANCE,
    sources: [{ id: 'spec', kind: 'openapi/document', location, revision: '2026.1', ...(openapi ? { openapi } : {}) }],
  };
}

function happyVerify(expectedPath) {
  return async (result, v) => {
    v.equal('exit code', result.code, 0);
    const [op] = await operationOutputs(result);
    v.equal('operation identity', op?.operationId, `operation:get:${expectedPath}`, 'README#openapi-specifications (pathPrefix servers)');
    const limit = op?.planning?.contract?.parameters?.find((parameter) => parameter.name === 'limit');
    v.equal('limit bounds mapped', [limit?.minimum ?? limit?.min, limit?.maximum ?? limit?.max], [1, 5], 'docs/phase-1-3-test-contract-matrix.md P3-02 (numeric bounds)');
    const color = op?.planning?.contract?.parameters?.find((parameter) => parameter.name === 'color');
    v.equal('color enum and requiredness mapped', [color?.enum ?? color?.allowedValues, color?.required], [['red', 'blue'], true], 'P3-02');
    const rules = [...new Set(op?.plan?.cases?.map((planCase) => planCase.rule))].sort();
    v.includes('boundary probes planned from the specification', rules, 'documented-boundary', 'README#generic-probes');
    v.equal('every execution passes against the strict API', [...new Set(op?.report?.executions?.map((execution) => execution.result?.overall))], ['pass']);
    v.observe('probe rules', rules);
  };
}

export default [
  {
    id: 'S7-30-yaml',
    title: 'an OpenAPI 3.0 YAML file alone drives planning and execution',
    spec: ['README#openapi-specifications', 'P3-02'],
    async setup(w, ctx) {
      strictApi(w, ctx);
      return { config: specConfig(w, './openapi.yaml'), envFile: { API_KEY: ctx.secret }, files: { 'openapi.yaml': toYaml(widgetsSpec({ server: `${w.api.origin}/` })) } };
    },
    verify: happyVerify('/api/widgets'),
  },
  {
    id: 'S7-31-json-server-prefix',
    title: 'an OpenAPI 3.1 JSON with a /api server prefixes operation paths',
    spec: ['README#openapi-specifications (pathPrefix: servers is the default)'],
    async setup(w, ctx) {
      strictApi(w, ctx);
      return { config: specConfig(w, './openapi.json'), envFile: { API_KEY: ctx.secret }, files: { 'openapi.json': widgetsSpec({ version: '3.1.0', server: `${w.api.origin}/api`, path: '/widgets' }) } };
    },
    verify: happyVerify('/api/widgets'),
  },
  {
    id: 'S7-path-prefix-none',
    title: 'openapi.pathPrefix none keeps specification paths',
    spec: ['README#openapi-specifications (pathPrefix none)'],
    async setup(w, ctx) {
      strictApi(w, ctx, '/widgets');
      return { config: specConfig(w, './openapi.json', { pathPrefix: 'none' }), envFile: { API_KEY: ctx.secret }, files: { 'openapi.json': widgetsSpec({ version: '3.1.0', server: `${w.api.origin}/api`, path: '/widgets' }) } };
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      v.equal('operation identity keeps the spec path', op?.operationId, 'operation:get:/widgets', 'README#openapi-specifications');
    },
  },
  {
    id: 'S7-ref-same-location',
    title: 'external $ref files beside the specification are resolved',
    spec: ['README#openapi-specifications (references.external same-location default)'],
    async setup(w, ctx) {
      strictApi(w, ctx);
      const spec = widgetsSpec({ server: `${w.api.origin}/`, itemSchema: { $ref: './schemas/widget.yaml' } });
      return {
        config: specConfig(w, './openapi.yaml'),
        envFile: { API_KEY: ctx.secret },
        files: { 'openapi.yaml': toYaml(spec), 'schemas/widget.yaml': toYaml({ type: 'object', required: ['id', 'name'], properties: { id: { type: 'integer' }, name: { type: 'string' } } }) },
      };
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const fields = (op?.planning?.contract?.response?.fields ?? []).map((field) => field.path);
      v.includes('items[].name from the external file is a documented response field', fields, 'items[].name', 'README#openapi-specifications');
      const codes = await codeList(result);
      v.equal('no reference diagnostics', codes.filter((code) => /REFERENCE/.test(code)), []);
    },
  },
  {
    id: 'S7-ref-blocked',
    title: 'a remote specification referencing another origin is refused without contacting it',
    spec: ['README#openapi-specifications: same-location loads external $ref targets only under the URL directory (same origin)', 'P3-05'],
    async setup(w, ctx) {
      strictApi(w, ctx);
      const spec = widgetsSpec({ server: `${w.api.origin}/`, itemSchema: { $ref: `${w.hostile.origin}/schemas/widget.yaml` } });
      w.docs.route('GET /specs/openapi.yaml', ({ response }) => text(response, 200, toYaml(spec), 'application/yaml'));
      return { config: specConfig(w, `${w.docs.origin}/specs/openapi.yaml`), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.includes('OPENAPI_EXTERNAL_REFERENCE_BLOCKED reported', await codeList(result), 'OPENAPI_EXTERNAL_REFERENCE_BLOCKED', 'P3-05');
    },
  },
  {
    id: 'S7-ref-limit',
    title: 'references.maxDocuments bounds how many documents are read',
    spec: ['README#openapi-specifications (references.maxDocuments)'],
    async setup(w, ctx) {
      strictApi(w, ctx);
      const spec = widgetsSpec({ server: `${w.api.origin}/`, itemSchema: { $ref: './schemas/widget.yaml' } });
      spec.paths['/api/widgets'].get.responses[200].content['application/json'].schema.properties.meta = { $ref: './schemas/meta.yaml' };
      return {
        config: specConfig(w, './openapi.yaml', { references: { external: 'same-location', maxDocuments: 2 } }),
        envFile: { API_KEY: ctx.secret },
        files: {
          'openapi.yaml': toYaml(spec),
          'schemas/widget.yaml': toYaml({ type: 'object', properties: { id: { type: 'integer' } } }),
          'schemas/meta.yaml': toYaml({ type: 'object', properties: { total: { type: 'integer' } } }),
        },
      };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.includes('OPENAPI_REFERENCE_LIMIT_REACHED reported', await codeList(result), 'OPENAPI_REFERENCE_LIMIT_REACHED', 'README#openapi-specifications');
    },
  },
  {
    id: 'S7-remote-redirect',
    title: 'a remote specification that redirects to another origin is not followed',
    spec: ['README#openapi-specifications: a remote specification may redirect only within its own origin'],
    async setup(w, ctx) {
      strictApi(w, ctx);
      w.docs.route('GET /specs/openapi.yaml', ({ response }) => redirect(response, 302, `${w.hostile.origin}/specs/openapi.yaml`));
      return { config: specConfig(w, `${w.docs.origin}/specs/openapi.yaml`), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      v.observe('exit code and codes', { code: result.code, codes: await codeList(result).catch(() => []), stderr: result.stderr.slice(0, 400) });
      // C4 is the oracle: the hostile origin must receive nothing.
    },
  },
  {
    id: 'S7-candidate-output',
    title: '--openapi-output writes a valid OpenAPI 3.1 candidate with provenance',
    spec: ['README#output: openapi/generated.yaml, provenance.json, unresolved.json'],
    async setup(w, ctx) {
      strictApi(w, ctx);
      return { config: specConfig(w, './openapi.yaml'), envFile: { API_KEY: ctx.secret }, args: ['--openapi-output'], files: { 'openapi.yaml': toYaml(widgetsSpec({ server: `${w.api.origin}/` })) } };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      const file = path.join(result.outDir, 'openapi', 'generated.yaml');
      const raw = await fs.readFile(file, 'utf8').catch(() => null);
      if (!v.check('openapi/generated.yaml exists', raw !== null)) return;
      const document = YAML.parse(raw);
      v.match('labelled a candidate', raw.slice(0, 400) + JSON.stringify(document.info), /candidate/i, 'README#output');
      const { Validator } = require('@seriousme/openapi-schema-validator');
      const validator = new Validator();
      const validation = await validator.validate(document);
      v.check('generated.yaml is a valid OpenAPI document', validation.valid, { actual: validation.errors, spec: 'README#output' });
      v.equal('openapi version', document.openapi?.startsWith('3.1'), true);
      const provenance = await result.json('openapi/provenance.json');
      const pointers = JSON.stringify(provenance ?? {});
      v.match('provenance covers the operation', pointers, /paths\/~1api~1widgets\/get/, 'README#output');
      const limit = document.paths?.['/api/widgets']?.get?.parameters?.find((parameter) => parameter.name === 'limit');
      v.equal('limit bounds survive projection', [limit?.schema?.minimum, limit?.schema?.maximum], [1, 5]);
    },
  },
  {
    id: 'S7-known-limitations',
    title: 'oauth2 flows and parameter string constraints are reported, not silently dropped',
    spec: ['docs/phase-3-migration.md Known limitations', 'P3-13'],
    async setup(w, ctx) {
      strictApi(w, ctx);
      const spec = widgetsSpec({
        server: `${w.api.origin}/`,
        extraParameters: [{ name: 'q', in: 'query', required: false, schema: { type: 'string', minLength: 3, pattern: '^[a-z]+$' } }],
        security: { oauth: { type: 'oauth2', flows: { clientCredentials: { tokenUrl: 'https://auth.example.test/token', scopes: { read: 'Read' } } } } },
      });
      return { config: specConfig(w, './openapi.yaml'), envFile: { API_KEY: ctx.secret }, args: ['--openapi-output', '--dry-run'], files: { 'openapi.yaml': toYaml(spec) } };
    },
    async verify(result, v) {
      v.includes('OPENAPI_PARAMETER_CONSTRAINT_NOT_IMPORTED reported', await codeList(result), 'OPENAPI_PARAMETER_CONSTRAINT_NOT_IMPORTED', 'P3-13');
      const unresolved = JSON.stringify(await result.json('openapi/unresolved.json') ?? {});
      v.match('the oauth2 scheme is listed as unresolved', unresolved, /oauth/i, 'P3-13');
    },
  },
];
