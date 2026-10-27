// S15: unusual responses and documentation, and a 200-operation site.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { widgetsWorld, widgetsOperation, operationPage, indexPage, strictEndpoint, ACCEPTANCE } from '../lib/fixtures.mjs';
import { html, json, text } from '../lib/world.mjs';
import { operationOutputs } from '../lib/outputs.mjs';
import { E2E_ROOT } from '../lib/harness.mjs';

function responseCase(id, title, endpoint, extraVerify) {
  return {
    id,
    title,
    spec: ['README#three-validation-layers (JSON parse / basic documented checks)', 'README#overall-execution-result'],
    async setup(w, ctx) { return { config: widgetsWorld(w, ctx, { endpoint }), envFile: { API_KEY: ctx.secret } }; },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.equal('no stack trace on stderr', /\n\s+at /.test(result.stderr), false);
      const [op] = await operationOutputs(result);
      const executions = op?.report?.executions ?? [];
      v.atLeast('executions recorded', executions.length, 1);
      // Negative probes expect a rejection, and README#acceptance-classifiers treats any HTTP failure as one,
      // so only probes expected to be accepted are held to 'never pass'.
      const positive = executions.filter((execution) => execution.result?.expectedAcceptance === 'accepted');
      v.equal('no positive probe passes against a broken response', positive.filter((execution) => execution.result?.overall === 'pass').map((execution) => execution.id), [], 'README#overall-execution-result');
      const negativePasses = executions.filter((execution) => execution.result?.expectedAcceptance === 'rejected' && execution.result?.overall === 'pass');
      if (negativePasses.length) v.observe('negative probes confirmed by a broken response', negativePasses.map((execution) => `${execution.id}: HTTP ${execution.result?.httpStatus}`));
      await extraVerify?.(result, v, op);
    },
  };
}

export default [
  responseCase('S15-binary', 'a PNG body where JSON is documented', ({ response }) => text(response, 200, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), 'image/png')),
  responseCase('S15-html-200', 'an HTML page with HTTP 200 where JSON is documented', ({ response }) => html(response, '<h1>Service temporarily unavailable</h1>')),
  responseCase('S15-http-500', 'HTTP 500 with a JSON error body', ({ response }) => json(response, 500, { status: 'ERROR', message: 'boom' }), async (result, v, op) => {
    v.check('published-example-failed finding', (op?.report?.findings ?? []).some((finding) => finding.category === 'example-validity'), { actual: op?.report?.findings?.map((finding) => finding.id), spec: 'README#acceptance-classifiers: HTTP failure rejects' });
  }),
  responseCase('S15-malformed-json', 'a truncated JSON body labelled application/json', ({ response }) => text(response, 200, '{"status":"OK","items":[{"id":1,', 'application/json')),
  responseCase('S15-empty-body', 'HTTP 200 with an empty body', ({ response }) => text(response, 200, '', 'application/json')),
  {
    id: 'S15-deep-nesting',
    title: 'a deeply nested JSON response does not crash the run',
    spec: ['README#canonical-response-paths'],
    async setup(w, ctx) {
      let deep = { leaf: true };
      for (let index = 0; index < 400; index += 1) deep = { child: deep, list: [index] };
      return { config: widgetsWorld(w, ctx, { endpoint: ({ response }) => json(response, 200, { status: 'OK', items: [{ id: 1, name: 'a', deep }] }) }), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.equal('no stack trace on stderr', /\n\s+at /.test(result.stderr), false, 'run completes');
    },
  },
  {
    id: 'S15-persian-digits',
    title: 'Persian digits in an integer enum and default are normalized',
    spec: ['README: Declared JSON scalar types are applied to documented examples, defaults, bounds, and enum values', 'P1-08'],
    async setup(w, ctx) {
      const op = widgetsOperation({
        example: { query: { key: 'YOUR_API_KEY', color: 'red', limit: '۲' } },
        params: [
          { name: 'key', type: 'string', required: true },
          { name: 'color', type: 'string', required: true, allowed: ['red', 'blue'] },
          { name: 'limit', type: 'integer', required: false, default: '۲', allowed: ['۱', '۲'] },
        ],
      });
      return { config: widgetsWorld(w, ctx, { op, args: ['--dry-run'] }), envFile: { API_KEY: ctx.secret }, args: ['--dry-run'] };
    },
    async verify(result, v) {
      const [op] = await operationOutputs(result);
      const limit = op?.planning?.contract?.parameters?.find((parameter) => parameter.name === 'limit');
      v.equal('enum normalized to integers', limit?.enum, [1, 2], 'P1-08');
      v.equal('default normalized to an integer', limit?.default, 2, 'P1-08');
    },
  },
  {
    id: 'S15-scale-200',
    title: '200 documented operations: completes within a generous budget; time and memory recorded',
    spec: ['plan: fail only on crash or > 15 minutes'],
    timeoutMs: 20 * 60_000,
    async setup(w, ctx) {
      const links = [];
      for (let index = 0; index < 200; index += 1) {
        const op = { ...widgetsOperation(), title: `List widgets ${index}`, path: `/api/r${index}/widgets` };
        links.push(`/docs/r${index}`);
        w.docs.route(`GET /docs/r${index}`, ({ response }) => html(response, operationPage(w.api.origin, op)));
        w.api.route(`GET ${op.path}`, strictEndpoint({ params: op.params.filter((param) => param.name !== 'key'), credential: (url) => url.searchParams.get('key') === ctx.secret, body: (url) => ({ status: 'OK', items: [{ id: 1, name: 'x' }] }) }));
      }
      w.docs.route('GET /docs/', ({ response }) => html(response, indexPage(links)));
      return {
        config: { docsRoot: `${w.docs.origin}/docs/`, apiBaseUrl: `${w.api.origin}/`, maxPages: 250, request: { timeoutMs: 8000, retries: 0, concurrency: 4, minIntervalMsPerHost: 0 }, auth: { query: { key: '${API_KEY}' } }, acceptance: ACCEPTANCE },
        envFile: { API_KEY: ctx.secret },
        nodeArgs: ['--import', pathToFileURL(path.join(E2E_ROOT, 'lib', 'max-rss.mjs')).href],
        timeoutMs: 15 * 60_000,
      };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.equal('did not time out (15 min)', result.timedOut, false);
      const inventory = await result.json('inventory.json');
      v.equal('200 operations', inventory?.operations?.length, 200);
      const rss = Number(/maxRSS_KB=(\d+)/.exec(result.stderr)?.[1]);
      v.observe('performance', { durationMs: result.durationMs, maxRssMB: Math.round(rss / 1024), apiRequests: result.logs.api.length, docsRequests: result.logs.docs.length });
    },
  },
];
