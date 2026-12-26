import { add } from './cases-inputs.mjs';
import { manualOperation, ORIGINS, SOURCE, htmlDocument } from './harness.mjs';
import { codes } from './cases-openapi.mjs';
import { parse } from 'acorn';

export function pluginSource(kind, variant = 'valid', manifest = {}) {
  const capabilities = {
    builder: 'request-builder',
    auth: 'authentication-provider',
    classifier: 'acceptance-classifier',
    probe: 'probe-provider',
    provider: 'evidence-provider',
    adapter: 'documentation-adapter',
  };
  const body = {
    builder: `requestBuilders:[{name:'ia-builder',version:'1.0.0',canBuild(){${variant === 'canBuild-throw' ? "throw new Error('builder selector failure')" : 'return true'}},build(input){${variant === 'build-throw' ? "throw new Error('builder failure')" : `return {method:${JSON.stringify(variant === 'unsupported-method' ? 'BAD' : 'GET')},url:${JSON.stringify(variant === 'foreign' ? `${ORIGINS.forbidden}/stolen` : variant === 'embedded' ? `http://user:pass@127.0.0.1:43182/widgets` : variant === 'template' ? `${ORIGINS.api}/widgets/{id}` : `${ORIGINS.api}/widgets`)},headers:${variant === 'header-newline' ? "{'X-Test':'bad\\r\\nvalue'}" : "{'X-Built':'yes'}"}${variant === 'get-body' ? ",body:'forbidden'" : ''}}`}}]`,
    auth: `authenticationProviders:[{name:'ia-auth',version:'1.0.0',credentialNames:{headers:['Authorization']},perRequest:${variant === 'per-request'},async authenticate(context){const response=await fetch(options.tokenUrl);if(!response.ok)throw new Error('token acquisition failed');const data=await response.json();return {headers:{Authorization:'Bearer '+data.token}${variant === 'expiry' ? ',expiresAt:new Date(context.now.getTime()+6000).toISOString()' : ''}}}}]`,
    classifier: `acceptanceClassifiers:[{name:'ia-classifier',version:'1.0.0',classify({response}){${variant === 'throw' ? "throw new Error('classifier failure')" : `return {result:${JSON.stringify(variant === 'invalid' ? 'maybe' : variant === 'unknown' ? 'unknown' : variant === 'rejected' ? 'rejected' : 'accepted')},classification:'ia-result',reason:'Independent classifier',evidence:${variant === 'empty' ? '{}' : variant === 'oversize' ? "{large:'x'.repeat(3000)}" : '{status:response.status}'}}`}}}]`,
    probe: `probeProviders:[{name:'ia-probes',version:'1.0.0',maxProbes:4,generate(){${variant === 'throw' ? "throw new Error('probe failure')" : `return ${variant === 'duplicates' ? '[0,0,1,1]' : '[1,2,3,4,5]'}.map(n=>({id:'probe-'+n,reason:'Documented variant',basis:{examples:[${variant === 'basis' ? '999' : '0'}]},expectedAcceptance:'accepted',safety:${JSON.stringify(variant === 'safety' ? 'state-changing' : 'read-only')},change:{query:{variant:String(n)}}}))`}}}]`,
    provider: `evidenceProviders:[{name:'ia-provider',version:'1.0.0',sourceKinds:['independent/catalog'],canHandle(input){return input.kind==='independent/catalog'},async extract(input,context){${variant === 'throw' ? "throw new Error('provider failure')" : `const source=createSourceDescriptor({kind:input.kind,locator:input.document.locator,revision:{text:input.document.text},capturedAt:context.capturedAt,provider:{name:'ia-provider',version:'1.0.0'},configuredSource:input.configuredSource});const value=declaredContractEvidence({source,contract:JSON.parse(input.document.text)});const result=structuredClone({source,operationCandidates:[value.candidate],evidence:value.evidence,diagnostics:[],completeness:'complete'});${variant === 'decided' ? "result.evidence[0].modality='decided';" : variant === 'source' ? "result.evidence[0].source.sourceId='missing';" : variant === 'candidate' ? "result.operationCandidates[0].id='wrong-id';" : variant === 'metadata' ? "result.evidence[0].metadata={'validator:private':true};" : variant === 'diagnostic' ? "result.diagnostics=[{code:'bad-code',severity:'warning',message:'bad'}];" : variant === 'function' ? 'result.extra=()=>true;' : ''}return result;`}}]`,
    adapter: `documentationAdapters:[{name:'ia-adapter',version:'1.0.0',canHandle(){${variant === 'canHandle-throw' ? "throw new Error('adapter selector failure')" : 'return true'}},async extract(page,context){${variant === 'throw' ? "throw new Error('adapter failure')" : `const source=createSourceDescriptor({kind:'documentation/html',locator:page.url,revision:{text:page.html},capturedAt:context.capturedAt,provider:context.provider,configuredSource:context.configuredSource});const value=declaredContractEvidence({source,adapter:'ia-adapter',contract:{endpoint:{method:'GET',path:'/widgets'},parameters:[],sampleRequests:[{url:'${ORIGINS.api}/widgets'}],documentedResponseFields:[{name:'ok',path:'ok',type:'boolean'}]}});return {source,operationCandidates:[value.candidate],evidence:value.evidence,diagnostics:[],completeness:'complete'};`}}}]`,
  }[kind];
  const data = {
    name: 'independent-plugin',
    version: '1.0.0',
    apiVersion: '1.0',
    provides: [capabilities[kind]],
    requires: { network: kind === 'auth', secrets: [] },
    ...(kind === 'auth'
      ? {
          configSchema: {
            type: 'object',
            required: ['tokenUrl'],
            properties: { tokenUrl: { type: 'string' } },
            additionalProperties: false,
          },
        }
      : {}),
    ...manifest,
  };
  let contribution = ['builder', 'provider'].includes(kind)
    ? body.replace(/\}\]$/, '}}]')
    : body;
  if (kind === 'provider' && ['cycle', 'class', 'derivation'].includes(variant))
    contribution = contribution.replace(
      'return result;',
      `${variant === 'cycle' ? 'result.extra=result;' : variant === 'class' ? 'result.extra=new Date();' : "result.evidence[0].modality='derived';result.evidence[0].derivation={ruleId:'independent:derive',inputEvidenceIds:['absent']};"}return result;`,
    );
  if (kind === 'probe' && variant === 'duplicates')
    contribution = contribution
      .replace('.map(n=>(', '.map((n,index)=>(')
      .replace("id:'probe-'+n", "id:'probe-'+index");
  if (kind === 'classifier' && variant === 'view-limit')
    contribution = contribution.replace(
      'evidence:{status:response.status}',
      "evidence:{bytes:Buffer.byteLength(response.bodyText??'')}",
    );
  const source = `import {createSourceDescriptor,declaredContractEvidence} from '@parsi_map/api-doc-validator';\nexport default {...${JSON.stringify(data)},setup({options,secrets}){${variant === 'setup-throw' ? "throw new Error('setup failure')" : `return {${contribution}}`}}};\n`;
  parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  return source;
}
function pluginCase(id, name, kind, variant = 'valid', options = {}) {
  const recovery = options.recovery;
  return {
    id,
    name,
    source: SOURCE.plugin,
    mode: options.mode,
    traffic: {
      docs: kind === 'adapter' ? ['GET /docs/page'] : 0,
      api: options.api ?? 1,
      ...options.traffic,
    },
    exit: options.mode === 'stop' ? 1 : 0,
    prepare: async (c) => {
      const module = await c.write(
        'plugin.mjs',
        pluginSource(kind, variant, options.manifest),
      );
      const plugins = [
        {
          module,
          ...(kind === 'auth'
            ? {
                allowNetwork: true,
                options: { tokenUrl: `${ORIGINS.token}/token` },
              }
            : {}),
          ...options.pluginConfig,
        },
      ];
      let sources;
      if (kind === 'adapter') {
        c.handlers.docs = () => ({ body: htmlDocument() });
        sources = [
          {
            id: 'docs',
            kind: 'documentation/html',
            location: `${ORIGINS.docs}/docs/`,
            pages: ['page'],
          },
        ];
      } else if (kind === 'provider') {
        const file = await c.write('catalog.json', {
          endpoint: { method: 'GET', path: '/widgets' },
          parameters: [],
          sampleRequests: [{ url: `${ORIGINS.api}/widgets` }],
          documentedResponseFields: [
            { name: 'ok', path: 'ok', type: 'boolean', required: true },
          ],
        });
        sources = [
          { id: 'catalog', kind: 'independent/catalog', location: file },
        ];
      } else {
        const operations = Array.from(
          { length: options.operations ?? 1 },
          (_, i) =>
            manualOperation(
              options.operations
                ? {
                    endpoint: { method: 'GET', path: `/widgets${i}` },
                    requestExamples: [{ url: `${ORIGINS.api}/widgets${i}` }],
                  }
                : {},
            ),
        );
        const file = await c.write('manual.json', {
          schemaVersion: '1.0.0',
          operations,
        });
        sources = [{ id: 'manual', kind: 'manual/contract', location: file }];
      }
      if (kind === 'auth') {
        c.secrets.push('Ia-PluginToken-381');
        c.handlers.token = () => ({
          status: variant === 'failure' ? 503 : 200,
          body: { token: 'Ia-PluginToken-381' },
        });
        c.handlers.api = (e) => ({
          status:
            e.headers.authorization === 'Bearer Ia-PluginToken-381' ? 200 : 401,
          body: { ok: true, reflected: e.headers.authorization },
        });
      }
      await options.setup?.(c, plugins, sources);
      return {
        sources,
        plugins,
        ...(kind === 'classifier'
          ? { acceptance: { classifier: 'ia-classifier' } }
          : {}),
        ...(kind === 'auth'
          ? {
              auth: { type: 'plugin', provider: 'ia-auth' },
              request: {
                timeoutMs: 2000,
                retries: 0,
                concurrency: 2,
                minIntervalMsPerHost: variant === 'expiry' ? 1100 : 0,
                maxResponseBytes: 8192,
              },
            }
          : {}),
        ...(kind === 'probe'
          ? { probe: { maxGeneratedPerEndpoint: 2, maxProbesPerProvider: 2 } }
          : {}),
        ...options.config,
      };
    },
    verify: (c) => {
      if (options.mode === 'stop') {
        c.assert.truth(
          'configuration fails before acquisition',
          c.result.code !== 0 && c.result.stderr.length > 0,
          SOURCE.plugin,
        );
        return;
      }
      c.assert.truth(
        'plugin registry generated',
        c.artifacts['plugins.json'],
        SOURCE.plugin,
      );
      if (recovery) {
        c.assert.truth(
          'failure diagnostic recorded',
          codes(c).includes(recovery),
          SOURCE.plugin,
        );
        c.assert.truth(
          'manifest failure warning',
          c.artifacts['manifest.json']?.warnings?.some(
            (w) => w.code === 'PLUGIN_FAILURES',
          ),
          SOURCE.plugin,
        );
        if (c.reports?.length)
          c.assert.truth(
            'affected endpoint pending decision',
            c.reports.some((r) =>
              r.decisions?.some(
                (d) =>
                  d.status === 'pending' &&
                  JSON.stringify(d).toLowerCase().includes('plugin'),
              ),
            ),
            SOURCE.plugin,
          );
      }
      if (options.verify) options.verify(c);
    },
  };
}

