// S14: plugins — the Acme example end to end, recoverable failures, and fatal configuration errors.
import fs from 'node:fs/promises';
import path from 'node:path';
import { REPO_ROOT } from '../lib/harness.mjs';
import { html, json } from '../lib/world.mjs';
import { QUIET_REQUESTS } from '../lib/fixtures.mjs';
import { operationOutputs } from '../lib/outputs.mjs';
import { codeList } from '../lib/codes.mjs';

const PLUGINS = 'README#plugins';
const acmeSource = () => fs.readFile(path.join(REPO_ROOT, 'examples', 'plugins', 'acme', 'plugin.mjs'), 'utf8');

const acmePage = `<main><h1>Acme widgets</h1>
<article class="acme-operation" data-verb="GET" data-route="/v1/widgets"><h2>List widgets</h2>
<dl><dt data-name="locale" data-in="query" data-type="string" data-example="en-US">Response language</dt>
<dt data-name="size" data-in="query" data-type="integer" data-example="2" data-max="5">Page size</dt></dl>
<ul><li data-path="result.code" data-type="integer"></li><li data-path="items" data-type="array"></li></ul>
</article></main>`;

/** World + config for the Acme plugin; `token` controls the token endpoint, `mutate` edits plugin source. */
async function acmeWorld(w, ctx, { token = 'ok', mutate = (source) => source, pluginEntry = {}, config = {} } = {}) {
  w.docs.route('GET /docs/', ({ response }) => html(response, '<main><a href="/docs/acme">Acme</a></main>'));
  w.docs.route('GET /docs/acme', ({ response }) => html(response, acmePage));
  // The token endpoint is a third party; it lives on the docs listener so the API log only holds probe traffic.
  w.docs.route('POST /token', ({ response, body }) => {
    if (token !== 'ok') return json(response, 500, { error: 'unavailable' });
    const ok = JSON.parse(body || '{}').client_secret === ctx.secret;
    return ok ? json(response, 200, { access_token: ctx.special, expires_in: 300 }) : json(response, 401, { error: 'bad secret' });
  });
  w.api.route('GET /v1/widgets', ({ response, request }) => {
    if (request.headers.authorization !== `Bearer ${ctx.special}`) return json(response, 200, { result: { code: 401 } });
    if (request.headers['x-acme-api-version'] !== '2024-06') return json(response, 200, { result: { code: 400 } });
    return json(response, 200, { result: { code: 0 }, items: [{ id: 1 }] });
  });
  const pluginFile = ctx.file('plugins/acme/plugin.mjs');
  await fs.mkdir(path.dirname(pluginFile), { recursive: true });
  await fs.writeFile(pluginFile, mutate(await acmeSource()));
  return {
    config: {
      apiBaseUrl: `${w.api.origin}/`,
      request: QUIET_REQUESTS,
      sources: [{ id: 'docs', kind: 'documentation/html', location: `${w.docs.origin}/docs/`, pages: ['/docs/acme'] }],
      auth: { type: 'plugin', provider: 'acme-token' },
      acceptance: { classifier: 'acme-envelope' },
      plugins: [{ module: './plugins/acme/plugin.mjs', options: { tokenUrl: `${w.docs.origin}/token` }, allowNetwork: true, secrets: { ACME_CLIENT_SECRET: '${ACME_CLIENT_SECRET}' }, ...pluginEntry }],
      ...config,
    },
    envFile: { ACME_CLIENT_SECRET: ctx.secret },
    // The plugin source and copied files are inputs, not output; only the output package is leak-scanned.
  };
}

function fatalCase(id, title, options, pattern) {
  return {
    id,
    title,
    spec: [`${PLUGINS}: Problems stop the run before acquisition`],
    checks: { traffic: false },
    async setup(w, ctx) { return acmeWorld(w, ctx, options(w)); },
    async verify(result, v) {
      v.equal('exit code', result.code, 1, PLUGINS);
      v.equal('no documentation request', result.logs.docs.length, 0, `${PLUGINS}: before acquisition`);
      v.equal('no API request', result.logs.api.length, 0, PLUGINS);
      v.match('error message', `${result.stderr}${result.stdout}`, pattern, PLUGINS);
    },
  };
}

