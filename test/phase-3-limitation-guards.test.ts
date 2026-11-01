import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { extractSpecification } from '../src/openapi/acquire.js';
import type { TextFetcher } from '../src/openapi/references.js';
import { buildClaimGroups } from '../src/evidence/claim-groups.js';
import { mergeDuplicateCandidates } from '../src/evidence/manual-contracts.js';
import { projectResolvedContract } from '../src/reconciliation/resolved.js';
import { buildOpenApiCandidate } from '../src/output/openapi-candidate.js';
import {
  createDefaultProviderRegistry,
  htmlDocumentationSource,
} from '../src/sources/default-registry.js';
import type { ExtractionResult } from '../src/evidence/model.js';

const capturedAt = '2026-10-26T00:00:00.000Z';
const noNetwork: TextFetcher = async (url) => ({
  ok: false,
  status: 0,
  finalUrl: url,
  error: 'network disabled in tests',
});
const registry = createDefaultProviderRegistry();

function generate(results: readonly ExtractionResult[]) {
  const evidence = results.flatMap((result) => result.evidence);
  const groups = buildClaimGroups(evidence);
  const { candidates } = mergeDuplicateCandidates(
    results.flatMap((result) => result.operationCandidates),
  );
  const contracts = candidates.map((candidate) =>
    projectResolvedContract(candidate, groups, evidence),
  );
  return buildOpenApiCandidate({
    contracts,
    catalogs: new Map(),
    runId: 'phase-3-limitations',
  });
}

async function limitationSpecification() {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'openapi-limitations-'),
  );
  const location = path.join(directory, 'openapi.json');
  await fs.writeFile(
    location,
    JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'Limitations', version: '1.0.0' },
      paths: {
        '/secure': {
          post: {
            parameters: [
              {
                name: 'code',
                in: 'query',
                schema: {
                  type: 'string',
                  minLength: 2,
                  maxLength: 8,
                  pattern: '^[A-Z]+$',
                },
              },
              {
                name: 'ratio',
                in: 'query',
                schema: {
                  type: 'number',
                  multipleOf: 0.5,
                  exclusiveMinimum: 0,
                  exclusiveMaximum: 10,
                },
              },
            ],
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      name: {
                        type: 'string',
                        minLength: 2,
                        maxLength: 80,
                        pattern: '^[a-z]+$',
                      },
                      score: {
                        type: 'number',
                        multipleOf: 0.5,
                        exclusiveMinimum: 0,
                        exclusiveMaximum: 10,
                      },
                    },
                  },
                },
              },
            },
            security: [
              { oauth: ['read:items'] },
              { oidc: ['openid'] },
              { mtls: [] },
            ],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        code: {
                          type: 'string',
                          minLength: 2,
                          maxLength: 8,
                          pattern: '^[A-Z]+$',
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        securitySchemes: {
          oauth: {
            type: 'oauth2',
            flows: {
              clientCredentials: {
                tokenUrl: 'https://auth.example.test/token',
                scopes: { 'read:items': 'Read items' },
              },
            },
          },
          oidc: {
            type: 'openIdConnect',
            openIdConnectUrl:
              'https://auth.example.test/.well-known/openid-configuration',
          },
          mtls: { type: 'mutualTLS' },
        },
      },
    }),
    'utf8',
  );
  return extractSpecification(
    { location, locator: 'openapi.json' },
    registry,
    noNetwork,
    capturedAt,
  );
}

test('HTML body parameters stay unresolved instead of becoming generated OpenAPI parameters', async () => {
  const result = await registry.extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/create-widget',
      contentType: 'text/html',
      html: `<main><h1>Create widget</h1><pre>POST https://api.example.test/widgets</pre>
      <h2>Request</h2><table><tr><th>Parameter</th><th>Type</th><th>Location</th><th>Required</th></tr>
      <tr><td>payload</td><td>string</td><td>body</td><td>Yes</td></tr></table>
      <h2>Response Structure</h2><ul><li><code>id</code><code>string</code></li></ul></main>`,
    }),
    capturedAt,
  );
  const candidate = generate([result]);
  const operation = (candidate.document.paths as any)['/widgets'].post;
  assert.equal(operation.parameters, undefined);
  assert.equal(operation.requestBody, undefined);
  const unresolved = candidate.unresolved.entries.find(
    (entry) => entry.kind === 'body-parameter-not-projected',
  );
  assert.ok(unresolved);
  assert.match(unresolved.summary, /payload \(body\)/);
  assert.ok(unresolved.evidenceIds.length > 0);
});