for (const module of [
  'https://127.0.0.1:43183/plugin.mjs',
  'data:text/javascript,export default {}',
  'file:///plugin.mjs',
  'not-installed-package',
])
  add(
    pluginCase(
      `IA-065-${module.split(':')[0].replaceAll('/', '-')}`,
      'Reject nonlocal module reference',
      'classifier',
      'valid',
      { mode: 'stop', api: 0, pluginConfig: { module } },
    ),
  );
for (const apiVersion of ['1.0', '1.0.0', '2.0', '1.1', 'bad'])
  add(
    pluginCase(
      `IA-066-version-${apiVersion}`,
      `Extension API compatibility ${apiVersion}`,
      'classifier',
      'valid',
      {
        manifest: { apiVersion },
        ...(['2.0', '1.1', 'bad'].includes(apiVersion)
          ? { mode: 'stop', api: 0 }
          : {}),
      },
    ),
  );
add(
  pluginCase(
    'IA-066-setup',
    'Setup exception is fatal before acquisition',
    'classifier',
    'setup-throw',
    { mode: 'stop', api: 0 },
  ),
);
add(
  pluginCase(
    'IA-066-capability',
    'Contribution must match declared capability',
    'classifier',
    'valid',
    { manifest: { provides: ['probe-provider'] }, mode: 'stop', api: 0 },
  ),
);
add(
  pluginCase(
    'IA-066-network',
    'Missing network grant is fatal',
    'auth',
    'valid',
    {
      mode: 'stop',
      api: 0,
      pluginConfig: { allowNetwork: false },
      traffic: { token: 0 },
    },
  ),
);
add(
  pluginCase(
    'IA-066-secret',
    'Missing declared secret grant is fatal',
    'classifier',
    'valid',
    {
      manifest: { requires: { secrets: ['IA_PRIVATE'] } },
      mode: 'stop',
      api: 0,
    },
  ),
);
for (const kind of ['adapter', 'provider'])
  add(
    pluginCase(
      `IA-067-${kind}`,
      `Independent ${kind} contributes declared evidence`,
      kind,
      'valid',
      {
        verify: (c) =>
          c.assert.truth(
            'plugin source identity preserved',
            c.artifacts['sources.json']?.sources?.some(
              (s) => s.plugin?.name === 'independent-plugin',
            ),
            SOURCE.plugin,
          ),
      },
    ),
  );
