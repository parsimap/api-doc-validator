import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractDocumentationPage } from '../src/extract.js';

interface GoldenCase {
  fixture: string;
  skip?: string;
  expected: {
    endpoint: [string, string];
    parameters: Array<[string, string, string, unknown, unknown, unknown]>;
    response: [string, string, string[]] | null;
    fields?: Array<[string, string | null, string, string]>;
  };
}

const fixtureDirectory = fileURLToPath(
  new URL('../../test/fixtures/phase-1/', import.meta.url),
);
const cases = JSON.parse(
  await fs.readFile(
    path.join(fixtureDirectory, 'html-contract-golden.json'),
    'utf8',
  ),
) as GoldenCase[];

test('legacy HTML fixtures preserve reviewed normalized contract projections', async (t) => {
  for (const entry of cases) {
    await t.test(entry.fixture, { skip: entry.skip }, async () => {
      const contract = extractDocumentationPage({
        url: `https://docs.example.test/${entry.fixture}`,
        html: await fs.readFile(
          path.join(fixtureDirectory, entry.fixture),
          'utf8',
        ),
      });

      assert.deepEqual(
        [contract.endpoint.method, contract.endpoint.path],
        entry.expected.endpoint,
      );
      assert.deepEqual(
        contract.parameters.map((parameter) => [
          parameter.name,
          parameter.location,
          parameter.type,
          parameter.example ?? null,
          parameter.default ?? null,
          parameter.allowedValues ?? null,
        ]),
        entry.expected.parameters,
      );
      assert.deepEqual(
        contract.documentedResponse
          ? [
              contract.documentedResponse.kind,
              contract.documentedResponse.format,
              contract.documentedResponse.mediaTypes,
            ]
          : null,
        entry.expected.response,
      );
      if (entry.expected.fields) {
        assert.deepEqual(
          contract.documentedResponseFields.map((field) => [
            field.name,
            field.path,
            field.type,
            field.pathConfidence,
          ]),
          entry.expected.fields,
        );
      }
    });
  }
});