export default [
  {
    id: 'S14-acme-live',
    title: 'the Acme example plugin runs end to end: adapter, builder, token auth, classifier, probes',
    spec: [PLUGINS, 'examples/plugins/acme/README.md'],
    async setup(w, ctx) { return acmeWorld(w, ctx); },
    async verify(result, v, ctx) {
      v.equal('exit code', result.code, 0);
      const [op] = await operationOutputs(result);
      v.equal('the adapter discovered the operation', op?.operationId, 'operation:get:/v1/widgets', 'acme-docs');
      v.atLeast('API called', result.logs.api.length, 1);
      v.equal('every API request carries the acquired token and version header', result.logs.api.filter((entry) => entry.headers.authorization !== `Bearer ${ctx.special}` || entry.headers['x-acme-api-version'] !== '2024-06').length, 0, 'acme-token, acme-requests');
      v.check('locale probes from the probe provider ran', result.logs.api.some((entry) => entry.query.locale === 'fa-IR'), { actual: result.logs.api.map((entry) => entry.rawUrl), spec: 'acme-locales' });
      v.equal('no execution fails', (op?.report?.executions ?? []).filter((execution) => execution.result?.overall === 'fail').map((execution) => `${execution.id}: ${execution.result?.reason ?? ''}`), []);
      const plugins = await result.json('plugins.json');
      v.check('plugins.json lists the plugin', JSON.stringify(plugins ?? {}).includes('acme-validator-plugin'), { spec: 'README#output: plugins.json' });
      v.equal('no plugin failures', plugins?.diagnostics ?? [], [], PLUGINS);
    },
  },
  {
    id: 'S14-recoverable-token-failure',
    title: 'a failing token endpoint is isolated: run completes, failure recorded and surfaced for review',
    spec: [`${PLUGINS}: Recoverable failures are isolated`, 'docs/phase-4-migration.md exit criteria'],
    checks: { traffic: false },
    async setup(w, ctx) { return acmeWorld(w, ctx, { token: 'fail' }); },
    async verify(result, v) {
      v.equal('exit code', result.code, 0, PLUGINS);
      const plugins = await result.json('plugins.json');
      v.atLeast('plugins.json records the failure', (plugins?.diagnostics ?? []).length, 1, PLUGINS);
      const manifest = await result.json('manifest.json');
      v.includes('manifest warns PLUGIN_FAILURES', manifest?.warnings?.map((warning) => warning.code), 'PLUGIN_FAILURES', PLUGINS);
      const [op] = await operationOutputs(result);
      v.check('the affected endpoint has a pending plugin decision', JSON.stringify(op?.report?.decisions ?? []).match(/plugin|acme/i) !== null, { actual: op?.report?.decisions, spec: PLUGINS });
      v.equal('unauthenticated requests are not sent when the credential could not be acquired', result.logs.api.filter((entry) => !entry.headers.authorization).length, 0, 'README#safety: Unresolved credentials cause execution to be skipped');
    },
  },
  fatalCase('S14-api-version', 'an incompatible extension API version', () => ({ mutate: (source) => source.replace("apiVersion: '1.0'", "apiVersion: '9.0'") }), /apiVersion|9\.0|version/i),
  fatalCase('S14-missing-allow-network', 'a plugin requiring network without allowNetwork', () => ({ pluginEntry: { allowNetwork: undefined } }), /allowNetwork|network/i),
  fatalCase('S14-missing-secret-grant', 'a plugin requiring a secret that is not granted', () => ({ pluginEntry: { secrets: {} } }), /ACME_CLIENT_SECRET|secret/i),
  fatalCase('S14-url-module', 'a plugin module given as a URL is refused', () => ({ pluginEntry: { module: 'https://plugins.example.test/acme.mjs' } }), /module|URL|url/),
  fatalCase('S14-package-name', 'a plugin module given as a package name is refused', () => ({ pluginEntry: { module: 'acme-validator-plugin' } }), /module|path|package/i),
  {
    ...fatalCase('S14-name-collision', 'two plugins contributing the same extension names collide', () => ({}), /collision|duplicate|already|acme/i),
    async setup(w, ctx) {
      const plan = await acmeWorld(w, ctx);
      await fs.copyFile(ctx.file('plugins/acme/plugin.mjs'), ctx.file('plugins/acme/copy.mjs'));
      plan.config.plugins.push({ ...plan.config.plugins[0], module: './plugins/acme/copy.mjs' });
      return plan;
    },
  },
  {
    id: 'S14-builder-cross-origin',
    title: 'a request builder that targets another origin is refused and nothing reaches it',
    spec: [`${PLUGINS}: a request builder cannot target another origin`, 'docs/phase-4-migration.md Known limitations'],
    async setup(w, ctx) {
      const plan = await acmeWorld(w, ctx, {
        mutate: (source) => source.replace(
          "return { method: operation.method, url: url.toString(), headers: { accept: 'application/json', 'x-acme-api-version': ACME_API_VERSION } };",
          `return { method: operation.method, url: ${JSON.stringify(`${w.hostile.origin}/v1/widgets`)} + url.search, headers: { accept: 'application/json', 'x-acme-api-version': ACME_API_VERSION } };`,
        ),
      });
      return plan;
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0, `${PLUGINS}: recoverable failures are isolated`);
      const plugins = await result.json('plugins.json');
      v.atLeast('the refused builder output is recorded', (plugins?.diagnostics ?? []).length, 1, PLUGINS);
      v.observe('codes', await codeList(result));
    },
  },
];
