import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { extractPreparedDocumentationPage } from '../src/extract.js';

const run = promisify(execFile);
const cli = path.resolve('dist', 'src', 'cli.js');

async function workspace(t: { after: (fn: () => Promise<void>) => void }) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'review-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return async (
    name: string,
    paths: object,
    config: object,
    ...options: string[]
  ) => {
    const spec = path.join(directory, `${name}-spec.json`);
    const file = path.join(directory, `${name}.json`);
    const output = path.join(directory, name);
    await fs.writeFile(
      spec,
      JSON.stringify({
        openapi: '3.1.0',
        info: { title: 'Synthetic', version: '1' },
        paths,
      }),
    );
    await fs.writeFile(
      file,
      JSON.stringify({
        apiBaseUrl: 'http://127.0.0.1:1/',
        request: { minIntervalMsPerHost: 0, retries: 0 },
        sources: [{ id: 'spec', kind: 'openapi/document', location: spec }],
        ...config,
      }),
    );
    await run(
      process.execPath,
      [cli, '--config', file, '--out', output, ...options],
      { cwd: directory },
    );
    const files = (
      await fs.readdir(output, { recursive: true, withFileTypes: true })
    ).filter((entry) => entry.isFile());
    return {
      json: async (artifact: string) =>
        JSON.parse(await fs.readFile(path.join(output, artifact), 'utf8')),
      leaks: async (value: string) => {
        const found: string[] = [];
        for (const entry of files) {
          const full = path.join(entry.parentPath, entry.name);
          if (
            entry.name.includes(value) ||
            (await fs.readFile(full, 'utf8')).includes(value)
          )
            found.push(path.relative(output, full));
        }
        return found;
      },
    };
  };
}

const object = (properties: object) => ({ type: 'object', properties });
const jsonResponse = (schema: object, example?: object) => ({
  200: {
    description: 'OK',
    content: {
      'application/json': { schema, ...(example ? { example } : {}) },
    },
  },
});

test('documented values of sensitive names reach no file of a dry-run package', async (t) => {
  const validate = await workspace(t);
  const documentation = {
    '/items': {
      get: {
        parameters: [
          {
            name: 'pin',
            in: 'query',
            schema: { type: 'integer', enum: [76543219, 65432187] },
            example: 76543219,
          },
          {
            name: 'proof',
            in: 'query',
            schema: { type: 'string', enum: ['enumproofa', 'enumproofb'] },
            example: 'enumproofa',
          },
          {
            name: 'sig',
            in: 'query',
            schema: { type: 'string', default: 'sigdefault998877' },
            example: 'sigexample112233',
          },
          {
            name: 'filter',
            in: 'query',
            schema: object({ proof: { type: 'string' } }),
            example: { proof: 'nestedparam445566' },
          },
        ],
        responses: jsonResponse(
          object({
            proof: { type: 'string', example: 'proofschema334455' },
            sig: { type: 'string', example: 'sigschema778899' },
            data: object({
              pin: { type: 'integer', example: 87654321, default: 98765432 },
            }),
            visible: { type: 'string', example: 'ordinary-example' },
          }),
          { proof: 'proofbody556677', data: { pin: 13572468 } },
        ),
      },
      post: {
        requestBody: {
          content: {
            'application/json': {
              schema: object({
                proof: { type: 'string', example: 'reqschema990011' },
              }),
              example: { proof: 'reqbody221133' },
            },
          },
        },
        responses: { 200: { description: 'OK' } },
      },
    },
  };
  const builtIn = ['sigdefault998877', 'sigexample112233', 'sigschema778899'];
  const configured = [
    '76543219',
    '65432187',
    'enumproofa',
    'enumproofb',
    'nestedparam445566',
    'proofschema334455',
    '87654321',
    '98765432',
    'proofbody556677',
    '13572468',
    'reqschema990011',
    'reqbody221133',
  ];
  const [named, unnamed] = await Promise.all([
    validate(
      'named',
      documentation,
      { redaction: { sensitiveNames: ['PIN', 'proof'] } },
      '--dry-run',
      '--openapi-output',
    ),
    validate('unnamed', documentation, {}, '--dry-run', '--openapi-output'),
  ]);
  for (const value of [...builtIn, ...configured])
    assert.deepEqual(await named.leaks(value), [], value);
  for (const value of builtIn)
    assert.deepEqual(await unnamed.leaks(value), [], value);
  assert.notEqual((await named.leaks('ordinary-example')).length, 0);
  assert.notEqual((await unnamed.leaks('76543219')).length, 0);

  const plan = await named.json('endpoints/get-items/probe-plan.json');
  const ids = plan.cases.map((entry: { id: string }) => entry.id);
  assert.ok(ids.includes('enum-pin-1') && ids.includes('enum-proof-1'));
  assert.equal(new Set(ids).size, ids.length);
});

