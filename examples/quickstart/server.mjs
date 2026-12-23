// A tiny API that differs from openapi.json on purpose: `price` is a string at run time.
import http from 'node:http';

const items = [
  { id: 1, price: '9.50' },
  { id: 2, price: '12.00' },
  { id: 3, price: '3.25' },
];

http
  .createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const limit = Number(url.searchParams.get('limit') ?? items.length);
    const known = request.method === 'GET' && url.pathname === '/items';
    const valid = Number.isInteger(limit) && limit >= 1 && limit <= 3;
    response.writeHead(known ? (valid ? 200 : 400) : 404, {
      'content-type': 'application/json',
    });
    response.end(
      JSON.stringify(
        known && valid
          ? { items: items.slice(0, limit) }
          : { error: known ? 'limit must be 1 to 3' : 'not found' },
      ),
    );
  })
  .listen(Number(process.env.PORT ?? 4010), '127.0.0.1', function () {
    console.log(`Quickstart API on http://127.0.0.1:${this.address().port}`);
  });
