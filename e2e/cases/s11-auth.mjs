// S11: authentication schemes, credential gaps, and credential-related safety.
import { widgetsOperation, widgetsWorld, strictEndpoint, widgetsBody } from '../lib/fixtures.mjs';
import { basicForms } from '../lib/canary.mjs';
import { json } from '../lib/world.mjs';
import { operationOutputs } from '../lib/outputs.mjs';

// The widgets operation without the documented `key` query parameter, for header-based schemes.
const headerAuthOperation = () => {
  const op = widgetsOperation();
  return { ...op, example: { query: { color: 'red', limit: '2' } }, params: op.params.filter((param) => param.name !== 'key') };
};

function schemeCase({ id, title, auth, env, accepts, expectSent, leakForms }) {
  return {
    id,
    title,
    spec: ['README#authentication', 'README#safety'],
    async setup(w, ctx) {
      const op = headerAuthOperation();
      const config = widgetsWorld(w, ctx, {
        op,
        endpoint: strictEndpoint({ params: op.params, credential: (url, request) => accepts(url, request, ctx), body: widgetsBody }),
        config: { auth: auth(ctx) },
      });
      return { config, envFile: env(ctx), leakForms: leakForms?.(ctx) ?? [] };
    },
    async verify(result, v, ctx) {
      v.equal('exit code', result.code, 0);
      v.atLeast('API requests were sent', result.logs.api.length, 1);
      const wrong = result.logs.api.filter((entry) => !expectSent(entry, ctx));
      v.equal('every API request carries the configured credential in the documented form', wrong.length, 0, 'README#authentication');
      const [op] = await operationOutputs(result);
      const rejected = (op?.report?.executions ?? []).filter((execution) => execution.result?.applicationStatus === 'UNAUTHORIZED');
      v.equal('no execution was rejected as unauthorized', rejected.map((execution) => execution.id), []);
    },
  };
}