test('masking a response field changes neither its verdict nor its type', async (t) => {
  const replies: Record<string, unknown> = {
    '/flag': { auth: true },
    '/nested': { auth: { active: true, signature: 'nested-secret-value' } },
    '/status': { auth: 'READY-SECRET-STATE' },
    '/number': { ok: true, credential: 24681357, token: 97531864 },
  };
  const server = http.createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(replies[request.url ?? '']));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const apiBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const validate = await workspace(t);
  const live = async (name: string, schema: object, acceptance: object) => {
    const output = await validate(
      name,
      { [`/${name}`]: { get: { responses: jsonResponse(schema) } } },
      { apiBaseUrl, acceptance },
    );
    const { operations } = await output.json('inventory.json');
    const { findings } = await output.json('findings.json');
    return { ...output, result: operations[0].validationResult, findings };
  };
  const flag = (field: string) => ({
    classifier: 'boolean-field',
    booleanField: { path: field },
  });

  const simple = await live(
    'flag',
    object({ auth: { type: 'boolean' } }),
    flag('auth'),
  );
  assert.equal(simple.result, 'pass');
  assert.deepEqual(simple.findings, []);

  const nested = await live(
    'nested',
    object({
      auth: object({
        active: { type: 'boolean' },
        signature: { type: 'string' },
      }),
    }),
    flag('auth.active'),
  );
  assert.equal(nested.result, 'pass');
  assert.deepEqual(nested.findings, []);
  assert.deepEqual(await nested.leaks('nested-secret-value'), []);

  // The verdict's reason and evidence quote the status value, away from the name that marks it.
  const status = await live('status', object({ auth: { type: 'string' } }), {
    applicationStatus: {
      fieldPaths: ['auth'],
      successValues: ['OTHER'],
    },
  });
  assert.equal(status.result, 'indeterminate');
  assert.deepEqual(await status.leaks('READY-SECRET-STATE'), []);

  const number = await live(
    'number',
    object({
      ok: { type: 'boolean' },
      credential: { type: 'integer' },
      token: { type: 'integer' },
    }),
    flag('ok'),
  );
  assert.equal(number.result, 'pass');
  assert.deepEqual(number.findings, []);
  assert.deepEqual(await number.leaks('24681357'), []);
  assert.deepEqual(await number.leaks('97531864'), []);
});

test('a code boundary ends a route only when prose follows it', () => {
  const routes: Record<string, string> = {
    'GET /users/<code>{id}</code>/items': '/users/{id}/items',
    '<code>GET /users/{id}</code>/items': '/users/{id}/items',
    'GET /files/<code>{name}</code>.json': '/files/{name}.json',
    'GET /a/<code>{x}</code>/<code>{y}</code>.': '/a/{x}/{y}',
    'GET <code>/users/followers</code>.': '/users/followers',
    'GET <code>/users/followers</code>, which': '/users/followers',
    'GET <code>/users/followers</code>: lists': '/users/followers',
    'GET <code>/v1/a.</code> then': '/v1/a.',
    '<code>GET</code><code>/users/{id}</code>': '/users/{id}',
    'GET /user/followers.': '/user/followers',
  };
  for (const [html, expected] of Object.entries(routes))
    assert.equal(
      extractPreparedDocumentationPage({
        url: 'https://docs.example.test/',
        html: `<main><p>${html}</p></main>`,
      }).endpoint?.path,
      expected,
      html,
    );
});
