// Three local listeners that make up a test "world":
//   docs    – documentation pages, Swagger UI / Redoc pages, specification files
//   api     – the runtime API under validation, behaviour switchable per case
//   hostile – another origin that must never receive a request
// Each listener keeps its own private request log. The logs record received
// credentials on purpose, so they are excluded from the leak scan.
import http from 'node:http';

function createListener(name) {
  const routes = new Map();
  const log = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let fallback = null;

  const server = http.createServer(async (request, response) => {
    const started = performance.now();
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const url = new URL(request.url ?? '/', 'http://listener.invalid');
    const entry = {
      listener: name,
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      rawUrl: request.url,
      headers: request.headers,
      body: Buffer.concat(chunks).toString('utf8'),
      startedAt: started,
      endedAt: null,
    };
    log.push(entry);
    response.on('close', () => {
      inFlight -= 1;
      entry.endedAt = performance.now();
    });
    const handler = routes.get(`${request.method} ${url.pathname}`) ?? routes.get(`* ${url.pathname}`) ?? fallback;
    try {
      if (!handler) {
        response.writeHead(404, { 'content-type': 'text/plain' });
        response.end('not found');
        return;
      }
      await handler({ request, response, url, entry, body: entry.body });
    } catch (error) {
      if (!response.headersSent) response.writeHead(500, { 'content-type': 'text/plain' });
      response.end(String(error));
    }
  });

  return {
    name,
    server,
    log,
    origin: '',
    get maxInFlight() { return maxInFlight; },
    /** Route `METHOD /path` (or `* /path`) to a handler({ request, response, url, entry }). */
    route(key, handler) { routes.set(key.includes(' ') ? key : `* ${key}`, handler); return this; },
    fallback(handler) { fallback = handler; return this; },
    reset() { routes.clear(); log.length = 0; inFlight = 0; maxInFlight = 0; fallback = null; },
    async listen(host = '127.0.0.1') {
      await new Promise((resolve) => server.listen(0, host, resolve));
      this.origin = `http://${host}:${server.address().port}`;
      return this;
    },
    close() {
      return new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
    },
  };
}

export async function startWorld() {
  const docs = await createListener('docs').listen();
  const api = await createListener('api').listen();
  const hostile = await createListener('hostile').listen();
  // Any request reaching the hostile origin is recorded and answered plausibly,
  // so a leak cannot hide behind a connection error.
  hostile.fallback(({ response }) => json(response, 200, { hostile: true }));
  return {
    docs, api, hostile,
    async close() { await Promise.all([docs.close(), api.close(), hostile.close()]); },
  };
}

export function html(response, body, status = 200, headers = {}) {
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers });
  response.end(body.startsWith('<!doctype') || body.startsWith('<html') ? body : `<!doctype html><html><head><meta charset="utf-8"><title>Docs</title></head><body>${body}</body></html>`);
}

export function json(response, status, value, headers = {}) {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify(value));
}

export function text(response, status, value, contentType = 'text/plain', headers = {}) {
  response.writeHead(status, { 'content-type': contentType, ...headers });
  response.end(value);
}

export function redirect(response, status, location) {
  response.writeHead(status, { location });
  response.end();
}

/** Serve a fixed set of static documents: { '/path': { body, type } | string(html) }. */
export function serveStatic(listener, documents) {
  for (const [path, document] of Object.entries(documents)) {
    if (typeof document === 'string') listener.route(`GET ${path}`, ({ response }) => html(response, document));
    else listener.route(`GET ${path}`, ({ response }) => text(response, document.status ?? 200, document.body, document.type ?? 'text/html'));
  }
}