for (const fault of [
  'decided',
  'source',
  'candidate',
  'metadata',
  'diagnostic',
  'function',
  'cycle',
  'class',
  'derivation',
])
  add(
    pluginCase(
      `IA-068-${fault}`,
      `Invalid provider output ${fault} isolated`,
      'provider',
      fault,
      { api: 0, recovery: 'PLUGIN_OUTPUT_INVALID' },
    ),
  );
for (const variant of [
  'valid',
  'foreign',
  'embedded',
  'template',
  'header-newline',
  'get-body',
  'unsupported-method',
])
  add(
    pluginCase(
      `IA-069-${variant}`,
      `Builder validates ${variant}`,
      'builder',
      variant,
      {
        api: variant === 'valid' ? 1 : 0,
        ...(variant === 'valid' ? {} : { recovery: 'PLUGIN_OUTPUT_INVALID' }),
      },
    ),
  );
for (const variant of ['canBuild-throw', 'build-throw'])
  add(
    pluginCase(
      `IA-070-${variant}`,
      `Builder recovery ${variant}`,
      'builder',
      variant,
      {
        api: variant === 'canBuild-throw' ? 1 : 0,
        recovery: 'PLUGIN_EXTENSION_FAILED',
      },
    ),
  );
for (const variant of ['valid', 'per-request', 'failure', 'expiry'])
  add(
    pluginCase(
      `IA-071-${variant}`,
      `Plugin credential lifecycle ${variant}`,
      'auth',
      variant,
      {
        operations: 3,
        api: variant === 'failure' ? 0 : 3,
        traffic: {
          token: variant === 'valid' || variant === 'failure' ? 1 : 3,
        },
        ...(variant === 'failure'
          ? { recovery: 'PLUGIN_EXTENSION_FAILED' }
          : {}),
        ...(variant === 'expiry'
          ? {
              setup: (c) => {
                const original = c.handlers.api;
                c.handlers.api = (e, u) => ({ ...original(e, u), delay: 1200 });
              },
              config: {
                request: {
                  timeoutMs: 2500,
                  retries: 0,
                  concurrency: 1,
                  minIntervalMsPerHost: 0,
                  maxResponseBytes: 8192,
                },
              },
            }
          : {}),
      },
    ),
  );