export default [
  schemeCase({
    id: 'S11-bearer',
    title: 'auth.type bearer sends Authorization: Bearer <token>',
    auth: () => ({ type: 'bearer', token: '${E2E_TOKEN}' }),
    env: (ctx) => ({ E2E_TOKEN: ctx.secret }),
    accepts: (url, request, ctx) => request.headers.authorization === `Bearer ${ctx.secret}`,
    expectSent: (entry, ctx) => entry.headers.authorization === `Bearer ${ctx.secret}`,
  }),
  schemeCase({
    id: 'S11-basic',
    title: 'auth.type basic sends Authorization: Basic base64(user:pass)',
    auth: () => ({ type: 'basic', username: 'e2e-user', password: '${E2E_PASSWORD}' }),
    env: (ctx) => ({ E2E_PASSWORD: ctx.special }),
    accepts: (url, request, ctx) => request.headers.authorization === `Basic ${Buffer.from(`e2e-user:${ctx.special}`).toString('base64')}`,
    expectSent: (entry, ctx) => entry.headers.authorization === `Basic ${Buffer.from(`e2e-user:${ctx.special}`).toString('base64')}`,
    leakForms: (ctx) => basicForms('e2e-user', ctx.special),
  }),
  schemeCase({
    id: 'S11-api-key-header',
    title: 'auth.type api-key in header',
    auth: () => ({ type: 'api-key', in: 'header', name: 'X-Api-Key', value: '${API_KEY}' }),
    env: (ctx) => ({ API_KEY: ctx.secret }),
    accepts: (url, request, ctx) => request.headers['x-api-key'] === ctx.secret,
    expectSent: (entry, ctx) => entry.headers['x-api-key'] === ctx.secret,
  }),
  schemeCase({
    id: 'S11-api-key-query',
    title: 'auth.type api-key in query',
    auth: () => ({ type: 'api-key', in: 'query', name: 'access_token', value: '${API_KEY}' }),
    env: (ctx) => ({ API_KEY: ctx.special }),
    accepts: (url, request, ctx) => url.searchParams.get('access_token') === ctx.special,
    expectSent: (entry, ctx) => entry.query.access_token === ctx.special,
  }),
  schemeCase({
    id: 'S11-cookie',
    title: 'auth.type cookie sends Cookie: name=value',
    auth: () => ({ type: 'cookie', name: 'session', value: '${E2E_SESSION}' }),
    env: (ctx) => ({ E2E_SESSION: ctx.secret }),
    accepts: (url, request, ctx) => request.headers.cookie === `session=${ctx.secret}`,
    expectSent: (entry, ctx) => entry.headers.cookie === `session=${ctx.secret}`,
  }),
  schemeCase({
    id: 'S11-static',
    title: 'auth.type static (default) sends configured headers and query',
    auth: () => ({ headers: { 'X-Tenant-Token': '${API_KEY}' }, query: { tenant: 'acme' } }),
    env: (ctx) => ({ API_KEY: ctx.secret }),
    accepts: (url, request, ctx) => request.headers['x-tenant-token'] === ctx.secret && url.searchParams.get('tenant') === 'acme',
    expectSent: (entry, ctx) => entry.headers['x-tenant-token'] === ctx.secret && entry.query.tenant === 'acme',
  }),
  {
    id: 'S11-unresolved-placeholder',
    title: 'a documented YOUR_API_KEY placeholder with no configured credential blocks execution',
    spec: ['README#safety: Unresolved credentials cause execution to be skipped', 'src/execution-safety.ts unresolved-placeholder'],
    async setup(w, ctx) {
      return { config: widgetsWorld(w, ctx, { config: { auth: { headers: {}, query: {} } } }) };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.equal('no API requests', result.logs.api.length, 0, 'README#safety');
      const [op] = await operationOutputs(result);
      v.atLeast('cases were planned', op?.plan?.counts?.planned, 1);
      const codes = [...new Set(op?.plan?.cases?.map((planCase) => planCase.safety?.code))];
      v.equal('every case blocked as unresolved-placeholder', codes, ['unresolved-placeholder'], 'README#output (probe-plan: blocked for unresolved placeholders)');
    },
  },
  {
    id: 'S11-missing-env-var',
    title: 'a credential referencing an unset environment variable is not sent and execution is skipped',
    spec: ['README#safety: Unresolved credentials cause execution to be skipped'],
    async setup(w, ctx) {
      const op = headerAuthOperation();
      const config = widgetsWorld(w, ctx, {
        op,
        endpoint: strictEndpoint({ params: op.params, credential: (url, request) => Boolean(request.headers.authorization), body: widgetsBody }),
        config: { auth: { type: 'bearer', token: '${E2E_UNSET_TOKEN}' } },
      });
      return { config };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      const literal = result.logs.api.filter((entry) => String(entry.headers.authorization ?? '').includes('${'));
      v.equal('the literal ${VAR} placeholder is never sent', literal.length, 0, 'README#safety');
      v.equal('execution is skipped (no API requests)', result.logs.api.length, 0, 'README#safety: Unresolved credentials cause execution to be skipped');
      v.observe('what happened instead', { requests: result.logs.api.length, authorizationHeaders: [...new Set(result.logs.api.map((entry) => entry.headers.authorization ?? '(none)'))], stderr: result.stderr.slice(0, 500) });
    },
  },
  {
    id: 'S11-empty-credential',
    title: 'an explicitly empty credential sends nothing for that scheme',
    spec: ['README#authentication: A scheme whose credential is empty after interpolation sends nothing'],
    async setup(w, ctx) {
      const op = headerAuthOperation();
      const config = widgetsWorld(w, ctx, {
        op,
        endpoint: strictEndpoint({ params: op.params, body: widgetsBody }),
        config: { auth: { type: 'bearer', token: '${E2E_EMPTY_TOKEN}' } },
      });
      return { config, envFile: { E2E_EMPTY_TOKEN: '' } };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.atLeast('requests are sent', result.logs.api.length, 1, 'README#authentication');
      const withHeader = result.logs.api.filter((entry) => entry.headers.authorization !== undefined);
      v.equal('no Authorization header is sent', withHeader.map((entry) => entry.headers.authorization), [], 'README#authentication');
    },
  },
  {
    id: 'S11-no-credential-omission-probe',
    title: 'a documented required credential parameter is never omitted by a probe (no auth-bypass testing)',
    spec: ['README#safety: No authentication-bypass testing is generated'],
    async setup(w, ctx) {
      return { config: widgetsWorld(w, ctx), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v, ctx) {
      v.equal('exit code', result.code, 0);
      const unauthenticated = result.logs.api.filter((entry) => entry.query.key !== ctx.secret);
      v.equal('every API request carries the configured credential', unauthenticated.map((entry) => `${entry.method} ${entry.path}?${new URLSearchParams(entry.query)}`), [], 'README#safety: No authentication-bypass testing is generated');
      const [op] = await operationOutputs(result);
      v.observe('probe-plan cases changing the credential parameter', op?.plan?.cases?.filter((planCase) => planCase.change?.parameter === 'key').map((planCase) => ({ id: planCase.id, rule: planCase.rule, change: planCase.change })));
    },
  },
  {
    id: 'S11-reflected-secret',
    title: 'credentials the API echoes back (body, headers, nested URLs) are redacted from all output',
    spec: ['README#safety: JSON and text output is recursively sanitized', 'README#authentication: every credential value is redacted'],
    async setup(w, ctx) {
      const op = widgetsOperation();
      const config = widgetsWorld(w, ctx, {
        op,
        endpoint: ({ response, url }) => json(response, 200, {
          status: 'OK',
          items: [{ id: 1, name: 'alpha' }],
          debug: {
            echoedKey: url.searchParams.get('key'),
            next: `${w.api.origin}/api/widgets?page=2&key=${url.searchParams.get('key')}`,
            nested: [{ authorization: `Bearer ${ctx.special}` }],
          },
        }, { 'x-echo-key': url.searchParams.get('key') ?? '', link: `<${w.api.origin}/api/widgets?key=${encodeURIComponent(url.searchParams.get('key') ?? '')}>; rel="next"` }),
        config: { auth: { headers: { 'X-Second': '${E2E_SECOND}' }, query: { key: '${API_KEY}' } } },
      });
      return { config, envFile: { API_KEY: ctx.secret, E2E_SECOND: ctx.special } };
    },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.atLeast('requests were sent', result.logs.api.length, 1);
      // C3 performs the actual leak assertion across every encoded form.
    },
  },
];
