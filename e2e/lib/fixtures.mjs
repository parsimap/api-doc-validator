// Builders for documentation pages and API behaviour used across cases.
import { html, json } from './world.mjs';

const escape = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * A documentation page for one operation, in the table vocabulary the built-in
 * semantic HTML adapter documents (Parameter / Type / Required / Allowed values …).
 *   op = { title, method, path, example: { query, headers }, params: [...], responseFields: [...], responseExample, extraHtml }
 */
export function operationPage(apiOrigin, op) {
  const query = new URLSearchParams(op.example?.query ?? {}).toString();
  const exampleUrl = `${apiOrigin}${op.path}${query ? `?${query}` : ''}`;
  const headers = Object.entries(op.example?.headers ?? {}).map(([name, value]) => ` -H "${name}: ${value}"`).join('');
  const request = op.curl ? `curl -X ${op.method}${headers} "${exampleUrl}"` : `${op.method} ${exampleUrl}`;
  const paramRows = (op.params ?? []).map((param) => `<tr><td>${escape(param.name)}</td><td>${param.type ?? 'string'}</td><td>${param.required ? 'yes' : 'no'}</td><td>${param.default ?? ''}</td><td>${(param.allowed ?? []).map((value) => `<code>${escape(value)}</code>`).join(', ')}</td><td>${param.min ?? ''}</td><td>${param.max ?? ''}</td><td>${escape(param.description ?? '')}</td></tr>`).join('\n');
  const responseRows = (op.responseFields ?? []).map((field) => `<tr><td>${escape(field.path ?? field.name)}</td><td>${field.type}</td><td>${escape(field.description ?? '')}</td></tr>`).join('\n');
  return `<main>
<h1>${escape(op.title ?? `${op.method} ${op.path}`)}</h1>
<h2>Request</h2>
<pre><code>${escape(request)}</code></pre>
${op.params?.length ? `<h2>Parameters</h2>
<table><thead><tr><th>Parameter</th><th>Type</th><th>Required</th><th>Default</th><th>Allowed values</th><th>Minimum</th><th>Maximum</th><th>Description</th></tr></thead>
<tbody>${paramRows}</tbody></table>` : ''}
${op.responseFields ? `<h2>Response</h2>
<table><thead><tr><th>Field</th><th>Type</th><th>Description</th></tr></thead><tbody>${responseRows}</tbody></table>` : ''}
${op.responseExample ? `<h3>Response example</h3><pre><code>${escape(JSON.stringify(op.responseExample, null, 2))}</code></pre>` : ''}
${op.extraHtml ?? ''}
</main>`;
}

/** Index page linking every documented page. */
export function indexPage(links) {
  return `<main><h1>API reference</h1><ul>${links.map((link) => `<li><a href="${link}">${link}</a></li>`).join('')}</ul></main>`;
}

/**
 * A strict, truthful API endpoint: checks the credential, required parameters,
 * enums and bounds exactly as documented, and answers with the documented body.
 */
export function strictEndpoint({ params = [], credential, body, statusField = 'status', errorStatus = 'ERROR', httpErrors = false }) {
  return ({ response, url, request }) => {
    const reject = (code, reason) => httpErrors
      ? json(response, code, { [statusField]: errorStatus, reason })
      : json(response, 200, { [statusField]: errorStatus, reason });
    if (credential && !credential(url, request)) return httpErrors ? json(response, 401, { [statusField]: 'UNAUTHORIZED' }) : json(response, 200, { [statusField]: 'UNAUTHORIZED' });
    for (const param of params) {
      const value = url.searchParams.get(param.name);
      if (value === null) {
        if (param.required) return reject(400, `missing ${param.name}`);
        continue;
      }
      if (param.allowed && !param.allowed.map(String).includes(value)) return reject(400, `invalid ${param.name}`);
      if (param.type === 'integer') {
        if (!/^-?\d+$/.test(value)) return reject(400, `invalid ${param.name}`);
        const number = Number(value);
        if (param.min !== undefined && number < param.min) return reject(400, `${param.name} below minimum`);
        if (param.max !== undefined && number > param.max) return reject(400, `${param.name} above maximum`);
      }
      if (param.type === 'boolean' && !['true', 'false'].includes(value)) return reject(400, `invalid ${param.name}`);
    }
    return json(response, 200, typeof body === 'function' ? body(url) : body);
  };
}

