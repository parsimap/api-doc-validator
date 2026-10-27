// S13: broken configurations fail before any network request, with a clear message.
import { widgetsWorld } from '../lib/fixtures.mjs';

const SPEC = 'README#configuration-validation-and-migration: validated against a published schema before any page is fetched';

function configError(id, title, mutate, patterns, extra = {}) {
  return {
    id,
    title,
    spec: [SPEC],
    checks: { traffic: false },
    async setup(w, ctx) {
      const base = widgetsWorld(w, ctx);
      const config = mutate(base, ctx);
      return { config, envFile: { API_KEY: ctx.secret }, ...(extra.files ? { files: extra.files(ctx) } : {}) };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 1, SPEC);
      v.equal('no documentation request', result.logs.docs.length, 0, SPEC);
      v.equal('no API request', result.logs.api.length, 0, SPEC);
      v.equal('no output package written', result.exists('manifest.json'), false);
      const message = `${result.stderr}\n${result.stdout}`;
      for (const pattern of patterns) v.match(`error message matches ${pattern}`, message, pattern, SPEC);
      v.check('no stack trace shown for a configuration error', !/\n\s+at .+\(.*:\d+:\d+\)/.test(result.stderr), { actual: result.stderr.slice(0, 800) });
    },
  };
}

const documentationSource = (config, extra = {}) => ({ id: 'docs', kind: 'documentation/html', location: config.docsRoot, ...extra });

export default [
  configError('S13-typo', 'unknown field suggests the closest name', (config) => ({ ...config, dryrun: true }), [/dryrun/, /dryRun/]),
  configError('S13-renamed', 'renamed field gives migration guidance', (config) => ({ ...config, postman: './collection.json' }), [/postman\b/, /postmanCollection/]),
  configError('S13-multi-error', 'every problem is listed with its path', (config) => ({ ...config, dryrun: true, overrides: {}, request: { ...config.request, timeoutMs: 'soon' } }), [/dryRun/, /manualOverrides/, /timeoutMs/]),
  configError('S13-missing-file', 'a missing Postman collection file is rejected before acquisition', (config) => ({ ...config, postmanCollection: './does-not-exist.postman.json' }), [/does-not-exist\.postman\.json/]),
  configError('S13-cyclic-profile', 'cyclic profiles are rejected', (config) => {
    const { docsRoot, ...rest } = config;
    return { ...rest, profiles: { a: { extends: 'b' }, b: { extends: 'a' } }, sources: [documentationSource(config, { profile: 'a' })] };
  }, [/cycl|circular/i]),
  configError('S13-bad-selector', 'an invalid CSS selector is rejected', (config) => {
    const { docsRoot, ...rest } = config;
    return { ...rest, sources: [documentationSource(config, { html: { contentSelector: 'main[[[' } })] };
  }, [/selector/i, /contentSelector/]),
  configError('S13-duplicate-source-id', 'duplicate source IDs are rejected', (config) => {
    const { docsRoot, ...rest } = config;
    return { ...rest, sources: [documentationSource(config), documentationSource(config)] };
  }, [/duplicate/i, /docs/]),
  configError('S13-unknown-kind', 'an unknown source kind is rejected', (config) => {
    const { docsRoot, ...rest } = config;
    return { ...rest, sources: [documentationSource(config), { id: 'x', kind: 'graphql/schema', location: './schema.graphql' }] };
  }, [/graphql\/schema/]),
  configError('S13-wrong-kind-setting', 'a setting on the wrong source kind is rejected', (config) => {
    const { docsRoot, ...rest } = config;
    return { ...rest, sources: [documentationSource(config), { id: 'pm', kind: 'collection/postman', location: './c.json', pages: ['x'] }] };
  }, [/pages/], { files: () => ({ 'c.json': { info: { name: 'c', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [] } }) }),
  {
    ...configError('S13-invalid-json', 'a config file that is not JSON is rejected', () => '{ "docsRoot": "x", ', [/JSON/]),
    async setup(w, ctx) { widgetsWorld(w, ctx); return { config: '{ "docsRoot": "http://127.0.0.1:1/docs/", ' }; },
  },
  {
    ...configError('S13-unknown-flag', 'an unknown command-line flag is rejected', (config) => config, [/--dryrun/]),
    async setup(w, ctx) { return { config: widgetsWorld(w, ctx), envFile: { API_KEY: ctx.secret }, args: ['--dryrun'] }; },
  },
];
