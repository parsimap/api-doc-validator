// A tiny shop API and its reference guide. Two things are wrong on purpose:
// - guide.html says `limit` defaults to 20, and openapi.json says 50. The API uses 20.
// - Both say `price` is a number. The API returns a string.
import fs from 'node:fs';
import http from 'node:http';

const guide = fs.readFileSync(new URL('./guide.html', import.meta.url), 'utf8');
const items = Array.from({ length: 100 }, (_, index) => ({
  id: index + 1,
  price: `${index + 1}.50`,
}));

function answer(request) {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (request.method !== 'GET' || url.pathname !== '/items')
    return [404, { error: 'not found' }];
  const limit = Number(url.searchParams.get('limit') ?? 20);
  if (!Number.isInteger(limit) || limit < 1 || limit > items.length)
    return [400, { error: `limit must be 1 to ${items.length}` }];
  return [200, { items: items.slice(0, limit) }];
}

http
  .createServer((request, response) => {
    if (request.url === '/guide/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(
        guide.replaceAll('127.0.0.1:4010', request.headers.host ?? ''),
      );
      return;
    }
    const [status, body] = answer(request);
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  })
  .listen(Number(process.env.PORT ?? 4010), '127.0.0.1', function () {
    console.log(`Quickstart API on http://127.0.0.1:${this.address().port}`);
  });