export const ACCEPTANCE = { applicationStatus: { fieldNames: ['status'], successValues: ['OK'], failureValues: ['UNAUTHORIZED', 'ERROR'] } };

export const QUIET_REQUESTS = { timeoutMs: 4000, retries: 0, concurrency: 1, minIntervalMsPerHost: 0 };

/** The standard "widgets" operation many cases start from. */
export function widgetsOperation(overrides = {}) {
  return {
    title: 'List widgets',
    method: 'GET',
    path: '/api/widgets',
    example: { query: { key: 'YOUR_API_KEY', color: 'red', limit: '2' } },
    params: [
      { name: 'key', type: 'string', required: true, description: 'Your API key.' },
      { name: 'color', type: 'string', required: true, allowed: ['red', 'blue'] },
      { name: 'limit', type: 'integer', required: false, min: 1, max: 5, default: 2 },
    ],
    responseFields: [
      { path: '$.status', type: 'string' },
      { path: '$.items', type: 'array' },
      { path: 'items[].id', type: 'integer' },
      { path: 'items[].name', type: 'string' },
    ],
    responseExample: { status: 'OK', items: [{ id: 1, name: 'alpha' }] },
    ...overrides,
  };
}

export function widgetsBody(url) {
  const limit = Number(url.searchParams.get('limit') ?? 2);
  return { status: 'OK', items: Array.from({ length: limit }, (_, index) => ({ id: index + 1, name: `w${index + 1}` })) };
}

/**
 * Serve the widgets documentation and a strict API for it, and return the matching
 * config. Options override the operation, the endpoint behaviour and the config.
 */
export function widgetsWorld(w, ctx, { op = widgetsOperation(), endpoint, config = {}, pages = {} } = {}) {
  w.docs.route('GET /docs/', ({ response }) => html(response, indexPage(['/docs/widgets', ...Object.keys(pages)])));
  w.docs.route('GET /docs/widgets', ({ response }) => html(response, operationPage(w.api.origin, op)));
  for (const [route, body] of Object.entries(pages)) w.docs.route(`GET ${route}`, ({ response }) => html(response, typeof body === 'function' ? body(w) : body));
  w.api.route(`${op.method} ${op.path}`, endpoint ?? strictEndpoint({
    params: op.params.filter((param) => param.name !== 'key'),
    credential: (url) => url.searchParams.get('key') === ctx.secret,
    body: widgetsBody,
  }));
  return {
    docsRoot: `${w.docs.origin}/docs/`,
    apiBaseUrl: `${w.api.origin}/`,
    request: QUIET_REQUESTS,
    auth: { query: { key: '${API_KEY}' } },
    acceptance: ACCEPTANCE,
    ...config,
  };
}

/** A Postman v2.1 collection with one request per { name, method, url, query } item. */
export function postmanCollection(items) {
  return {
    info: { name: 'E2E collection', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    item: items.map((item) => {
      const url = item.raw ? null : new URL(item.url);
      for (const [key, value] of Object.entries(item.query ?? {})) url?.searchParams.set(key, value);
      return {
        name: item.name ?? `${item.method ?? 'GET'} ${url?.pathname}`,
        request: {
          method: item.method ?? 'GET',
          header: item.headers ?? [],
          url: item.raw ?? {
            raw: decodeURI(url.toString()),
            host: [item.host ?? url.host],
            path: url.pathname.split('/').filter(Boolean),
            query: [...url.searchParams].map(([key, value]) => ({ key, value, ...(item.queryDescriptions?.[key] ? { description: item.queryDescriptions[key] } : {}) })),
          },
        },
      };
    }),
  };
}
