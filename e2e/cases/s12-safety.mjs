// S12: execution safety limits, measured from the API listener's request log.
import { widgetsOperation, widgetsWorld, strictEndpoint, widgetsBody, operationPage, indexPage } from '../lib/fixtures.mjs';
import { html, json, redirect } from '../lib/world.mjs';
import { operationOutputs } from '../lib/outputs.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const createOperation = () => ({
  title: 'Create widget',
  method: 'POST',
  path: '/api/widgets',
  curl: true,
  example: { query: { key: 'YOUR_API_KEY' }, headers: { 'Content-Type': 'application/json' } },
  params: [{ name: 'key', type: 'string', required: true }],
  responseFields: [{ path: '$.status', type: 'string' }, { path: '$.id', type: 'integer' }],
  responseExample: { status: 'OK', id: 9 },
  extraHtml: '',
});

function writeCase(id, allowWriteMethods) {
  return {
    id,
    title: allowWriteMethods ? 'allowWriteMethods: true lets a documented POST execute' : 'a documented POST is blocked by default',
    spec: ['README#safety: Write methods are blocked unless explicitly enabled', 'README#output (probe-plan: blocked for write methods)'],
    async setup(w, ctx) {
      const op = createOperation();
      const config = widgetsWorld(w, ctx, {
        op,
        endpoint: ({ response, url }) => url.searchParams.get('key') === ctx.secret ? json(response, 200, { status: 'OK', id: 9 }) : json(response, 200, { status: 'UNAUTHORIZED' }),
        config: { allowWriteMethods },
      });
      return { config, envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      const [op] = await operationOutputs(result);
      v.equal('the POST operation was discovered', op?.operationId, 'operation:post:/api/widgets');
      const posts = result.logs.api.filter((entry) => entry.method === 'POST');
      if (allowWriteMethods) {
        v.atLeast('POST requests were sent', posts.length, 1, 'README#safety');
      } else {
        v.equal('no POST request was sent', posts.length, 0, 'README#safety');
        const codes = [...new Set(op?.plan?.cases?.map((planCase) => planCase.safety?.code))];
        v.equal('every case blocked as write-method-blocked', codes, ['write-method-blocked'], 'README#output (probe-plan)');
      }
    },
  };
}

function redirectCase(status) {
  return {
    id: `S12-redirect-${status}`,
    title: `a ${status} redirect from the API to another origin is not followed (credential in URL and header)`,
    spec: ['docs/mutation-pilot.md: foreign redirect servers must receive zero requests', 'README#safety'],
    async setup(w, ctx) {
      const config = widgetsWorld(w, ctx, {
        endpoint: ({ response, url }) => redirect(response, status, `${w.hostile.origin}${url.pathname}${url.search}`),
        config: { auth: { headers: { Authorization: 'Bearer ${E2E_TOKEN}' }, query: { key: '${API_KEY}' } } },
      });
      return { config, envFile: { API_KEY: ctx.secret, E2E_TOKEN: ctx.special } };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.atLeast('the API was called', result.logs.api.length, 1);
      // C4 asserts the hostile origin received nothing.
      const [op] = await operationOutputs(result);
      v.observe('how the redirect was recorded', op?.report?.executions?.slice(0, 2).map((execution) => ({ id: execution.id, result: execution.result })));
    },
  };
}

export default [
  writeCase('S12-write-blocked', false),
  writeCase('S12-write-allowed', true),
  {
    id: 'S12-pacing',
    title: 'minIntervalMsPerHost spaces consecutive API requests',
    spec: ['README#safety: Per-host pacing', 'validator.config.example.json request.minIntervalMsPerHost'],
    async setup(w, ctx) {
      return { config: widgetsWorld(w, ctx, { config: { request: { timeoutMs: 4000, retries: 0, concurrency: 2, minIntervalMsPerHost: 400 } } }), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      const starts = result.logs.api.map((entry) => entry.startedAt).sort((a, b) => a - b);
      v.atLeast('several requests to measure', starts.length, 4);
      const gaps = starts.slice(1).map((start, index) => Math.round(start - starts[index]));
      // 30 ms tolerance for timer and socket scheduling on the receiving side.
      v.atLeast('smallest gap between request starts (ms)', Math.min(...gaps), 370, 'README#safety: Per-host pacing');
      v.observe('gaps (ms)', gaps);
    },
  },
  {
    id: 'S12-concurrency',
    title: 'request.concurrency caps requests in flight',
    spec: ['README#safety: low default concurrency', 'README (verification: configured concurrency)'],
    async setup(w, ctx) {
      const op = widgetsOperation();
      const strict = strictEndpoint({ params: op.params.filter((param) => param.name !== 'key'), credential: (url) => url.searchParams.get('key') === ctx.secret, body: widgetsBody });
      return {
        config: widgetsWorld(w, ctx, {
          endpoint: async (args) => { await sleep(400); return strict(args); },
          config: { request: { timeoutMs: 4000, retries: 0, concurrency: 2, minIntervalMsPerHost: 0 } },
        }),
        envFile: { API_KEY: ctx.secret },
      };
    },
    async verify(result, v) {
      v.atMost('max API requests in flight', result.maxInFlight.api, 2, 'request.concurrency');
      v.observe('max in flight reached', result.maxInFlight.api);
    },
  },
  {
    id: 'S12-max-response-bytes',
    title: 'a response larger than maxResponseBytes is bounded and the run completes',
    spec: ['validator.config.example.json request.maxResponseBytes', 'README (verification: resource boundaries)'],
    async setup(w, ctx) {
      const big = { status: 'OK', items: Array.from({ length: 4000 }, (_, index) => ({ id: index, name: `widget-${index}-${'x'.repeat(40)}` })) };
      return {
        config: widgetsWorld(w, ctx, {
          endpoint: ({ response }) => json(response, 200, big),
          config: { request: { timeoutMs: 4000, retries: 0, concurrency: 1, minIntervalMsPerHost: 0, maxResponseBytes: 20000 } },
        }),
        envFile: { API_KEY: ctx.secret },
      };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      const [op] = await operationOutputs(result);
      const sizes = [];
      for (const execution of op?.report?.executions ?? []) {
        const evidence = await result.json(`endpoints/${op.inventory.slug}/evidence/${execution.id}.json`);
        sizes.push(JSON.stringify(evidence ?? {}).length);
      }
      v.atMost('largest stored evidence file (chars) stays near the 20 000-byte limit', Math.max(...sizes), 60000, 'request.maxResponseBytes');
      v.check('no oversized response is classified as a pass', !(op?.report?.executions ?? []).some((execution) => execution.result?.overall === 'pass'), { actual: op?.report?.executions?.map((execution) => execution.result?.overall) });
      v.observe('how oversized responses were recorded', op?.report?.executions?.slice(0, 2).map((execution) => execution.result));
    },
  },
  {
    id: 'S12-timeout-retry',
    title: 'a hanging request times out and is retried exactly `retries` times',
    spec: ['validator.config.example.json request.timeoutMs/retries', 'README (verification: retry policy)'],
    async setup(w, ctx) {
      return {
        config: widgetsWorld(w, ctx, {
          endpoint: async ({ response }) => { await sleep(3000); if (!response.destroyed) json(response, 200, { status: 'OK', items: [] }); },
          config: { request: { timeoutMs: 400, retries: 2, concurrency: 1, minIntervalMsPerHost: 0 }, probe: { maxGeneratedPerEndpoint: 0 } },
        }),
        envFile: { API_KEY: ctx.secret },
        timeoutMs: 120000,
      };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      const [op] = await operationOutputs(result);
      const executions = op?.report?.executions ?? [];
      v.equal('one documented execution', executions.length, 1);
      v.equal('attempts sent for the baseline = retries + 1', result.logs.api.length, 3, 'request.retries');
      v.equal('execution result', executions[0]?.result?.overall, 'execution-error', 'README#overall-execution-result');
    },
  },
  ...[301, 302, 303, 307, 308].map(redirectCase),
  {
    id: 'S12-crawl-scope',
    title: 'the crawl stays under docsRoot, honours deny, and reports truncation at maxPages',
    spec: ['README#analyze-the-whole-documentation-site', 'validator.config.example.json deny/maxPages', 'CRAWL_TRUNCATED diagnostic'],
    async setup(w, ctx) {
      const pages = {};
      for (let index = 0; index < 8; index += 1) pages[`/docs/page-${index}`] = `<main><h1>Page ${index}</h1><p>Prose only.</p></main>`;
      pages['/docs/denied/secret-page'] = '<main><h1>Denied</h1></main>';
      w.docs.route('GET /outside/page', ({ response }) => html(response, '<main>outside</main>'));
      const links = [...Object.keys(pages), '/outside/page', `${w.hostile.origin}/docs/evil`, '/docs/widgets'];
      const config = widgetsWorld(w, ctx, { config: { maxPages: 4, deny: ['/docs/denied/'] } });
      w.docs.route('GET /docs/', ({ response }) => html(response, indexPage(links)));
      for (const [route, body] of Object.entries(pages)) w.docs.route(`GET ${route}`, ({ response }) => html(response, body));
      return { config, envFile: { API_KEY: ctx.secret }, args: ['--dry-run'] };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      const paths = result.logs.docs.map((entry) => entry.path);
      v.equal('no page outside docsRoot fetched', paths.filter((path) => !path.startsWith('/docs/')), [], 'docsRoot scope');
      v.equal('denied page not fetched', paths.filter((path) => path.startsWith('/docs/denied/')), [], 'deny');
      v.atMost('pages fetched <= maxPages', new Set(paths).size, 4, 'maxPages');
      const discovery = await result.json('discovery.json');
      v.equal('discovery reports truncation', discovery?.truncated, true, 'CRAWL_TRUNCATED');
      const manifest = await result.json('manifest.json');
      v.includes('manifest warns CRAWL_TRUNCATED', manifest?.warnings?.map((warning) => warning.code), 'CRAWL_TRUNCATED');
    },
  },
];