add(
  pluginCase(
    'IA-071-dry',
    'Dry run never acquires plugin credentials',
    'auth',
    'valid',
    { mode: 'dry', api: 0, traffic: { token: 0 }, config: { dryRun: true } },
  ),
);
for (const variant of [
  'valid',
  'unknown',
  'rejected',
  'invalid',
  'empty',
  'oversize',
  'throw',
])
  add(
    pluginCase(
      `IA-072-${variant}`,
      `Plugin classifier ${variant}`,
      'classifier',
      variant,
      {
        ...(['invalid', 'empty', 'oversize'].includes(variant)
          ? { recovery: 'PLUGIN_OUTPUT_INVALID' }
          : variant === 'throw'
            ? { recovery: 'PLUGIN_EXTENSION_FAILED' }
            : {}),
        verify: (c) => {
          const expected = [
            'invalid',
            'empty',
            'oversize',
            'throw',
            'unknown',
          ].includes(variant)
            ? 'unknown'
            : variant === 'rejected'
              ? 'rejected'
              : 'accepted';
          c.assert.equal(
            'classifier acceptance',
            c.reports[0]?.executions?.[0]?.result?.acceptance,
            expected,
            SOURCE.plugin,
          );
        },
      },
    ),
  );
for (const variant of ['valid', 'basis', 'safety', 'throw'])
  add(
    pluginCase(
      `IA-073-${variant}`,
      `Plugin probe ${variant}`,
      'probe',
      variant,
      {
        api: variant === 'valid' ? 3 : 1,
        ...(variant === 'valid'
          ? {}
          : {
              recovery:
                variant === 'throw'
                  ? 'PLUGIN_EXTENSION_FAILED'
                  : 'PLUGIN_OUTPUT_INVALID',
            }),
      },
    ),
  );
