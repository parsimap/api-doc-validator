import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { documentVersion } from '../src/openapi/document.js';

test('the published OpenAPI support matrix matches executable version and limitation contracts', async () => {
  const matrix = await fs.readFile(
    path.resolve('docs', 'openapi-support.md'),
    'utf8',
  );
  const rows: Array<[RegExp, string]> = [
    [/\| OpenAPI 3\.1\.x \| Supported \|/, 'OpenAPI 3.1 support'],
    [/\| OpenAPI 3\.0\.x \| Supported \|/, 'OpenAPI 3.0 support'],
    [
      /\| Swagger \/ OpenAPI 2\.0 \| Supported \|[^\n]*OPENAPI_CONVERTED_FROM_SWAGGER2/,
      'Swagger 2 conversion',
    ],
    [
      /\| Other Swagger versions or missing `openapi` field \| Not supported \|[^\n]*OPENAPI_UNSUPPORTED_VERSION/,
      'other version limitation',
    ],
    [
      /\| `minLength`, `maxLength`, `pattern`, `multipleOf`, `exclusiveMinimum\/Maximum` \| Partial \|[^\n]*not imported for parameters/,
      'parameter constraint limitation',
    ],
    [
      /\| `oauth2`, `openIdConnect`, `mutualTLS` schemes \| Partial \|[^\n]*flows are not normalized/,
      'security flow limitation',
    ],
    [
      /\| Any \| Values computed at run time \| `OPENAPI_DISCOVERY_UNRESOLVED`/,
      'dynamic discovery limitation',
    ],
  ];
  for (const [pattern, label] of rows) assert.match(matrix, pattern, label);

  assert.deepEqual(documentVersion({ openapi: '3.0.3' }), {
    kind: 'openapi',
    version: '3.0',
    declared: '3.0.3',
  });
  assert.deepEqual(documentVersion({ openapi: '3.1.2' }), {
    kind: 'openapi',
    version: '3.1',
    declared: '3.1.2',
  });
  assert.deepEqual(documentVersion({ swagger: '2.0' }), {
    kind: 'swagger',
    declared: '2.0',
  });
});