test('partial security schemes retain identity and scopes but omit unsupported flows from generated output', async () => {
  const result = await limitationSpecification();
  const contract = result.operationCandidates[0].contract;
  assert.deepEqual(contract.security, [
    [{ scheme: 'oauth', type: 'oauth2', scopes: ['read:items'] }],
    [{ scheme: 'oidc', type: 'openIdConnect', scopes: ['openid'] }],
    [{ scheme: 'mtls', type: 'mutualTLS', scopes: [] }],
  ]);

  const candidate = generate([result]);
  assert.equal(candidate.document.components, undefined);
  assert.deepEqual(
    (candidate.document.paths as any)['/secure'].post.security,
    [],
  );
  const unresolved = candidate.unresolved.entries.filter(
    (entry) => entry.kind === 'conflicting-security-scheme',
  );
  assert.equal(unresolved.length, 3);
  assert.ok(
    unresolved.every(
      (entry) =>
        /no usable definition/.test(entry.summary) &&
        entry.evidenceIds.length > 0,
    ),
  );
});

test('schema constraints remain in bodies and responses but are not invented as parameter facts', async () => {
  const result = await limitationSpecification();
  const contract = result.operationCandidates[0].contract;
  const code = contract.parameters.find(
    (parameter) => parameter.name === 'code',
  ) as Record<string, unknown>;
  const ratio = contract.parameters.find(
    (parameter) => parameter.name === 'ratio',
  ) as Record<string, unknown>;
  for (const key of ['minLength', 'maxLength', 'pattern'])
    assert.equal(code[key], undefined, key);
  for (const key of ['multipleOf', 'exclusiveMinimum', 'exclusiveMaximum'])
    assert.equal(ratio[key], undefined, key);

  const bodySchema = contract.requestBody?.content[0].schema as Record<
    string,
    any
  >;
  assert.deepEqual(bodySchema.properties.name, {
    type: 'string',
    minLength: 2,
    maxLength: 80,
    pattern: '^[a-z]+$',
  });
  assert.deepEqual(bodySchema.properties.score, {
    type: 'number',
    multipleOf: 0.5,
    exclusiveMinimum: 0,
    exclusiveMaximum: 10,
  });
  const responseSchema = contract.documentedResponses?.[0].content[0]
    .schema as Record<string, any>;
  assert.deepEqual(responseSchema.properties.code, {
    type: 'string',
    minLength: 2,
    maxLength: 8,
    pattern: '^[A-Z]+$',
  });
});

test('omitted parameter constraints produce a structured limitation diagnostic', async () => {
  const result = await limitationSpecification();
  const pointers = result.diagnostics
    .filter(
      (diagnostic) =>
        diagnostic.code === 'OPENAPI_PARAMETER_CONSTRAINT_NOT_IMPORTED',
    )
    .map((diagnostic) => diagnostic.details?.pointer);
  assert.deepEqual(pointers, [
    '/paths/~1secure/post/parameters/0/schema',
    '/paths/~1secure/post/parameters/1/schema',
  ]);
});

async function typeScriptFiles(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const target = path.join(directory, entry.name);
      return entry.isDirectory()
        ? typeScriptFiles(target)
        : entry.name.endsWith('.ts')
          ? [target]
          : [];
    }),
  );
  return nested.flat();
}

test('legacy authorityOrder remains isolated from evidence and reconciliation', async () => {
  const files = (
    await Promise.all([
      typeScriptFiles(path.resolve('src', 'evidence')),
      typeScriptFiles(path.resolve('src', 'reconciliation')),
    ])
  ).flat();
  assert.ok(files.length > 0);
  for (const file of files) {
    assert.doesNotMatch(
      await fs.readFile(file, 'utf8'),
      /\bauthorityOrder\b/,
      path.relative('.', file),
    );
  }
});