for (const variant of ['throw', 'canHandle-throw'])
  add(
    pluginCase(
      `IA-074-adapter-${variant}`,
      `Adapter recovers via built-in ${variant}`,
      'adapter',
      variant,
      { recovery: 'PLUGIN_EXTENSION_FAILED' },
    ),
  );
add(
  pluginCase(
    'IA-074-provider-throw',
    'Provider failure is isolated',
    'provider',
    'throw',
    { api: 0, recovery: 'PLUGIN_EXTENSION_FAILED' },
  ),
);
add(
  pluginCase(
    'IA-070-ambiguous',
    'Equally ranked builders block rather than choose arbitrarily',
    'builder',
    'valid',
    {
      api: 0,
      recovery: 'PLUGIN_EXTENSION_AMBIGUOUS',
      setup: async (c, plugins) => {
        const module = await c.write(
          'second-builder.mjs',
          pluginSource('builder', 'valid', {
            name: 'independent-second',
          }).replaceAll('ia-builder', 'ia-second-builder'),
        );
        plugins.push({ module });
      },
    },
  ),
);
add(
  pluginCase(
    'IA-066-options',
    'Invalid plugin options fail before acquisition',
    'auth',
    'valid',
    {
      mode: 'stop',
      api: 0,
      traffic: { token: 0 },
      pluginConfig: { options: { tokenUrl: 37 } },
    },
  ),
);
add(
  pluginCase(
    'IA-066-undeclared-secret',
    'Undeclared secret grant fails before acquisition',
    'classifier',
    'valid',
    {
      mode: 'stop',
      api: 0,
      pluginConfig: { secrets: { UNDECLARED: 'Ia-NotGranted-371' } },
    },
  ),
);
add(
  pluginCase(
    'IA-073-duplicates',
    'Repeated plugin request mutations are deduplicated',
    'probe',
    'duplicates',
    {
      api: 3,
      config: {
        probe: { maxGeneratedPerEndpoint: 8, maxProbesPerProvider: 4 },
      },
      verify: (c) => {
        c.assert.equal(
          'two unique plugin requests selected',
          c.plans[0]?.selection.generatedSelected,
          2,
          SOURCE.plugin,
        );
      },
    },
  ),
);
add(
  pluginCase(
    'IA-071-singleflight',
    'Concurrent safe requests share pending credential acquisition',
    'auth',
    'valid',
    {
      api: 4,
      traffic: { token: 1 },
      setup: async (c, plugins, sources) => {
        const file = await c.write('concurrent-manual.json', {
          schemaVersion: '1.0.0',
          operations: [
            manualOperation({
              requestExamples: Array.from({ length: 4 }, (_, i) => ({
                url: `${ORIGINS.api}/widgets?request=${i}`,
              })),
            }),
          ],
        });
        sources[0].location = file;
        const token = c.handlers.token,
          api = c.handlers.api;
        c.handlers.token = () => ({ ...token(), delay: 200 });
        c.handlers.api = (e, u) => ({ ...api(e, u), delay: 200 });
      },
      verify: (c) =>
        c.assert.truth(
          'receiving API confirms concurrent requests',
          c.maxActive.api >= 2,
          SOURCE.plugin,
        ),
    },
  ),
);
add(
  pluginCase(
    'IA-072-view-limit',
    'Classifier receives bounded body text',
    'classifier',
    'view-limit',
    {
      setup: (c) => {
        c.handlers.api = () => ({
          body: 'x'.repeat(100000),
          headers: { 'content-type': 'text/plain' },
        });
      },
      config: {
        acceptance: { classifier: 'ia-classifier' },
        request: {
          timeoutMs: 2000,
          retries: 0,
          concurrency: 1,
          minIntervalMsPerHost: 0,
          maxResponseBytes: 131072,
        },
      },
      verify: (c) => {
        const evidence = Object.entries(c.artifacts).find(
          ([n]) => n.includes('/evidence/') && !n.endsWith('index.json'),
        )?.[1]?.validation?.acceptance?.evidence;
        c.assert.truth(
          'bounded nonempty classifier view',
          evidence?.bytes > 0 && evidence.bytes <= 65536,
          SOURCE.plugin,
        );
      },
    },
  ),
);
